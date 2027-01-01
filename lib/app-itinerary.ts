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
 * - Age: ADDING a stop (an event or custom stop whose id is
 *   not already a visible stored stop) is a stated preference,
 *   so an undeclared-age account must declare first and a
 *   declared under-15 cannot add. Taking things away is never
 *   gated: a PUT whose stops are a subset of the visible
 *   stored stops (removal, clear, rename, reorder, note edit)
 *   passes without the gate — a preference can always be
 *   taken back. Reads are never gated.
 * - Rate: writes are capped per person per hour (below).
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
  isSchoolTreatmentRow,
  redactCommunityPublic,
  redactSchoolNames,
  savedRowTombstoned,
  stripStreetAddresses,
  titleHeldBack,
} from '@/lib/community-shared'
import { isDateStr, isTimeStr, localPath } from '@/lib/local-shared'
import { listingPicture } from '@/lib/local-images'
import { ageState, conservativeAge, MIN_AGE, type AgeState } from '@/lib/profile-shared'
import { safeHttpUrl } from '@/lib/safe-url'
import { publicUrl } from '@/lib/s3'
import {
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
  /** PUT carrying a stop that is not a visible stored stop —
   *  age-gated. */
  | 'addition'
  /** Not a recognisable write: the web handler answers its own
   *  400/409/413; the gate does not pre-empt its error shape. */
  | 'invalid'

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

/**
 * Classify an itinerary PUT for the age gate.
 * `visibleStoredIds` is the id set of the stops currently
 * visible on the account (stored items minus tombstoned), or
 * null when it has not been read. With null, only the shape
 * is judged: a recognisable PUT classifies 'addition' so the
 * caller knows a stored read is worth doing before refusing.
 * Fail-closed: a malformed stop entry classifies as addition,
 * never as removal.
 */
export function classifyItineraryWrite(
  body: unknown,
  visibleStoredIds: ReadonlySet<string> | null,
): ItineraryWriteKind {
  const b = record(body)
  if (!b) return 'invalid'
  if (!Array.isArray(b.items) || b.items.length > MAX_ITINERARY_ITEMS) return 'invalid'
  if (!visibleStoredIds) return 'addition'
  for (const raw of b.items) {
    const item = record(raw)
    if (!item || typeof item.id !== 'string' || !item.id || !visibleStoredIds.has(item.id)) {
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
  address: string | null
  suburb: string
  city: string
  startDate: string
  endDate?: string | null
  startTime: string | null
  organiserName: string | null
  imagePath?: string | null
  sourceImageUrl?: string | null
  imageLocked?: boolean | null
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
  const school = isSchoolTreatmentRow({
    title: local.title,
    description: local.description,
    venueName: local.organiserName,
    venueAddress: local.address,
    organiserName: local.organiserName,
  })
  const title = school ? redactSchoolNames(stripStreetAddresses(local.title)) : local.title
  return {
    id: item.id,
    kind: 'event',
    title,
    date: item.date,
    endDate: item.endDate ?? null,
    time: item.time ?? (isTimeStr(local.startTime) ? local.startTime : null),
    endTime: item.endTime,
    venueName: school ? local.suburb : (local.organiserName ?? item.venueName),
    suburb: local.suburb,
    note: item.note,
    addedAt: item.addedAt,
    href: safeHref(item.href) ?? localPath({ id: local.id, title }, item.date),
    place: school ? local.suburb : (item.place ?? local.address),
    city: local.city,
    ...(school ? { lat: null, lng: null } : safePin(item.lat, item.lng)),
    ...(item.okWith?.length ? { okWith: item.okWith } : {}),
    adId: null,
    stopCategory: null,
    imageUrl: school
      ? null
      : safeHttpUrl(listingPicture(local.imagePath, local.sourceImageUrl, publicUrl, local.imageLocked))
        ?? safeHttpUrl(item.imageUrl ?? null),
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
