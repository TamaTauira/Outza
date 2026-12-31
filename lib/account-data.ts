/**
 * Pure shaping for the consumer data export (GET /api/me/export) and for
 * account closure scrubbing (POST /api/me/close). No database access here:
 * routes fetch rows and hand them in, so the field selection that decides
 * what leaves the building is testable on its own.
 *
 * The export builder picks fields explicitly. Password hashes, auth tokens,
 * manage-link hashes, IP hashes and encrypted provider tokens are never
 * copied across, because no input field for them exists below.
 */

import { cleanVibe } from './vibe-shared'

export type ExportDate = Date | string | null | undefined

const iso = (v: ExportDate): string | null => {
  if (v == null) return null
  const d = v instanceof Date ? v : new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

export interface ExportUserRow {
  id: string
  name: string | null
  email: string
  emailVerified: ExportDate
  role: string
  orgName: string | null
  bio: string | null
  website: string | null
  homeCity: string
  homePostcode: string | null
  birthYear: number | null
  preferredCategories: string[]
  preferredCities: string[]
  /** Raw vibeProfile JSON from the user row; cleaned to known answers
   *  only on the way out (cleanVibe), so no unknown key can ride along. */
  vibeProfile?: unknown
  emailOptIn: boolean
  emailFrequency: string
  reminderOptIn: boolean
  createdAt: ExportDate
  updatedAt: ExportDate
}

export interface ExportEventSummary {
  id: string
  title: string
  date: ExportDate
  time: string | null
  venueName: string
  suburb: string | null
  city: string
  category: string
  isFree: boolean
  price: string | null
  ticketUrl: string | null
  sourceUrl: string | null
}

export interface ExportInput {
  exportedAt: Date
  user: ExportUserRow
  savedEvents: { createdAt: ExportDate; event: ExportEventSummary }[]
  attendances: { createdAt: ExportDate; event: ExportEventSummary }[]
  collections: { id: string; name: string; events: unknown; createdAt: ExportDate; updatedAt: ExportDate }[]
  itinerary: { items: unknown; label: string | null; updatedAt: ExportDate } | null
  localListings: Record<string, unknown>[]
  communityListings: Record<string, unknown>[]
  togetherPlans: Record<string, unknown>[]
  venueFollows: { venueKey: string; venueName: string; city: string | null; createdAt: ExportDate }[]
  promoterFollows: { promoterId: string; createdAt: ExportDate }[]
  /**
   * Activity and history sections (export completion, 31 Dec 2026).
   * Each list is capped by the route; the matching *Total is the full
   * row count so a truncated export says so instead of silently
   * dropping history. Optional so existing callers keep compiling —
   * an absent section exports as an empty, zero-total section.
   */
  eventSignals?: { kind: string; eventId: string; eventTitle: string | null; createdAt: ExportDate }[]
  eventSignalsTotal?: number
  newsletterSends?: {
    id: string; city: string; edition: string; subject: string; status: string
    sentAt: ExportDate; openedAt: ExportDate; eventIds: string[]
    clicks: { eventId: string | null; placement: string; target: string; category: string | null; createdAt: ExportDate }[]
    /** Full click count for this send, so per-send truncation says so. */
    clicksTotal?: number
  }[]
  newsletterSendsTotal?: number
  newsletterClicksTotal?: number
  termsAcceptances?: { doc: string; version: string; context: string; createdAt: ExportDate }[]
  termsAcceptancesTotal?: number
  eventReports?: {
    id: string; eventId: string; eventTitle: string | null; reason: string
    details: string | null; status: string; createdAt: ExportDate; resolvedAt: ExportDate
  }[]
  eventReportsTotal?: number
  localListingReports?: {
    id: string; listingId: string; listingTitle: string | null; reason: string
    details: string | null; status: string; createdAt: ExportDate; resolvedAt: ExportDate
  }[]
  localListingReportsTotal?: number
  venueEventReports?: {
    id: string; venueId: string; eventId: string; reason: string
    details: string | null; status: string; createdAt: ExportDate; reviewedAt: ExportDate
  }[]
  venueEventReportsTotal?: number
  suggestions?: { id: string; message: string; role: string; createdAt: ExportDate }[]
  suggestionsTotal?: number
  sectionTotals?: Record<string, { total: number; returned: number }>
}

/** One capped history section: what was returned, how much exists. */
/** Per-send click cap in the export. With the route's send cap this
 *  bounds the newsletter section to a sane worst case instead of
 *  sends x clicks growing without limit. */
export const NEWSLETTER_CLICKS_PER_SEND_CAP = 50

function capped<T>(items: T[] | undefined, total: number | undefined) {
  const list = items ?? []
  const full = Math.max(total ?? list.length, list.length) // list/count race can never report total < returned (RED 795 M5)
  return { total: full, returned: list.length, truncated: full > list.length, items: list }
}

const eventSummary = (e: ExportEventSummary) => ({
  id: e.id,
  title: e.title,
  date: iso(e.date),
  time: e.time,
  venueName: e.venueName,
  suburb: e.suburb,
  city: e.city,
  category: e.category,
  isFree: e.isFree,
  price: e.price,
  ticketUrl: e.ticketUrl,
  sourceUrl: e.sourceUrl,
})

/** Local listing fields a lister may download about their own listing. The
 * stored IP hash is deliberately not among them. */
const LOCAL_LISTING_EXPORT_FIELDS = [
  'id', 'title', 'category', 'description', 'address', 'suburb', 'postcode', 'city',
  'startDate', 'endDate', 'startTime', 'endTime', 'recurrence', 'recurUntil', 'priceNote',
  'organiserName', 'contactEmail', 'websiteUrl', 'status', 'createdAt', 'updatedAt',
] as const

/** Community listing (Event row) fields the organiser may download. The
 * manage-link hash and the submit IP hash are deliberately not among them. */
const COMMUNITY_LISTING_EXPORT_FIELDS = [
  'id', 'title', 'description', 'date', 'endDate', 'time', 'endTime', 'venueName',
  'venueAddress', 'suburb', 'city', 'category', 'isFree', 'price', 'ticketUrl', 'sourceUrl',
  'organiserName', 'contactEmail', 'communityKey', 'approvalState', 'createdAt', 'updatedAt',
] as const

const pick = (row: Record<string, unknown>, fields: readonly string[]) => {
  const out: Record<string, unknown> = {}
  for (const f of fields) {
    const v = row[f]
    out[f] = v instanceof Date ? iso(v) : (v ?? null)
  }
  return out
}

const togetherPlan = (p: Record<string, unknown>) => ({
  id: p.id,
  name: p.name,
  city: p.city ?? null,
  planDate: iso(p.planDate as ExportDate),
  createdAt: iso(p.createdAt as ExportDate),
  items: Array.isArray(p.items)
    ? p.items.map((raw) => {
        const it = raw as Record<string, unknown>
        return {
          id: it.id,
          eventId: it.eventId ?? null,
          title: it.title ?? null,
          address: it.address ?? null,
          note: it.note ?? null,
          startTime: it.startTime ?? null,
          endTime: it.endTime ?? null,
        }
      })
    : [],
  members: Array.isArray(p.members)
    ? p.members.map((raw) => {
        const m = raw as Record<string, unknown>
        return { name: m.name, joinedAt: iso(m.createdAt as ExportDate) }
      })
    : [],
})

export function buildConsumerExport(input: ExportInput) {
  return {
    exportedAt: iso(input.exportedAt),
    account: {
      id: input.user.id,
      name: input.user.name,
      email: input.user.email,
      emailVerified: iso(input.user.emailVerified),
      role: input.user.role,
      orgName: input.user.orgName,
      bio: input.user.bio,
      website: input.user.website,
      homeCity: input.user.homeCity,
      homePostcode: input.user.homePostcode,
      birthYear: input.user.birthYear,
      preferredCategories: input.user.preferredCategories,
      preferredCities: input.user.preferredCities,
      vibeProfile: cleanVibe(input.user.vibeProfile),
      emailOptIn: input.user.emailOptIn,
      emailFrequency: input.user.emailFrequency,
      reminderOptIn: input.user.reminderOptIn,
      createdAt: iso(input.user.createdAt),
      updatedAt: iso(input.user.updatedAt),
    },
    truncation: Object.fromEntries(Object.entries(input.sectionTotals ?? {}).map(([k, v]) => { const total = Math.max(v.total, v.returned); return [k, { total, returned: v.returned, truncated: total > v.returned }] })),
    savedEvents: input.savedEvents.map((s) => ({ savedAt: iso(s.createdAt), event: eventSummary(s.event) })),
    attendances: input.attendances.map((a) => ({ markedAt: iso(a.createdAt), event: eventSummary(a.event) })),
    collections: input.collections.map((c) => ({
      id: c.id,
      name: c.name,
      events: c.events,
      createdAt: iso(c.createdAt),
      updatedAt: iso(c.updatedAt),
    })),
    itinerary: input.itinerary
      ? { label: input.itinerary.label, items: input.itinerary.items, updatedAt: iso(input.itinerary.updatedAt) }
      : null,
    localListings: input.localListings.map((l) => pick(l, LOCAL_LISTING_EXPORT_FIELDS)),
    communityListings: input.communityListings.map((l) => pick(l, COMMUNITY_LISTING_EXPORT_FIELDS)),
    togetherPlans: input.togetherPlans.map(togetherPlan),
    venueFollows: input.venueFollows.map((f) => ({
      venueKey: f.venueKey,
      venueName: f.venueName,
      city: f.city,
      followedAt: iso(f.createdAt),
    })),
    promoterFollows: input.promoterFollows.map((f) => ({ promoterId: f.promoterId, followedAt: iso(f.createdAt) })),
    // Own activity only: every row below was fetched by the route
    // scoped to this account's id, and fields are picked explicitly —
    // no provider ids (NewsletterSend.resendId), no internal QA or
    // error fields, nothing of another person's.
    eventSignals: capped(
      input.eventSignals?.map((s) => ({
        kind: s.kind,
        eventId: s.eventId,
        eventTitle: s.eventTitle,
        at: iso(s.createdAt),
      })),
      input.eventSignalsTotal,
    ),
    newsletter: {
      sends: capped(
        input.newsletterSends?.map((s) => ({
          id: s.id,
          city: s.city,
          edition: s.edition,
          subject: s.subject,
          status: s.status,
          sentAt: iso(s.sentAt),
          openedAt: iso(s.openedAt),
          eventIds: s.eventIds,
          clicksTotal: s.clicksTotal ?? s.clicks.length,
          clicksReturned: Math.min(s.clicks.length, NEWSLETTER_CLICKS_PER_SEND_CAP),
          clicksTruncated: (s.clicksTotal ?? s.clicks.length) > Math.min(s.clicks.length, NEWSLETTER_CLICKS_PER_SEND_CAP),
          clicks: s.clicks.slice(0, NEWSLETTER_CLICKS_PER_SEND_CAP).map((c) => ({
            eventId: c.eventId,
            placement: c.placement,
            target: c.target,
            category: c.category,
            at: iso(c.createdAt),
          })),
        })),
        input.newsletterSendsTotal,
      ),
      clicksTotal: input.newsletterClicksTotal ?? 0,
    },
    termsAcceptances: capped(
      input.termsAcceptances?.map((t) => ({
        doc: t.doc,
        version: t.version,
        context: t.context,
        acceptedAt: iso(t.createdAt),
      })),
      input.termsAcceptancesTotal,
    ),
    reportsFiled: {
      eventReports: capped(
        input.eventReports?.map((r) => ({
          id: r.id,
          eventId: r.eventId,
          eventTitle: r.eventTitle,
          reason: r.reason,
          details: r.details,
          status: r.status,
          filedAt: iso(r.createdAt),
          resolvedAt: iso(r.resolvedAt),
        })),
        input.eventReportsTotal,
      ),
      localListingReports: capped(
        input.localListingReports?.map((r) => ({
          id: r.id,
          listingId: r.listingId,
          listingTitle: r.listingTitle,
          reason: r.reason,
          details: r.details,
          status: r.status,
          filedAt: iso(r.createdAt),
          resolvedAt: iso(r.resolvedAt),
        })),
        input.localListingReportsTotal,
      ),
      venueEventReports: capped(
        input.venueEventReports?.map((r) => ({
          id: r.id,
          venueId: r.venueId,
          eventId: r.eventId,
          reason: r.reason,
          details: r.details,
          status: r.status,
          filedAt: iso(r.createdAt),
          reviewedAt: iso(r.reviewedAt),
        })),
        input.venueEventReportsTotal,
      ),
    },
    suggestions: capped(
      input.suggestions?.map((s) => ({
        id: s.id,
        message: s.message,
        role: s.role,
        filedAt: iso(s.createdAt),
      })),
      input.suggestionsTotal,
    ),
  }
}

export type ConsumerExport = ReturnType<typeof buildConsumerExport>

const SECRET_KEY = /password|token|secret|hash|refresh|credential/i

/** Paths of any key in the value that looks like a secret field. The export
 * must always produce an empty list; the test suite pins that. */
export function secretKeyPaths(value: unknown, path = ''): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => secretKeyPaths(v, `${path}[${i}]`))
  if (value && typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => [
      ...(SECRET_KEY.test(k) ? [`${path ? `${path}.` : ''}${k}`] : []),
      ...secretKeyPaths(v, `${path ? `${path}.` : ''}${k}`),
    ])
  }
  return []
}

/**
 * True when any of the free-text fields contains one of the contact needles
 * (the account email or the organiser name, case-insensitive). A listing
 * whose own text carries the contact details cannot be scrubbed field by
 * field, so closure takes it down instead of leaving the details public.
 * Needles under 3 characters are ignored so a short name cannot nuke a
 * listing by matching a common substring.
 */
export function textEmbedsContact(
  texts: (string | null | undefined)[],
  needles: (string | null | undefined)[],
): boolean {
  const hay = texts.filter(Boolean).join('\n').toLowerCase()
  if (!hay) return false
  return needles.some((n) => {
    const v = (n ?? '').trim().toLowerCase()
    return v.length >= 3 && hay.includes(v)
  })
}

/** Replacement values written over a Local listing's submitter fields when
 * the account closes. contactEmail and organiserName are required columns,
 * so they are overwritten rather than nulled. */
export const LOCAL_LISTING_SCRUB = { contactEmail: '', organiserName: 'Former organiser' } as const

/**
 * Conservative Australian mobile pattern: 04XX XXX XXX, with the common
 * spacing, dash and +61 variants. Deliberately requires the full grouped
 * digit run, so a date (04/12/2026), a price, a postcode or a short number
 * fragment does not trip it. Bias: taking down the departing user's own
 * listing over a possible phone number is the privacy-safe direction.
 */
const AU_MOBILE = /(?:\+61[\s-]?|\b0)4\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/

export function containsAuMobile(text: string | null | undefined): boolean {
  return !!text && AU_MOBILE.test(text)
}

/**
 * The closure take-down decision for one listing: its text embeds a contact
 * needle (account email, account holder name, organiser name, or the
 * listing's own contact email) or it contains an Australian mobile number.
 */
export function listingNeedsTakeDown(
  texts: (string | null | undefined)[],
  needles: (string | null | undefined)[],
): boolean {
  return textEmbedsContact(texts, needles) || texts.some((t) => containsAuMobile(t))
}
