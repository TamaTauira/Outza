import { unstable_cache } from 'next/cache'
import { PUBLIC_EVENT_TAG } from '@/lib/http-cache'
import { after } from 'next/server'
import { isDbSaturation } from '@/lib/db-guard'
import { prisma } from '@/lib/prisma'
import { sydneyToday } from '@/lib/event-store'
import { activeTierMap } from '@/lib/promotions'
import { friendsGoing } from '@/lib/social'
import { getSessionUser } from '@/lib/session'
import { imageAssetSelect } from '@/lib/images/spec'
import { eventPictureSelect, sanitisePublicImage } from '@/lib/images/display-spec'
import { idFromEventParam } from '@/lib/seo'
import { resolveEventEnded } from '@/lib/event-ended'
import { priceSummary, scheduleCue, statusInfo, sourceLabel, publicRecurrenceLabel } from '@/lib/quality'
import { relatedWindow, selectRelated, subTagVariants } from '@/lib/related-events'
import { queueNearStartRecheck } from '@/lib/verification-pass'
import { recordReferral, type ReferralSource } from '@/lib/referrals'
import { recordSignal } from '@/lib/event-signals'
import { canManageEvent, ownershipPresentation } from '@/lib/event-overrides'
import { VENUE_MANAGED_LABEL } from '@/lib/ownership'
import { recordCampaignConversion } from '@/lib/sponsorship-store'
import { filterPublicEventRows, isCancelledStatus, isHiddenFromPublic, isPublicEventRow, isSchoolTreatmentRow, PUBLIC_DISCOVERY_AND, PUBLIC_EVENT_AND, redactCommunityPublic, stripCommunityGateFields, titleHeldBack, SCHOOL_JUDGEMENT_SELECT, NOT_CANCELLED_STATUS_WHERE } from '@/lib/community-shared'
import { listingProvenance } from '@/lib/listing-provenance'
import { judgedChainFinal, resolveDuplicateChain } from '@/lib/event-door-judge'
import { contributedFieldSources } from '@/lib/source-record'
import { areaForPostcode, includeInAudience } from '@/lib/profile-shared'
import { isQaAccountEmail } from '@/lib/qa-account'
import { presentListing } from '@/lib/categories'
import { hiddenFromPublic, publicShowingSiblings, sessionDateKey, titleAgreesWithSession } from '@/lib/listing-visibility'
import { resolveShowingPriceFields } from '@/lib/price'
import { isPublicPromoterProfile, publicListingFilter } from '@/lib/public-promoter'

const RELATED_SELECT = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true, startsAt: true, endsAt: true,
  occurrences: { select: { startsAt: true, endsAt: true, timezone: true, allDay: true, status: true }, orderBy: { startsAt: 'asc' } },
  venueName: true, venueAddress: true, description: true, organiserName: true, suburb: true, city: true, isOnline: true,
  category: true, subTags: true, isLGBTI: true, isFree: true,
  price: true, priceMin: true, priceMax: true, imageUrl: true, ...eventPictureSelect, ticketUrl: true, sourceUrl: true, organiserUrl: true, source: true,
  latitude: true, longitude: true, seriesKey: true,
  communityKey: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, communityFlags: true,
  deletedAt: true, approvalState: true, hidden: true, moderationStatus: true, status: true, duplicateOfId: true,
  imageAsset: { select: imageAssetSelect },
} as const


// Nested allowlists (RED 795 M1): image manifests are picked
// deep — sizes is kind -> finite widths only, base/v are
// bounded scalars — so a poisoned manifest cannot smuggle
// nested objects into the public payload.
function pickSizes(value: unknown): Record<string, number[]> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const out: Record<string, number[]> = {}
  for (const [kind, widths] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[a-z][a-z0-9-]{0,20}$/.test(kind) || !Array.isArray(widths)) continue
    const clean = widths.filter((w): w is number => typeof w === 'number' && Number.isFinite(w) && w > 0 && w <= 10000).slice(0, 12)
    if (clean.length) out[kind] = clean
  }
  return Object.keys(out).length ? out : null
}
function boundedScalar(value: unknown): string | number | boolean | null {
  if (typeof value === 'string') return value.slice(0, 200)
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'boolean') return value
  return null
}
export function pickImageDisplay(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const f of ['base', 'v', 'width', 'height']) if (f in v) out[f] = boundedScalar(v[f])
  if ('lowQuality' in v) out.lowQuality = v.lowQuality === true
  out.sizes = pickSizes(v.sizes)
  return out
}
export function pickImageAsset(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const f of ['width', 'height']) if (f in v) out[f] = boundedScalar(v[f])
  if ('lowQuality' in v) out.lowQuality = v.lowQuality === true
  out.variants = pickImageDisplay(v.variants)
  return out
}
const UPDATE_FIELD_LABELS = new Set(['title', 'description', 'date', 'time', 'endTime', 'venueName', 'venueAddress', 'status', 'price', 'category', 'imageUrl',
  'the name', 'the description', 'the date', 'the start time', 'the finish time', 'the venue', 'the address', 'the status', 'the price', 'the category', 'the image'])
export function pickUpdateNotice(notice: { title?: unknown; body?: unknown; updatedAt?: unknown; fields?: unknown } | null | undefined): { title: string; body: string; updatedAt: string | null; fields: string[] } | null {
  if (!notice || typeof notice !== 'object') return null
  return {
    title: typeof notice.title === 'string' ? notice.title.slice(0, 200) : '',
    body: typeof notice.body === 'string' ? notice.body.slice(0, 2000) : '',
    updatedAt: typeof notice.updatedAt === 'string' ? notice.updatedAt.slice(0, 40) : null,
    fields: Array.isArray(notice.fields) ? notice.fields.filter((f): f is string => typeof f === 'string' && UPDATE_FIELD_LABELS.has(f)).slice(0, 20) : [],
  }
}
export function pickProvenance(value: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of ['sourceLabel', 'sourceUrl', 'organiserName', 'venueName', 'lastChecked', 'checkNote', 'organiserNote', 'venueNote', 'statusNote', 'filledNote']) {
    out[f] = typeof value[f] === 'string' ? (value[f] as string).slice(0, 2000) : null
  }
  for (const f of ['otherSources', 'organiserFields', 'venueFields']) {
    out[f] = Array.isArray(value[f]) ? (value[f] as unknown[]).filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 120)).slice(0, 20) : []
  }
  return out
}

type DetailOpts = { countView?: boolean; prefetch?: boolean; referral?: ReferralSource | null; viewerCity?: string | null; viewerCountry?: string | null }

async function viewerPlace(userId: string | undefined, cityHeader: string | null, country: string | null): Promise<string | null> {
  if (userId) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { email: true, birthYear: true, homeCity: true, homePostcode: true } }).catch(() => null)
    if (!user || isQaAccountEmail(user.email) || !includeInAudience(user.birthYear)) return null
    const area = areaForPostcode(user.homePostcode)
    if (area) return `area:${area}`.slice(0, 80)
    if (user.homeCity) return `city:${user.homeCity}`.slice(0, 80)
  }
  if ((country ?? '').toUpperCase() !== 'AU') return null
  let city = ''
  try { city = decodeURIComponent(cityHeader ?? '') } catch { city = cityHeader ?? '' }
  city = city.replace(/\+/g, ' ').trim()
  if (!/^[\p{L} .'-]{2,40}$/u.test(city)) return null
  return `city:${city}`
}

async function resolveEventId(param: string): Promise<string | null> {
  const raw = decodeURIComponent(param)
  const direct = await prisma.event.findUnique({ where: { id: raw }, select: { id: true } })
  if (direct) return direct.id
  const tail = idFromEventParam(raw)
  if (!tail || tail === raw) return null
  const viaSlug = await prisma.event.findUnique({ where: { id: tail }, select: { id: true } })
  return viaSlug?.id ?? null
}

const cachedResolve = unstable_cache(resolveEventId, ['event-resolve-v1'], { revalidate: 300 })

async function queryEventCore(id: string) {
  const event = await prisma.event.findUnique({
    where: { id },
    include: { promoter: { select: { id: true, name: true, orgName: true, proUntil: true, email: true, role: true } }, _count: { select: { attendees: true } }, imageAsset: { select: imageAssetSelect }, venue: { select: { address: true } }, occurrences: { select: { startsAt: true, endsAt: true, timezone: true, allDay: true, status: true }, orderBy: { startsAt: 'asc' } } },
  })
  if (!event || event.deletedAt) return null
  const sessionKey = sessionDateKey(event.date)
  if (event.title && sessionKey && !titleAgreesWithSession(event.title, sessionKey)) return null
  if (event.approvalState && event.approvalState !== 'APPROVED') return null
  if (isHiddenFromPublic(event)) return null
  // Held-back/private titles 404 here exactly as discovery holds
  // them back (RED #788 H1): the detail door is not a way around
  // the shared judgement by id. Cancelled/duplicate mains still
  // resolve — the page states the cancellation / canonical
  // target — but their related/sibling/canonical arms below are
  // discovery-judged whole.
  if (titleHeldBack(event.title)) return null
  // Duplicate-of-nonpublic gate (RED #789 M-H): a duplicate copy
  // whose canonical target is hidden/cancelled/held-back (or
  // gone) does not serve its full main payload by id — the copy
  // is not a way around the target's judgement. A duplicate of a
  // public target still resolves and names that target below.
  // Duplicate chains resolve to the final public target, with
  // self/cycle detection (RED 791 M6): A->B->C serves C's
  // canonical, A->A and A->B->A serve nothing.
  let duplicateFinalId: string | null = null
  if (event.duplicateOfId && isCancelledStatus(event.status)) return null
  if (event.duplicateOfId) {
    const finalRow = judgedChainFinal(await resolveDuplicateChain(event.id, event.duplicateOfId))
    if (!finalRow) return null
    duplicateFinalId = finalRow.id
  }
  const redacted = redactCommunityPublic(event)

  // Duplicate rows for this same showing (filed by another source, not
  // marked as duplicates) can state a different price. The board and the
  // featured rail collapse those copies and resolve one price through
  // the shared helper — the event page and peek apply the same rule
  // here, so a card and the page it opens can never quote two different
  // figures for the one night. The sibling set must be visibility-
  // filtered first: the board feed only ever sees public rows, so this
  // set is held to the same predicates (PUBLIC_EVENT_AND in the query,
  // then the hidden / moderation / past post-filter the related rows
  // below get) — a non-public duplicate must not blank or rewrite the
  // price the board card shows.
  const dayStart = new Date(`${sessionKey}T00:00:00.000Z`)
  const dayEnd = new Date(dayStart.getTime() + 86_400_000)
  // Related-rail candidate pool: a deliberately wide net around the viewed
  // event's own date (never before today), ranked afterwards by
  // selectRelated (lib/related-events) — shared category / venue / suburb /
  // sub-tags / date proximity, services excluded, short rail over junk.
  // The old query took the 24 soonest same-category rows and showed the
  // first six unranked, so every event in a category rendered the same
  // rail, permanently led by evergreen services (audit v2, C7).
  const { start: relatedWindowStart, end: relatedWindowEnd } = relatedWindow(event.date, sydneyToday())
  // One pool per signal, each with its own take, merged by id: a single
  // date-ordered pool would fill with the soonest broad-category rows and
  // the suburb / venue / sub-tag candidates near the viewed event's own
  // date — the ones most likely to be genuinely related — would never
  // reach the scorer.
  const relatedBase = {
    id: { not: event.id },
    city: event.city,
    date: { gte: relatedWindowStart, lte: relatedWindowEnd },
    duplicateOfId: null,
    AND: [...PUBLIC_DISCOVERY_AND],
    ...(event.seriesKey ? { NOT: { seriesKey: event.seriesKey } } : {}),
  }
  // Pool matching is case-insensitive (mode: 'insensitive') — stored
  // category / venue / suburb strings vary in casing across sources,
  // and an exact-case pool would silently drop candidates the
  // (case-insensitive) scorer would have ranked.
  const relatedPools = await Promise.all([
    prisma.event.findMany({ where: { ...relatedBase, category: { equals: event.category, mode: 'insensitive' } }, take: 80, orderBy: { date: 'asc' }, select: RELATED_SELECT }),
    prisma.event.findMany({ where: { ...relatedBase, venueName: { equals: event.venueName, mode: 'insensitive' } }, take: 24, orderBy: { date: 'asc' }, select: RELATED_SELECT }),
    ...(event.suburb
      ? [prisma.event.findMany({ where: { ...relatedBase, suburb: { equals: event.suburb, mode: 'insensitive' } }, take: 40, orderBy: { date: 'asc' }, select: RELATED_SELECT })]
      : []),
    ...(event.subTags && event.subTags.length
      ? [prisma.event.findMany({ where: { ...relatedBase, subTags: { hasSome: subTagVariants(event.subTags) } }, take: 40, orderBy: { date: 'asc' }, select: RELATED_SELECT })]
      : []),
  ])
  const relatedRows = [...new Map(relatedPools.flat().map((row) => [row.id, row])).values()]
  // Array order and destructuring order must agree exactly — element N
  // of this array binds to name N of the destructuring. (Fix round,
  // PR #673 red review 3.1: the P1-010 count was first inserted as
  // element 2 while promoterPublished sat last here, shifting every
  // binding after tiers; the count now sits last in both.)
  const [tiers, duplicateTarget, fieldSourcesRaw, showingSiblings, promoterPublished] = await Promise.all([
    activeTierMap([event.id]),
    duplicateFinalId
      ? prisma.event.findUnique({
          where: { id: duplicateFinalId },
          select: { id: true, title: true, description: true, venueName: true, venueAddress: true, organiserName: true, communityKey: true, communityFlags: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, suburb: true, deletedAt: true, approvalState: true, hidden: true, moderationStatus: true, status: true, duplicateOfId: true },
        }).then((target) => (target && isPublicEventRow(target) ? { id: target.id, title: redactCommunityPublic(target).title } : null))
      : Promise.resolve(null),
    contributedFieldSources(event.id, event.source),
    prisma.event.findMany({
      where: { id: { not: event.id }, city: event.city, date: { gte: dayStart, lt: dayEnd }, duplicateOfId: null, AND: [...PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE] },
      select: { ...SCHOOL_JUDGEMENT_SELECT, city: true, date: true, endDate: true, time: true, endTime: true, endsAt: true, allDay: true, hidden: true, moderationStatus: true, status: true, duplicateOfId: true, deletedAt: true, approvalState: true, isFree: true, price: true, priceMin: true, priceMax: true },
    }).catch(() => [] as { title: string; venueName: string; city: string; date: Date; endDate: Date | null; time: string | null; endTime: string | null; endsAt: Date | null; allDay: boolean | null; hidden: boolean; moderationStatus: string | null; status: string | null; isFree: boolean; price: string | null; priceMin: number | null; priceMax: number | null }[]),
    // P1-010 (LAST element, matching promoterPublished last above):
    // the same published-listing count the organiser page gate
    // (app/organisers/[id]) uses, so the payload's publicProfile flag
    // and that page's 404 decision can never disagree.
    event.promoter
      ? prisma.event.count({ where: { promoterId: event.promoter.id, ...publicListingFilter() } }).catch(() => 0)
      : Promise.resolve(0),
  ])
  const schoolRowEarly = isSchoolTreatmentRow(event)
  const fieldSources = schoolRowEarly ? null : fieldSourcesRaw
  const visibleSiblings = filterPublicEventRows(showingSiblings)
  const priceFields = resolveShowingPriceFields([event, ...publicShowingSiblings(event, visibleSiblings)])
  // Stamp the resolved price on the row this payload is built from:
  // the canonical statement when the copies agree (the fuller one, so
  // the page shows the range a "From" floor only hinted at), or the
  // no-price fields on a genuine conflict — the same fields the cards
  // render, so the summary and the presented listing below agree.
  if (priceFields) {
    Object.assign(event, priceFields)
    Object.assign(redacted, priceFields)
  }

  const related = selectRelated(
    event,
    filterPublicEventRows(relatedRows).filter((r) => !hiddenFromPublic(r) && !resolveEventEnded(r, r.occurrences)),
    6,
  ).map((row) => {
    const shaped = stripCommunityGateFields(sanitisePublicImage(presentListing(redactCommunityPublic(row)))) as Record<string, unknown>
    // Related nested allowlist (RED 793 M1): picked fields only.
    const RELATED_FIELDS = ['id', 'title', 'date', 'endDate', 'time', 'endTime', 'startsAt', 'endsAt',
      'venueName', 'venueAddress', 'suburb', 'city', 'isOnline', 'category', 'subTags', 'isLGBTI',
      'isFree', 'price', 'priceMin', 'priceMax', 'imageUrl', 'imageWidth', 'imageHeight', 'imageColor',
      'imageBlur', 'imageDisplay', 'imageAsset', 'ticketUrl', 'sourceUrl', 'organiserUrl', 'latitude',
      'longitude', 'seriesKey', 'communityKey', 'occurrences']
    const pickedRelated: Record<string, unknown> = {}
    for (const field of RELATED_FIELDS) if (field in shaped) pickedRelated[field] = shaped[field]
    pickedRelated.imageAsset = pickImageAsset(shaped.imageAsset)
    pickedRelated.imageDisplay = pickImageDisplay(shaped.imageDisplay)
    pickedRelated.occurrences = Array.isArray(shaped.occurrences)
      ? (shaped.occurrences as Record<string, unknown>[]).map((o) => ({
          startsAt: o.startsAt, endsAt: o.endsAt, timezone: o.timezone, allDay: o.allDay, status: o.status,
        }))
      : shaped.occurrences
    return pickedRelated
  })

  const { _count, promoter, views: _v, ticketClicks: _c, confidenceScore: _score, contactEmail: _email, submitIpHash: _ip, manageTokenHash: _token, emailVerifiedAt: _verifiedAt, communityFlags: _flags, venue: _venueRecord, dedupeHash: _dedupe, sourceEditUrl: _sourceEdit, materialConflict: _conflict, templateKey: _template, submissionState: _submission, approvalState: _approval, priceCheckedAt: _priceChecked, priceUnknownReason: _priceReason, imageLocked: _imageLocked, imageLookupAt: _imageLookup, organiserEditedAt: _organiserEdited, shares: _shares, itineraryAdds: _itineraryAdds, ...rest } = redacted as typeof redacted & { venue?: { address: string | null } | null }
  // H4 (Ruthless Audit v3): when the event's own address and the structured
  // Venue record disagree, the Venue record wins — the page renders one
  // address, never both. The venue relation itself is not sent to the client.
  const venueRecordAddress = typeof _venueRecord?.address === 'string' ? _venueRecord.address.trim() : ''
  // The override only ever replaces a public address with the
  // venue record's: where redaction withheld the street (school
  // flags with no communityKey, suburb-only, children), rest.
  // venueAddress is null and the record must not reinstate it
  // (RED #788 H1 flags-no-key).
  if (rest.venueAddress && venueRecordAddress && venueRecordAddress !== rest.venueAddress.trim()) rest.venueAddress = venueRecordAddress
  const presentation = await ownershipPresentation(event.id, event.materialConflict).catch(() => ({ notice: null, caution: null, venueManaged: false, organiserClaimed: false }))
  // Allowlist payload (RED 792 H2): the detail door picks its
  // public fields explicitly. A denylist over the full row let
  // imageAssetId (the source hash), duplicateOfId, submission/
  // approval state, statusSource, hidden/moderation/deleted
  // state and every future column ride along; none of those
  // are in this list, so none can leave. isDuplicate carries
  // the one bit the page's metadata/JSON-LD judgement needs.
  const presented = stripCommunityGateFields(sanitisePublicImage(presentListing(rest))) as Record<string, unknown>
  const DETAIL_FIELDS = [
    'id', 'title', 'description', 'date', 'endDate', 'time', 'endTime', 'allDay',
    'startsAt', 'endsAt', 'timezone', 'venueName', 'venueAddress', 'isOnline',
    'suburb', 'city', 'latitude', 'longitude', 'category', 'subTags', 'isLGBTI',
    'isFree', 'price', 'priceNote', 'priceMin', 'priceMax', 'feesIncluded', 'imageUrl',
    'imageWidth', 'imageHeight', 'imageColor', 'imageBlur', 'imageDisplay',
    'imageAsset', 'galleryUrls', 'ticketUrl', 'sourceUrl', 'organiserName',
    'organiserUrl', 'status', 'recurrence', 'seriesKey',
    'venueId', 'promoterId', 'communityKey', 'accessibilityInfo',
    'ageRestriction', 'transportInfo', 'capacity', 'lastVerifiedAt',
    'updatedAt', 'createdAt', 'occurrences',
  ] as const
  const picked: Record<string, unknown> = {}
  for (const field of DETAIL_FIELDS) if (field in presented) picked[field] = presented[field]
  picked.isDuplicate = !!rest.duplicateOfId
  picked.imageAsset = pickImageAsset(picked.imageAsset)
  picked.imageDisplay = pickImageDisplay(picked.imageDisplay)
  picked.occurrences = Array.isArray(picked.occurrences)
    ? (picked.occurrences as Record<string, unknown>[]).map((o) => ({
        startsAt: o.startsAt, endsAt: o.endsAt, timezone: o.timezone, allDay: o.allDay, status: o.status,
      }))
    : picked.occurrences
  const schoolRow = isSchoolTreatmentRow(event)
  const payload = {
    event: {
      ...(picked as typeof rest & { isDuplicate: boolean }),
      // P1-010: publicProfile mirrors the organiser page gate exactly
      // (role + isPublicPromoterProfile over the same published count);
      // the client links "Presented by" only when it is true. The
      // promoter's email is read only for that check and never sent.
      promoter: promoter && !isSchoolTreatmentRow(event) ? { id: promoter.id, name: promoter.name, orgName: promoter.orgName, publicProfile: promoter.role === 'PROMOTER' && isPublicPromoterProfile({ orgName: promoter.orgName, name: promoter.name, email: promoter.email, publishedListings: promoterPublished }) } : null,
      attendeeCount: _count.attendees,
      promoTier: tiers[event.id] ?? null,
      quality: {
        status: (() => { const st = statusInfo(event.status, schoolRow ? null : event.statusSource); return st ? { label: st.label, tone: st.tone, note: st.note } : null })(),
        price: (() => { const pr = priceSummary(redacted) as unknown as Record<string, unknown>; const out: Record<string, unknown> = {}; for (const f of ['range', 'fees', 'freeNote']) if (f in pr) out[f] = boundedScalar(pr[f]); return out })(),
        recurrence: publicRecurrenceLabel(event.recurrence),
        sources: [...new Set([redacted.source, ...(redacted.sources ?? [])].filter(Boolean))].map((s) => sourceLabel(s as string)),
        checkedAt: (event.lastVerifiedAt ?? event.updatedAt).toISOString(),
        schedule: (() => { const sc = scheduleCue(redacted); return { label: sc.label, detail: sc.detail } })(),
      },
      organiserUpdate: schoolRow ? null : pickUpdateNotice(presentation.notice),
      venueUpdate: schoolRow ? null : pickUpdateNotice('venueNotice' in presentation ? presentation.venueNotice : null),
      organiserClaimed: schoolRow ? false : presentation.organiserClaimed,
      listingCaution: schoolRow ? null : presentation.caution,
      venueManagedLabel: !schoolRow && presentation.venueManaged ? VENUE_MANAGED_LABEL : null,
      provenance: pickProvenance(listingProvenance({
        source: redacted.source,
        sourceUrl: redacted.sourceUrl,
        organiserUrl: redacted.organiserUrl,
        ticketUrl: redacted.ticketUrl,
        organiserName: redacted.organiserName,
        venueName: redacted.venueName,
        lastVerifiedAt: event.lastVerifiedAt,
        updatedAt: event.updatedAt,
        sources: redacted.sources,
        organiserFields: presentation.notice?.fields ?? [],
        venueFields: 'venueNotice' in presentation ? presentation.venueNotice?.fields ?? [] : [],
        status: event.status,
        statusSource: schoolRow ? null : event.statusSource,
        fieldSources,
        description: redacted.description,
        venueAddress: redacted.venueAddress,
        communityKey: event.communityKey,
        communityFlags: event.communityFlags,
        title: redacted.title,
      }) as unknown as Record<string, unknown>),
    },
    related,
    duplicateTarget,
  }
  return JSON.parse(JSON.stringify(payload)) as typeof payload
}

const cachedCore = unstable_cache(queryEventCore, ['event-core-v31'], { revalidate: 900, tags: [PUBLIC_EVENT_TAG] })

export type PublicEvent = NonNullable<Awaited<ReturnType<typeof queryEventCore>>>

/** Shared by the event page and its metadata. Null when the listing is missing. A finished listing is still returned. */
export async function getPublicEvent(idOrParam: string): Promise<PublicEvent | null> {
  try {
    const id = await cachedResolve(idOrParam)
    if (!id) return null
    return await cachedCore(id)
  } catch (err) {
    if (!isDbSaturation(err)) throw err
    console.error('event read skipped, database saturated', err instanceof Error ? err.message : err)
    return null
  }
}

function reviveEvent<T extends { date: string | Date; endDate?: string | Date | null; lastVerifiedAt?: string | Date | null; updatedAt?: string | Date | null }>(event: T) {
  const at = (value: string | Date | null | undefined) => (value == null ? null : new Date(value))
  return {
    ...event,
    date: new Date(event.date),
    endDate: at(event.endDate),
    lastVerifiedAt: at(event.lastVerifiedAt),
    updatedAt: event.updatedAt ? new Date(event.updatedAt) : event.updatedAt,
  }
}

/**
 * Public listing plus the signed-in visitor's flags.
 * View counts, referrals and signals run after the response is sent.
 */
export async function personalizeEvent(core: PublicEvent, opts: DetailOpts = {}) {
  const event = reviveEvent(core.event)
  const me = await getSessionUser().catch(() => null)
  const ownerView = !!me && me.id === event.promoterId
  const countView = !!opts.countView && !opts.prefetch && !ownerView
  const signalView = !!me && !!opts.countView && !opts.prefetch
  if (!opts.prefetch) {
    const eventId = event.id
    const referral = opts.referral ?? null
    const userId = me?.id
    const recheck = {
      id: event.id,
      date: event.date,
      endDate: event.endDate,
      time: event.time,
      endTime: event.endTime,
      city: event.city,
      status: event.status,
      duplicateOfId: event.isDuplicate ? event.id : null,
      source: event.source,
      isFree: event.isFree,
      lastVerifiedAt: event.lastVerifiedAt,
    }
    after(() => {
      const jobs: Promise<unknown>[] = [
        queueNearStartRecheck(recheck).catch((e) => console.error('near-start check failed', e?.message)),
      ]
      if (countView) {
        const viewerCity = opts.viewerCity ?? null
        const viewerCountry = opts.viewerCountry ?? null
        jobs.push((async () => {
          await prisma.event.update({ where: { id: eventId }, data: { views: { increment: 1 } }, select: { id: true } }).catch((e) => console.error('view count failed', e?.message))
          const { bumpEngagement } = await import('@/lib/engagement-store')
          await bumpEngagement(eventId, 'VIEW')
          const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
          const { metricHour } = await import('@/lib/organiser-reach')
          const hits: { name: string; subjectId: string; subjectKind: string; dim?: string }[] = [
            { name: METRIC.open, subjectId: eventId, subjectKind: 'event' },
            { name: METRIC.hour, subjectId: eventId, subjectKind: 'event', dim: String(metricHour()) },
          ]
          const place = await viewerPlace(userId, viewerCity, viewerCountry)
          if (place) hits.push({ name: METRIC.place, subjectId: eventId, subjectKind: 'event', dim: place })
          await recordProductMetrics(hits)
        })())
      }
      if (referral) recordReferral(eventId, referral)
      if (signalView && userId) {
        jobs.push((async () => {
          const fresh = await recordSignal(userId, eventId, 'VIEW')
          if (!fresh) return
          const { bumpEngagement } = await import('@/lib/engagement-store')
          await bumpEngagement(eventId, 'UNIQUE_VIEW')
        })())
      }
      if (countView) jobs.push(recordCampaignConversion(eventId, 'DETAIL', userId))
      return Promise.all(jobs)
    })
  }

  const [friends, mine, following] = await Promise.all([
    me ? friendsGoing(me.id, [event.id]) : Promise.resolve({} as Record<string, string[]>),
    me ? prisma.attendance.findUnique({ where: { userId_eventId: { userId: me.id, eventId: event.id } } }) : Promise.resolve(null),
    me && event.promoterId
      ? prisma.promoterFollow.findUnique({ where: { followerId_promoterId: { followerId: me.id, promoterId: event.promoterId } } })
      : Promise.resolve(null),
  ])

  return {
    event: {
      ...event,
      friendsGoing: (friends[event.id] ?? []).filter((n): n is string => typeof n === 'string').map((n) => n.replace(/[\u200B-\u200F\uFEFF]/g, '').trim().slice(0, 60)).filter(Boolean).slice(0, 20),
      going: !!mine,
      followingPromoter: !!following,
      isMine: !!me && !!event.promoterId && event.promoterId === me.id,
      canManageListing: me ? (await canManageEvent(me.id, event.id, me.role === 'ADMIN').catch(() => null))?.access.allowed ?? false : false,
    },
    related: core.related,
    signedIn: !!me,
  }
}

/** Full event detail payload shared by the event page and GET /api/events/[id]. */
export async function getEventDetail(idOrParam: string, opts: DetailOpts = {}) {
  const core = await getPublicEvent(idOrParam)
  if (!core) return null
  return personalizeEvent(core, opts)
}

export type EventDetailPayload = NonNullable<Awaited<ReturnType<typeof getEventDetail>>>
