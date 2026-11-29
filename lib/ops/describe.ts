/**
 * Specific, decision-ready descriptions for digest items.
 *
 * The stored summary on an OpsDigestItem is the consequence text the rules
 * write ("Approve links the second listing as a duplicate…"). On its own it
 * never says WHICH listing, venue or claim the owner is deciding. This module
 * loads the records an item points at and prepends a sharp subject line, so
 * the email card and the admin queue can be decided from the text alone.
 * Items whose target cannot be loaded keep their stored summary untouched.
 *
 * Prisma is imported lazily inside describeDigestItems: the pure builders
 * above are unit-tested without a database, and lib/db constructs its
 * clients at module load, which needs DATABASE_URL.
 */

export type DigestItemFacts = {
  id: string
  kind: string
  targetType: string
  targetId: string
  summary: string
  payload: unknown
}

export type EventFacts = {
  id: string
  title: string
  venueName: string
  suburb: string | null
  city: string
  date: Date
  time: string | null
}

export type SubjectFacts = {
  event?: EventFacts | null
  primary?: EventFacts | null
  report?: { reason: string; details: string | null } | null
  claimOrg?: string | null
  claimant?: string | null
  venueName?: string | null
  venueCity?: string | null
  changeField?: string | null
  changeValue?: string | null
}

const dayFmt = new Intl.DateTimeFormat('en-AU', {
  timeZone: 'Australia/Sydney',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

export function eventWhen(e: { date: Date; time?: string | null }): string {
  const day = dayFmt.format(e.date)
  return e.time ? `${day}, ${e.time}` : day
}

/** `"Title" — Venue, City · Sat 6 Dec 2026, 7:30 pm` */
export function eventLine(e: EventFacts): string {
  return `"${e.title}" — ${e.venueName}, ${e.city} · ${eventWhen(e)}`
}

function clip(value: string | null | undefined, max: number): string | null {
  const trimmed = (value ?? '').replace(/\s+/g, ' ').trim()
  return trimmed ? trimmed.slice(0, max) : null
}

const REPORT_LABELS: Record<string, string> = {
  WRONG_DATE: 'wrong date',
  WRONG_VENUE: 'wrong venue',
  WRONG_PRICE: 'wrong price',
  CANCELLED: 'reported cancelled',
  DUPLICATE: 'duplicate',
  BROKEN_LINK: 'broken link',
  OTHER: 'visitor report',
}

/** The one-line subject that says what the item actually is. Null when the facts do not identify it. */
export function digestSubject(item: { kind: string; targetType: string }, facts: SubjectFacts): string | null {
  const event = facts.event ?? null
  if ((item.kind === 'DUPLICATE_REVIEW' || item.kind === 'DUPLICATE_FLAGGED') && event) {
    const primary = facts.primary ?? null
    if (!primary) return `Possible duplicate: ${eventLine(event)}`
    let subject = `Possible duplicate pair: "${event.title}" and "${primary.title}" — ${event.venueName}, ${event.city} · ${eventWhen(event)}`
    if (primary.venueName !== event.venueName || primary.city !== event.city || eventWhen(primary) !== eventWhen(event)) {
      subject += ` vs ${primary.venueName}, ${primary.city} · ${eventWhen(primary)}`
    }
    return subject
  }
  if (item.kind === 'MISSING_COORDS' && event) return `No map pin for ${eventLine(event)}`
  if (item.kind === 'TIME_CONFLICT' && event) return `Time conflict on ${eventLine(event)}`
  if (item.kind === 'HELD_EVENT' && event) return `Held listing: ${eventLine(event)}`
  if (item.kind === 'EVENT_REPORT' && event) {
    const label = REPORT_LABELS[facts.report?.reason ?? ''] ?? 'visitor report'
    const said = clip(facts.report?.details, 140)
    return `Report (${label}) on ${eventLine(event)}${said ? ` — "${said}"` : ''}`
  }
  if (item.kind === 'EVENT_CLAIM' && event) {
    const who = clip(facts.claimOrg, 80) ?? clip(facts.claimant, 80)
    return `Listing claim on ${eventLine(event)}${who ? ` — claimed by ${who}` : ''}`
  }
  if (item.kind === 'VENUE_CLAIM' && facts.venueName) {
    const who = clip(facts.claimant, 120)
    const place = facts.venueCity ? `${facts.venueName}, ${facts.venueCity}` : facts.venueName
    return `Venue claim: ${place}${who ? ` — claimed by ${who}` : ''}`
  }
  if (item.kind === 'VENUE_PROFILE' && facts.venueName && facts.changeField) {
    const value = clip(facts.changeValue, 80)
    return `Venue edit at ${facts.venueName}: ${facts.changeField}${value ? ` → "${value}"` : ''}`
  }
  return null
}

/** Subject line first, then the stored consequence text. Never duplicates the subject. */
export function describedSummary(item: { kind: string; targetType: string; summary: string }, facts: SubjectFacts): string {
  const subject = digestSubject(item, facts)
  if (!subject) return item.summary
  if (item.summary.startsWith(subject)) return item.summary
  return `${subject}\n${item.summary}`
}

function payloadOf(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return value as Record<string, unknown>
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

const EVENT_SELECT = {
  id: true, title: true, venueName: true, suburb: true, city: true, date: true, time: true,
} as const

/**
 * Loads the records behind a batch of digest items and returns the described
 * summary per item id. Any item that cannot be described is simply absent
 * from the map, so callers fall back to the stored summary.
 */
export async function describeDigestItems(items: DigestItemFacts[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!items.length) return out
  try {
    const { prisma } = await import('@/lib/db')
    const reportIds: string[] = []
    const eventClaimIds: string[] = []
    const venueClaimIds: string[] = []
    const changeIds: string[] = []
    for (const item of items) {
      if (item.targetType === 'event_report') reportIds.push(item.targetId)
      else if (item.targetType === 'event_claim') eventClaimIds.push(item.targetId)
      else if (item.targetType === 'venue_claim') venueClaimIds.push(item.targetId)
      else if (item.targetType === 'venue_profile') changeIds.push(item.targetId)
    }
    const [reports, eventClaims, venueClaims, changes] = await Promise.all([
      reportIds.length ? prisma.eventReport.findMany({ where: { id: { in: reportIds } }, select: { id: true, eventId: true, reason: true, details: true } }) : [],
      eventClaimIds.length ? prisma.eventClaim.findMany({ where: { id: { in: eventClaimIds } }, select: { id: true, eventId: true, orgName: true } }) : [],
      venueClaimIds.length ? prisma.venueClaimRequest.findMany({ where: { id: { in: venueClaimIds } }, select: { id: true, venueId: true, fullName: true, businessEmail: true } }) : [],
      changeIds.length ? prisma.venueProfileChange.findMany({ where: { id: { in: changeIds } }, select: { id: true, venueId: true, fieldName: true, proposedValue: true } }) : [],
    ])
    const reportById = new Map(reports.map((row) => [row.id, row]))
    const eventClaimById = new Map(eventClaims.map((row) => [row.id, row]))
    const venueClaimById = new Map(venueClaims.map((row) => [row.id, row]))
    const changeById = new Map(changes.map((row) => [row.id, row]))

    const eventIds = new Set<string>()
    const venueIds = new Set<string>()
    for (const item of items) {
      const payload = payloadOf(item.payload)
      const eventId = str(payload.eventId) ?? (item.targetType === 'event' ? item.targetId : null)
      if (eventId) eventIds.add(eventId)
      const primaryId = str(payload.primaryId)
      if (primaryId) eventIds.add(primaryId)
      const report = reportById.get(item.targetId)
      if (report) eventIds.add(report.eventId)
      const claim = eventClaimById.get(item.targetId)
      if (claim) eventIds.add(claim.eventId)
      const venueClaim = venueClaimById.get(item.targetId)
      if (venueClaim) venueIds.add(venueClaim.venueId)
      const change = changeById.get(item.targetId)
      if (change) venueIds.add(change.venueId)
      const payloadVenueId = str(payload.venueId)
      if (payloadVenueId) venueIds.add(payloadVenueId)
    }
    const [events, venues] = await Promise.all([
      eventIds.size ? prisma.event.findMany({ where: { id: { in: [...eventIds] } }, select: EVENT_SELECT }) : [],
      venueIds.size ? prisma.venue.findMany({ where: { id: { in: [...venueIds] } }, select: { id: true, name: true, city: true } }) : [],
    ])
    const eventById = new Map(events.map((row) => [row.id, row]))
    const venueById = new Map(venues.map((row) => [row.id, row]))

    for (const item of items) {
      try {
        const payload = payloadOf(item.payload)
        const report = reportById.get(item.targetId) ?? null
        const claim = eventClaimById.get(item.targetId) ?? null
        const venueClaim = venueClaimById.get(item.targetId) ?? null
        const change = changeById.get(item.targetId) ?? null
        const eventId = str(payload.eventId) ?? (item.targetType === 'event' ? item.targetId : null) ?? report?.eventId ?? claim?.eventId ?? null
        const venue = change ? venueById.get(change.venueId) : venueClaim ? venueById.get(venueClaim.venueId) : venueById.get(str(payload.venueId) ?? '')
        const facts: SubjectFacts = {
          event: eventId ? eventById.get(eventId) ?? null : null,
          primary: str(payload.primaryId) ? eventById.get(str(payload.primaryId) as string) ?? null : null,
          report: report ? { reason: report.reason, details: report.details } : null,
          claimOrg: claim?.orgName ?? null,
          claimant: venueClaim ? `${venueClaim.fullName} (${venueClaim.businessEmail})` : str(payload.email),
          venueName: venue?.name ?? null,
          venueCity: venue?.city ?? null,
          changeField: change?.fieldName ?? str(payload.field),
          changeValue: change?.proposedValue ?? str(payload.value),
        }
        const summary = describedSummary(item, facts)
        if (summary !== item.summary) out.set(item.id, summary)
      } catch {
        // One undescribable item must not blank the rest of the batch.
      }
    }
  } catch {
    return out
  }
  return out
}

/** Described summary for one item, falling back to the stored summary. */
export async function describeDigestItem(item: DigestItemFacts): Promise<string> {
  const map = await describeDigestItems([item])
  return map.get(item.id) ?? item.summary
}
