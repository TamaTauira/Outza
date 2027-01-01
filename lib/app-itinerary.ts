/**
 * Shared core for the native app's itinerary door
 * (app/api/app/v1/me/itinerary).
 *
 * The itinerary itself — one account row holding the whole stop
 * list as JSON, whole-list PUT, owner guard, removal tombstones
 * merged per-id-max, lifted re-adds — is the website's,
 * unchanged: the app door delegates to the web handlers in
 * app/api/me/itinerary/route.ts with the bearer user standing
 * in for the cookie session, so an app itinerary and a web
 * itinerary are the same UserItinerary row and cannot drift.
 *
 * What this module adds is the app door's own posture,
 * mirroring the follow/collections doors:
 *
 * - Age: ADDING a stop is a stated preference, so an
 *   undeclared-age account must declare first and a declared
 *   under-15 cannot add. Classification is by CONTENT, not id
 *   alone (RED itinerary M3): an existing id whose kind, title,
 *   date, place, pin, image, addedAt or any other snapshot
 *   field is mutated away from both the stored stop and its
 *   judged projection is an addition wearing an old id, and
 *   is gated. Taking things away is never gated: removal,
 *   clear, rename (label), reorder and note edits of visible
 *   stored stops pass without the gate — a preference can
 *   always be taken back. Reads are never gated.
 * - Write-back preservation (RED itinerary M1): the app PUTs
 *   the judged projection it was shown. Where an incoming
 *   field still equals the judged form of the stored stop,
 *   the stored snapshot field is preserved, so a rename or
 *   reorder while a listing is cancelled/redacted cannot
 *   destroy the title/note/place/pin/image/href/adId/
 *   stopCategory that a later restore would paint again.
 *   A field that differs from the judged form is a genuine
 *   edit and applies. addedAt is clamped to now on every
 *   write, so a future stamp cannot defeat a tombstone.
 * - Rate: every authenticated PUT attempt counts against the
 *   per-person hourly write cap (below), invalid and
 *   stale-owner attempts included (RED itinerary L1).
 * - Read judgement: the web read returns the stored snapshots
 *   as the client wrote them. The app read additionally judges
 *   every event stop against its live row before it paints:
 *   held-back, cancelled, hidden, duplicate, deleted,
 *   unapproved and unknown listings collapse to a tombstone
 *   ("Listing no longer available", snapshot fields stripped),
 *   exactly the saved/collections hardening
 *   (savedRowTombstoned). A live public stop keeps its
 *   snapshot's date/time/note/order, and may retain the
 *   place/pin/image that were public at save time (declared);
 *   title/venue/suburb/city are rebuilt from the live row
 *   through redactCommunityPublic, so a school/community row
 *   never leaks its gated address, pin or picture through a
 *   stale snapshot. Custom stops are the person's own words
 *   and ride as stored (href/image sanitised). No gate fields
 *   (approval/moderation/community state) ever ride: the
 *   judged shape is built field by field below.
 */

import {
  redactCommunityPublic,
  savedRowTombstoned,
  titleHeldBack,
} from '@/lib/community-shared'
import { isDateStr, isTimeStr, localPath, occurrences } from '@/lib/local-shared'
import { listingPicture } from '@/lib/local-images'
import {
  chooseFeedPin,
  localSchoolTreatment,
  refineStoredSection,
  sectionForLocal,
  stripLocalSchoolFields,
} from '@/lib/local-feed'
import { placeFromText } from '@/lib/venue-place'
import { ageState, conservativeAge, MIN_AGE, type AgeState } from '@/lib/profile-shared'
import { safeHttpUrl } from '@/lib/safe-url'
import { publicUrl } from '@/lib/s3'
import {
  cleanItineraryItem,
  cleanItineraryItems,
  cleanTombstones,
  isTombstoned,
  MAX_ITINERARY_ITEMS,
  type ItineraryItemLike,
} from '@/lib/itinerary-sync'

/** Itinerary writes allowed per signed-in person per hour. */
export const ITINERARY_WRITE_HOUR_CAP = 120

export type ItineraryAgeRefusal = {
  status: 403
  code: 'age_declaration_required' | 'below_minimum_age'
  error: string
  ageState: AgeState
}

/**
 * Whether this account may ADD a stop. Null means it may:
 * declared adults and declared 15–17-year-olds. Removals,
 * renames, reorders, note edits and reads never consult this.
 */
export function itineraryAgeGate(
  birthYear: number | null | undefined,
  now = new Date(),
): ItineraryAgeRefusal | null {
  const state = ageState(birthYear, now)
  if (state === 'unascertained') {
    return {
      status: 403,
      code: 'age_declaration_required',
      error: 'Tell us the year you were born before adding to your Itinerary.',
      ageState: state,
    }
  }
  if (typeof birthYear === 'number' && conservativeAge(birthYear, now) < MIN_AGE) {
    return {
      status: 403,
      code: 'below_minimum_age',
      error: `You need to be ${MIN_AGE} or older to use VibePeep.`,
      ageState: state,
    }
  }
  return null
}

export type ItineraryWriteKind =
  /** Whole-list PUT adding nothing new (removal / clear /
   *  rename / reorder / note edit of visible stored stops) —
   *  never age-gated. */
  | 'removal'
  /** PUT carrying a new stop, or an existing id repurposed by
   *  mutating its snapshot content — age-gated. */
  | 'addition'
  /** Not a recognisable write: the web handler answers its own
   *  400/409/413; the gate does not pre-empt its error shape. */
  | 'invalid'

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/** Snapshot fields whose mutation repurposes an existing id
 *  (RED itinerary M3). Everything except the person's own
 *  note/order is content: kind/title/date/place/pin/image/
 *  addedAt named by the review, plus the rest of the snapshot
 *  by the same rule — a field the review did not name is not
 *  a free mutation channel. */
const CONTENT_FIELDS = [
  'kind', 'title', 'date', 'endDate', 'time', 'endTime',
  'venueName', 'suburb', 'addedAt', 'href', 'place', 'city',
  'lat', 'lng', 'geoFailed', 'okWith', 'adId', 'stopCategory',
  'imageUrl',
] as const

type ContentField = (typeof CONTENT_FIELDS)[number]

function fieldValue(item: ItineraryItemLike, field: ContentField): unknown {
  if (field === 'geoFailed') return item.geoFailed === true
  if (field === 'okWith') return item.okWith?.length ? item.okWith : null
  return item[field] ?? null
}

function sameField(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b)
      && a.length === b.length && a.every((value, i) => value === b[i])
  }
  return a === b
}

/** The stored side of a write, as the route read it: cleaned
 *  stored stops, removal markers, and the judged projection
 *  of those stops (what the app was last shown). */
export type StoredItineraryForWrite = {
  items: ItineraryItemLike[]
  tombstones: Record<string, number>
  judged: JudgedItineraryItem[]
}

/**
 * Classify an itinerary PUT for the age gate, by content
 * (RED itinerary M3). `stored` is null when it has not been
 * read: then only the shape is judged and a recognisable PUT
 * classifies 'addition' so the caller knows a stored read is
 * worth doing before refusing.
 *
 * Ungated ('removal') is exactly: stops removed or cleared,
 * the label renamed, and visible stored stops carried with
 * only their note and/or order changed. A carried stop's
 * content fields must each match the stored stop or its
 * judged projection field-for-field — the app legitimately
 * PUTs the judged form (tombstone/redacted/live-rebuilt), and
 * that projection is not a mutation; anything else wearing
 * an existing id is a repurposing and classifies 'addition'.
 * New ids, re-added tombstoned ids, malformed entries and
 * duplicate ids are additions, fail-closed.
 */
export function classifyItineraryWrite(
  body: unknown,
  stored: StoredItineraryForWrite | null,
): ItineraryWriteKind {
  const b = record(body)
  if (!b) return 'invalid'
  if (!Array.isArray(b.items) || b.items.length > MAX_ITINERARY_ITEMS) return 'invalid'
  if (!stored) return 'addition'
  const visible = new Map<string, ItineraryItemLike>()
  for (const item of stored.items) {
    if (!isTombstoned(item, stored.tombstones)) visible.set(item.id, item)
  }
  const judgedById = new Map(stored.judged.map((item) => [item.id, item]))
  const seen = new Set<string>()
  for (const raw of b.items) {
    const item = cleanItineraryItem(raw)
    if (!item || seen.has(item.id)) return 'addition'
    seen.add(item.id)
    const before = visible.get(item.id)
    if (!before) return 'addition'
    const judged = judgedById.get(item.id)
    for (const field of CONTENT_FIELDS) {
      const incoming = fieldValue(item, field)
      if (sameField(incoming, fieldValue(before, field))) continue
      if (judged && sameField(incoming, fieldValue(judged, field))) continue
      return 'addition'
    }
  }
  return 'removal'
}

/** Visible stored stop ids from a UserItinerary row's JSON
 *  values, defensively: stored items cleaned, tombstoned
 *  stops excluded (re-adding one is an addition). */
export function visibleStoredItineraryIds(items: unknown, tombstones: unknown): Set<string> {
  const markers = cleanTombstones(tombstones)
  const ids = new Set<string>()
  for (const item of cleanItineraryItems(items)) {
    if (!isTombstoned(item, markers)) ids.add(item.id)
  }
  return ids
}

/**
 * Merge an app PUT with the stored stops so writing back the
 * judged projection cannot destroy the snapshot underneath
 * it (RED itinerary M1).
 *
 * For a stop already stored, each field the client carried
 * unchanged from the judged form restores the stored value:
 * a cancelled stop's tombstone title, stripped note/place/
 * pin/image/href and nulled adId/stopCategory never overwrite
 * the snapshot, so cancel → rename/reorder in the app →
 * listing restored paints the original stop again, note
 * included. A field that differs from the judged form is a
 * genuine edit (a new note, a cleared visible note, a
 * reorder, an adult's content change) and applies as sent.
 * The one exception is a custom stop's href/image/pin: the
 * judged form sanitises those, and write-back keeps the
 * sanitised value rather than resurrecting what read
 * judgement stripped. New stops ride as sent. Malformed
 * entries drop and duplicate ids keep the first, exactly as
 * the web handler's clean would. addedAt is clamped to `now`
 * on every stop, stored or new, so a future stamp can never
 * outrun a removal tombstone (RED itinerary M3).
 */
export function mergeJudgedItineraryWrite(
  incomingItems: unknown[],
  stored: StoredItineraryForWrite,
  now = Date.now(),
): ItineraryItemLike[] {
  const storedById = new Map(stored.items.map((item) => [item.id, item]))
  const judgedById = new Map(stored.judged.map((item) => [item.id, item]))
  const out: ItineraryItemLike[] = []
  const seen = new Set<string>()
  for (const raw of incomingItems) {
    const item = cleanItineraryItem(raw)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    const before = storedById.get(item.id)
    const judged = judgedById.get(item.id)
    let merged: ItineraryItemLike = item
    if (before && judged) {
      merged = { ...item }
      const restore = <K extends keyof ItineraryItemLike>(field: K) => {
        if (sameField(item[field] ?? null, judged[field] ?? null)) {
          merged[field] = before[field]
        }
      }
      restore('kind')
      restore('title')
      restore('date')
      restore('endDate')
      restore('time')
      restore('endTime')
      restore('venueName')
      restore('suburb')
      restore('note')
      restore('addedAt')
      restore('place')
      restore('city')
      restore('adId')
      restore('stopCategory')
      restore('order')
      if (before.kind !== 'custom') {
        restore('href')
        restore('lat')
        restore('lng')
        restore('imageUrl')
      }
      // Flags the tombstone form drops entirely: absence in
      // the judged projection is not a user edit.
      if (judged.geoFailed !== true && item.geoFailed !== true && before.geoFailed) {
        merged.geoFailed = true
      }
      if (!judged.okWith?.length && !item.okWith?.length && before.okWith?.length) {
        merged.okWith = before.okWith
      }
    }
    merged = { ...merged, addedAt: Math.min(merged.addedAt, now) }
    out.push(merged)
    if (out.length >= MAX_ITINERARY_ITEMS) break
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Read judgement                                                      */
/* ------------------------------------------------------------------ */

/** A judged stop: the stored shape, plus `unavailable` on a
 *  tombstone. The web cleanItineraryItem drops the flag if a
 *  client pushes the list back, so it never persists. */
export type JudgedItineraryItem = ItineraryItemLike & { unavailable?: true }

export type ItineraryLiveEvent = {
  id: string
  title: string
  venueName: string
  venueAddress: string | null
  suburb: string | null
  city: string
  imageUrl: string | null
  description: string | null
  organiserName: string | null
  latitude: number | null
  longitude: number | null
  deletedAt: Date | null
  approvalState: string | null
  hidden: boolean
  moderationStatus: string | null
  status: string | null
  duplicateOfId: string | null
  communityKey: string | null
  locationVisibility: string | null
  childrenInImage: boolean
  imageKidSafe: boolean
  communityFlags: string[]
}

export type ItineraryLiveLocal = {
  id: string
  title: string
  description: string | null
  category?: string
  address: string | null
  suburb: string
  city: string
  startDate: string
  endDate?: string | null
  startTime: string | null
  recurrence?: string | null
  recurUntil?: string | null
  organiserName: string | null
  imagePath?: string | null
  sourceImageUrl?: string | null
  imageLocked?: boolean | null
  lat?: number | null
  lng?: number | null
  status: string
  duplicateOfId: string | null
  expiresAt: Date
}

const safeHref = (href: string | null | undefined): string | null => {
  const h = typeof href === 'string' ? href.trim() : ''
  return h && /^\/(events|local)\//.test(h) && !h.includes('\\') ? h.slice(0, 500) : null
}

const safePin = (lat: number | null | undefined, lng: number | null | undefined) =>
  typeof lat === 'number' && Number.isFinite(lat) && lat >= -90 && lat <= 90
  && typeof lng === 'number' && Number.isFinite(lng) && lng >= -180 && lng <= 180
    ? { lat, lng }
    : { lat: null, lng: null }

function tombstone(item: ItineraryItemLike): JudgedItineraryItem {
  return {
    id: item.id,
    kind: 'event',
    title: 'Listing no longer available',
    date: isDateStr(item.date) ? item.date : '1970-01-01',
    endDate: null,
    time: null,
    endTime: null,
    venueName: null,
    suburb: null,
    note: null,
    addedAt: item.addedAt,
    href: null,
    place: null,
    city: null,
    lat: null,
    lng: null,
    adId: null,
    stopCategory: null,
    imageUrl: null,
    order: item.order ?? null,
    unavailable: true,
  }
}

/** The person's own stop: rides as stored, with the link and
 *  picture sanitised so a stored snapshot cannot smuggle a
 *  non-http image or an off-site href into the app. */
function judgedCustom(item: ItineraryItemLike): JudgedItineraryItem {
  return {
    ...item,
    href: safeHref(item.href),
    imageUrl: safeHttpUrl(item.imageUrl ?? null),
    ...safePin(item.lat, item.lng),
  }
}

function judgedEvent(item: ItineraryItemLike, live: ItineraryLiveEvent): JudgedItineraryItem {
  const opened = redactCommunityPublic(live)
  // redactCommunityPublic returns the row itself when nothing
  // is gated; a changed copy means place/pin/image are gated
  // and only the opened values may ride. Ungated, the
  // snapshot may retain the place/pin/image public at save
  // time (declared in the header).
  const gated = opened !== live
  const pin = opened.latitude != null && opened.longitude != null
    ? safePin(opened.latitude, opened.longitude)
    : gated
      ? { lat: null, lng: null }
      : safePin(item.lat, item.lng)
  const place = gated
    ? [opened.venueName, opened.venueAddress, opened.suburb].filter(Boolean).join(', ') || null
    : item.place ?? ([opened.venueName, opened.venueAddress, opened.suburb].filter(Boolean).join(', ') || null)
  return {
    id: item.id,
    kind: 'event',
    title: opened.title,
    date: item.date,
    endDate: item.endDate ?? null,
    time: item.time,
    endTime: item.endTime,
    venueName: opened.venueName,
    suburb: opened.suburb,
    note: item.note,
    addedAt: item.addedAt,
    href: safeHref(item.href),
    place,
    city: live.city,
    ...pin,
    ...(item.geoFailed ? { geoFailed: true } : {}),
    ...(item.okWith?.length ? { okWith: item.okWith } : {}),
    adId: null,
    stopCategory: null,
    imageUrl: safeHttpUrl(opened.imageUrl) ?? (gated ? null : safeHttpUrl(item.imageUrl ?? null)),
    order: item.order ?? null,
  }
}

function judgedLocal(item: ItineraryItemLike, local: ItineraryLiveLocal): JudgedItineraryItem {
  // The Local feed's own judgement, whole (RED itinerary M2):
  // section refined from live content, school treatment by
  // content, and the feed pin rule deciding whether a precise
  // pin may ride at all. The snapshot is never a side channel
  // around any of it.
  const section = refineStoredSection(
    sectionForLocal({ category: local.category ?? '', title: local.title, description: local.description }),
    local.title,
    local.description,
    local.organiserName,
    local.address,
  )
  const school = localSchoolTreatment({
    section,
    title: local.title,
    description: local.description,
    venueName: local.organiserName,
    address: local.address,
  }) || section === 'school-fundraisers'
  const stripped = school ? stripLocalSchoolFields(local) : local
  const title = stripped.title ?? local.title
  // Date is live-derived, as in the snapshot judge: the
  // snapshot date survives only as a real occurrence of the
  // live row; anything else falls back to the live start
  // date, never a trusted string.
  const shape = {
    startDate: local.startDate,
    endDate: local.endDate ?? null,
    recurrence: local.recurrence ?? 'NONE',
    recurUntil: local.recurUntil ?? null,
  }
  const date = isDateStr(item.date) && occurrences(shape, item.date, item.date).includes(item.date)
    ? item.date
    : local.startDate
  // Pin: the feed rule over the live stored pin (the snapshot
  // pin only when the live row carries none), with the suburb
  // centroid as the school/kids-at-a-school answer. Snapshot
  // place rides only when that rule permits a precise pin;
  // a centroid answer generalises place to the suburb, so a
  // school street address saved earlier cannot leak back.
  const centroid = placeFromText({ city: local.city, suburb: local.suburb })
  const storedPin = local.lat != null && local.lng != null
    ? { lat: local.lat, lng: local.lng }
    : { lat: item.lat, lng: item.lng }
  const pin = chooseFeedPin(
    school ? 'school-fundraisers' : section,
    storedPin,
    { lat: centroid.lat, lng: centroid.lng },
    local.title,
  )
  const precise = !school
    && section !== 'school-fundraisers'
    && !(section === 'kids-family' && /\bschool\b/i.test(local.title))
  return {
    id: item.id,
    kind: 'event',
    title,
    date,
    endDate: item.endDate && item.endDate >= date ? item.endDate : null,
    time: item.time ?? (isTimeStr(local.startTime) ? local.startTime : null),
    endTime: item.endTime,
    venueName: school ? local.suburb : local.organiserName,
    suburb: local.suburb,
    note: item.note,
    addedAt: item.addedAt,
    // The redacted live path always wins over the snapshot
    // href: a slug saved before redaction can carry the
    // school name the title no longer shows.
    href: localPath({ id: local.id, title }, date),
    place: precise ? (item.place ?? local.address) : local.suburb,
    city: local.city,
    lat: pin?.lat ?? null,
    lng: pin?.lng ?? null,
    ...(item.okWith?.length ? { okWith: item.okWith } : {}),
    adId: null,
    stopCategory: null,
    // No snapshot image fallback: a locked picture (or a
    // school listing's withheld picture) stays withheld even
    // when the snapshot saved it while it was public.
    imageUrl: school
      ? null
      : safeHttpUrl(listingPicture(local.imagePath, local.sourceImageUrl, publicUrl, local.imageLocked)),
    order: item.order ?? null,
  }
}

/**
 * Judge a stored stop list against the live rows. Event stops
 * with no live public row (held-back/cancelled/hidden/
 * duplicate/deleted/unapproved/unknown — local included)
 * tombstone; custom stops ride as the person's own. Pure:
 * the route fetches rows and a lookup error never reaches
 * here (the door answers unavailable instead of tombstoning
 * from an outage).
 */
export function judgeItineraryItems(
  items: ItineraryItemLike[],
  events: ItineraryLiveEvent[],
  locals: ItineraryLiveLocal[] = [],
  now = new Date(),
): JudgedItineraryItem[] {
  const eventById = new Map(events.map((row) => [row.id, row]))
  const localById = new Map(locals.map((row) => [row.id, row]))
  return items.map((item) => {
    if (item.kind === 'custom') return judgedCustom(item)
    const live = eventById.get(item.id)
    if (live && !savedRowTombstoned(live)) return judgedEvent(item, live)
    const local = !live ? localById.get(item.id) : undefined
    if (local && local.status === 'APPROVED' && !local.duplicateOfId
      && local.expiresAt >= now && !titleHeldBack(local.title)) {
      return judgedLocal(item, local)
    }
    return tombstone(item)
  })
}
