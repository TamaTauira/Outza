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
 * - Write-back preservation (RED itinerary M1, final C1):
 *   a judged event stop rides back MINIMALLY — id/kind/date/
 *   addedAt/order plus the person's note, no title — so the
 *   redacted projection can never overwrite the snapshot.
 *   A minimal stop (id present, title absent) is rehydrated
 *   from the stored row by id BEFORE clean/classify/merge:
 *   note/order on the wire are genuine edits (a note field
 *   present, null included, edits/clears; absent restores
 *   the stored note — legacy wires only: the real app wire
 *   always carries the note key, and the judged tombstone
 *   now carries the person's own note, so wire note:null
 *   means genuinely cleared, never stripped-by-judgement).
 *   Every other field is the stored one, whatever the wire
 *   claims.
 *   A minimal stop naming no stored stop is malformed and
 *   fail-closed: an addition for the gate, dropped by the
 *   merge, never invented. Full-form write-backs of the
 *   judged projection likewise restore stored fields that
 *   still equal the judged form. addedAt is clamped to now
 *   on every write, so a future stamp cannot defeat a
 *   tombstone.
 * - Custom-stop shaping (RED final M-a): the app shapes a
 *   person's own stop before sending it whole — times
 *   canonicalise ('8:00pm' -> '20:00'), strings trim, an
 *   http picture drops (https-only shaping). Classification
 *   and merge compare canonicalised forms on both sides for
 *   custom stops, so shaping alone never reads as a gated
 *   mutation and never destroys the stored form: a stored
 *   http picture the wire nulls through shaping is preserved
 *   (a picture/link/pin the server itself judges unsafe is
 *   still never resurrected). A custom stop's own external
 *   link rides judgement and merge when it is https on a
 *   public host with no userinfo (the safe-url family, its
 *   port allowlist included) — the web clean preserves such
 *   an href, so the app door must not destroy it. Declared:
 *   http, javascript:, data:, bare-domain, userinfo and
 *   private-host hrefs are NOT preserved; they judge to
 *   null and a write-back never resurrects them. A pin
 *   restores as a pair only, never half.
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
 *   (savedRowTombstoned) — except the person's own note,
 *   which is their data, not snapshot leak, and rides the
 *   tombstone so they can see, edit or clear it. A live
 *   public stop keeps its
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

/* ------------------------------------------------------------------ */
/* Minimal judged stops (RED final C1)                                 */
/* ------------------------------------------------------------------ */

/**
 * The id of a minimal stop, or null when `raw` is not one.
 * Minimal is exactly what the app's stopWire sends for a
 * judged event stop: an id with NO title (absent or null).
 * A present-but-unusable title, a missing/non-string id, or
 * a note/order of the wrong type is not minimal — it is
 * malformed, and clean/classify/merge treat it fail-closed.
 */
export function minimalItineraryStopId(raw: unknown): string | null {
  const r = record(raw)
  if (!r) return null
  if (typeof r.id !== 'string' || !r.id) return null
  if ('title' in r && r.title !== null && r.title !== undefined) return null
  if ('note' in r && r.note !== null && typeof r.note !== 'string') return null
  if ('order' in r && r.order !== null
    && (typeof r.order !== 'number' || !Number.isFinite(r.order))) return null
  return r.id
}

/**
 * Rehydrate a minimal stop from the stored row (C1), before
 * any clean/classify/merge sees it: cleanItineraryItem
 * requires a title, so an unrehydrated minimal stop would
 * drop out of the whole-list PUT and delete the judged stop
 * server-side. Note/order on the wire apply as genuine
 * edits — note present (null included) edits or clears,
 * note absent restores the stored note (legacy wires; the
 * real app wire always presents the note key, and the
 * judged tombstone carries the person's own note, so a
 * presented null is a genuine clear after seeing it).
 * Every other field is the stored one, whatever kind/date/
 * addedAt the wire claims, so a minimal stop cannot
 * repurpose its id. An unknown id rehydrates to null:
 * malformed, fail-closed, never invented.
 */
export function rehydrateMinimalItineraryStop(
  raw: unknown,
  storedById: Map<string, ItineraryItemLike>,
): ItineraryItemLike | null {
  const id = minimalItineraryStopId(raw)
  if (!id) return null
  const before = storedById.get(id)
  if (!before) return null
  const r = record(raw) as Record<string, unknown>
  return cleanItineraryItem({
    ...before,
    ...('note' in r
      ? { note: typeof r.note === 'string' ? r.note.slice(0, 300) : null }
      : {}),
    ...('order' in r ? { order: r.order } : {}),
  })
}

/** One incoming stop resolved for classify/merge: minimal
 *  stops rehydrate from stored first (C1); everything else
 *  cleans exactly as the web handler cleans it. Null is
 *  malformed (unknown minimal included) — fail-closed. */
function resolveIncomingStop(
  raw: unknown,
  storedById: Map<string, ItineraryItemLike>,
): ItineraryItemLike | null {
  if (minimalItineraryStopId(raw)) return rehydrateMinimalItineraryStop(raw, storedById)
  return cleanItineraryItem(raw)
}

/* ------------------------------------------------------------------ */
/* Custom-stop shaping canonicalisation (RED final M-a)                */
/* ------------------------------------------------------------------ */

/** The app's anchored clock parse (itineraryCore
 *  parseStopClock), mirrored so '8:00pm' and '20:00' compare
 *  as the same time. An unparseable stored time keeps its
 *  trimmed spelling: shaping drops such a stop whole, it
 *  never nulls the time, so null is a genuine difference. */
function canonicalClock(value: string | null | undefined, allowMidnightEnd: boolean): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const m = value.trim().match(/^(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?\s*([aA][mM]|[pP][mM])?$/)
  if (!m) return value.trim()
  const [, hhRaw, mmRaw, ssRaw, meridiem] = m
  if (ssRaw !== undefined && ssRaw !== '00') return value.trim()
  if (mmRaw === undefined && !meridiem) return value.trim()
  let hh = Number(hhRaw)
  const mm = mmRaw === undefined ? 0 : Number(mmRaw)
  if (mm > 59) return value.trim()
  if (meridiem) {
    if (hh < 1 || hh > 12) return value.trim()
    const pm = meridiem.toLowerCase() === 'pm'
    if (pm && hh !== 12) hh += 12
    if (!pm && hh === 12) hh = 0
  } else {
    if (hh === 24 && mm === 0 && allowMidnightEnd) return '24:00'
    if (hh > 23) return value.trim()
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

const CANONICAL_STRING_LIMITS: Partial<Record<ContentField, number>> = {
  kind: 60, title: 300, date: 10, venueName: 200, suburb: 120,
  place: 400, city: 60, adId: 120, stopCategory: 60,
}

function canonicalTrimmed(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

/** The app's https-only picture shaping: an http picture, a
 *  userinfo/port spelling or junk canonicalises to null —
 *  the wire null that shaping produced, not an edit. */
function canonicalImage(value: string | null | undefined): string | null {
  const raw = canonicalTrimmed(value, 1000)
  if (!raw || /[\\\s\u0000-\u001f\u007f]/.test(raw)) return null
  if (!/^https:\/\//i.test(raw)) return null
  try {
    const parsed = new URL(raw)
    if (parsed.username || parsed.password || parsed.port || !parsed.hostname) return null
    return raw
  } catch {
    return null
  }
}

/** A custom stop's own link, judged: a site /events|/local
 *  path, or an external https link on a public host with no
 *  userinfo (safeHttpUrl: private hosts refused, port
 *  allowlist). Declared: http, javascript:, data:,
 *  bare-domain, protocol-relative and userinfo/private
 *  hrefs judge to null and are never preserved. */
function safeCustomHref(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw || raw.length > 500 || raw.includes('\\')
    || /[\s\u0000-\u001f\u007f]/.test(raw)) return null
  if (/^\/(events|local)\//.test(raw)) return raw
  if (!/^https:\/\//i.test(raw)) return null
  return safeHttpUrl(raw)
}

function isExternalCustomHref(value: string | null | undefined): boolean {
  const href = safeCustomHref(value)
  return !!href && /^https:\/\//i.test(href)
}

function canonicalHref(value: string | null | undefined): string | null {
  return safeCustomHref(value)
}

function isRealYmd(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false
  const d = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value
}

/** A custom stop field in the form the app's shaping would
 *  send it, so stored, judged and wire forms compare alike
 *  (M-a). Only custom stops shape this way on the wire;
 *  judged event stops ride minimal and rehydrate instead. */
function canonicalCustomField(item: ItineraryItemLike, field: ContentField): unknown {
  switch (field) {
    case 'time': return canonicalClock(item.time, false)
    case 'endTime': return canonicalClock(item.endTime, true)
    case 'imageUrl': return canonicalImage(item.imageUrl)
    case 'href': return canonicalHref(item.href)
    case 'lat':
    case 'lng': {
      // Shaping keeps a pin only as a valid pair.
      const { lat, lng } = item
      const pairOk = typeof lat === 'number' && Number.isFinite(lat) && lat >= -90 && lat <= 90
        && typeof lng === 'number' && Number.isFinite(lng) && lng >= -180 && lng <= 180
      return pairOk ? item[field] : null
    }
    case 'endDate': {
      const endDate = canonicalTrimmed(item.endDate, 10)
      const date = canonicalTrimmed(item.date, 10)
      return isRealYmd(endDate) && date && endDate >= date ? endDate : null
    }
    case 'addedAt': return item.addedAt
    case 'geoFailed': return item.geoFailed === true
    case 'okWith': return item.okWith?.length ? item.okWith : null
    default: return canonicalTrimmed(item[field], CANONICAL_STRING_LIMITS[field] ?? 300)
  }
}

function canonicalCustomNote(item: ItineraryItemLike): string | null {
  return canonicalTrimmed(item.note, 300)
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
  const storedById = new Map(stored.items.map((item) => [item.id, item]))
  const seen = new Set<string>()
  for (const raw of b.items) {
    // Minimal judged stops rehydrate from stored before
    // clean (C1); an unknown minimal id resolves null and
    // classifies addition, fail-closed — never a removal
    // that silently deletes, never an invented stop.
    const item = resolveIncomingStop(raw, storedById)
    if (!item || seen.has(item.id)) return 'addition'
    seen.add(item.id)
    const before = visible.get(item.id)
    if (!before) return 'addition'
    const judged = judgedById.get(item.id)
    for (const field of CONTENT_FIELDS) {
      const incoming = fieldValue(item, field)
      if (sameField(incoming, fieldValue(before, field))) continue
      if (judged && sameField(incoming, fieldValue(judged, field))) continue
      // A custom external https link shapes to null for
      // display; a null wire href against a stored external
      // link is that shaping (or a client without preserved
      // originals), never a clear — the app has no href
      // clear, and the link must not read as a mutation.
      if (field === 'href' && before.kind === 'custom' && incoming === null
        && isExternalCustomHref(before.href)) continue
      // Custom shaping is not a mutation (M-a): '8:00pm'
      // shaped to '20:00', a trimmed title, an http picture
      // shaped to null — canonical forms compare alike.
      if (before.kind === 'custom'
        && (sameField(canonicalCustomField(item, field), canonicalCustomField(before, field))
          || (judged && sameField(canonicalCustomField(item, field), canonicalCustomField(judged, field))))) {
        continue
      }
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
 * a cancelled stop's tombstone title and stripped place/
 * pin/image/href and nulled adId/stopCategory never overwrite
 * the snapshot, so cancel → rename/reorder in the app →
 * listing restored paints the original stop again. The
 * tombstone carries the person's own note, so a carried
 * note survives and a presented null is a genuine clear.
 * A field that differs from the judged form is a
 * genuine edit (a new note, a cleared visible note, a
 * reorder, an adult's content change) and applies as sent.
 * Minimal judged stops rehydrate from stored first (C1):
 * note/order apply, everything else is the stored stop, and
 * an unknown minimal id drops as malformed. A custom stop
 * compares canonicalised (M-a), so shaping — a canonical
 * time, a trim, an http picture nulled by https-only
 * shaping — preserves the stored form instead of destroying
 * it; the one exception is a custom href/image/pin the
 * server itself judges unsafe (a javascript: picture, a
 * non-https/userinfo/private-host href, an out-of-range or
 * half pin): write-back keeps the sanitised value rather
 * than resurrecting it, and a pin restores as a pair only,
 * never half. A custom external https link is the person's
 * own and is preserved through judgement and merge. New
 * stops ride as sent. Malformed entries drop and duplicate
 * ids keep the first, exactly as the web handler's clean
 * would. addedAt is clamped to `now`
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
    const item = resolveIncomingStop(raw, storedById)
    if (!item || seen.has(item.id)) continue
    seen.add(item.id)
    const before = storedById.get(item.id)
    const judged = judgedById.get(item.id)
    let merged: ItineraryItemLike = item
    // A minimal stop already IS the stored stop plus its
    // note/order edits (C1): the judged-restore below must
    // not second-guess it — the tombstone carries the
    // person's own note, so a presented note:null is a
    // genuine clear after seeing it, and restoring over it
    // would undo the person's clear.
    if (before && !minimalItineraryStopId(raw) && (judged || before.kind === 'custom')) {
      merged = { ...item }
      const custom = before.kind === 'custom'
      const unchanged = (field: ContentField): boolean => {
        if (judged && sameField(fieldValue(item, field), fieldValue(judged, field))) return true
        // Shaped-null external link (see classify): preserve
        // the stored https href, it was never cleared.
        if (field === 'href' && custom && (item.href ?? null) === null
          && isExternalCustomHref(before.href)) return true
        // Custom shaping canonicalisation (M-a) is unchanged
        // content, against the stored form and the judged
        // form alike.
        return custom
          && (sameField(canonicalCustomField(item, field), canonicalCustomField(before, field))
            || (!!judged
              && sameField(canonicalCustomField(item, field), canonicalCustomField(judged, field))))
      }
      const restore = (field: ContentField) => {
        if (!unchanged(field)) return
        if (custom && field === 'href') {
          // Preserve the person's own link — site path or
          // external https on a public host, no userinfo —
          // exactly as judged; http/javascript:/data:/
          // userinfo/private hrefs stay sanitised away.
          merged.href = safeCustomHref(before.href)
        } else if (custom && field === 'imageUrl') {
          // Preserve the stored http picture shaping nulled
          // (M-a); a picture the server judges unsafe
          // (javascript:, userinfo, private host) stays gone.
          merged.imageUrl = safeHttpUrl(before.imageUrl ?? null) ? before.imageUrl : null
        } else {
          Object.assign(merged, { [field]: before[field] })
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
      if (judged && sameField(item.note ?? null, judged.note ?? null)) {
        merged.note = before.note
      } else if (custom && canonicalCustomNote(item) === canonicalCustomNote(before)) {
        merged.note = before.note
      }
      restore('addedAt')
      restore('place')
      restore('city')
      restore('adId')
      restore('stopCategory')
      if (judged && sameField(item.order ?? null, judged.order ?? null)) {
        merged.order = before.order
      }
      restore('href')
      // Pin restores as a PAIR only, never half: the pair is
      // unchanged when it still equals the judged pair (or,
      // custom, canonicalises alike — shaping keeps a pin
      // only as a valid pair, so a shaped null/null against
      // a stored half/invalid pin is unchanged). Unchanged
      // restores the
      // stored pair whole — a stored half pin restores to
      // null/null, never its one coordinate. A differing
      // pair is a genuine pin edit and applies as a pair;
      // a half incoming pin applies as null/null.
      const pinUnchanged = (!!judged
          && sameField(item.lat ?? null, judged.lat ?? null)
          && sameField(item.lng ?? null, judged.lng ?? null))
        || (custom
          && ((sameField(canonicalCustomField(item, 'lat'), canonicalCustomField(before, 'lat'))
              && sameField(canonicalCustomField(item, 'lng'), canonicalCustomField(before, 'lng')))
            || (!!judged
              && sameField(canonicalCustomField(item, 'lat'), canonicalCustomField(judged, 'lat'))
              && sameField(canonicalCustomField(item, 'lng'), canonicalCustomField(judged, 'lng')))))
      const pin = pinUnchanged ? safePin(before.lat, before.lng) : safePin(item.lat, item.lng)
      merged.lat = pin.lat
      merged.lng = pin.lng
      restore('imageUrl')
      // Flags the tombstone form drops entirely: absence in
      // the judged projection is not a user edit.
      if (judged?.geoFailed !== true && item.geoFailed !== true && before.geoFailed) {
        merged.geoFailed = true
      }
      if (!judged?.okWith?.length && !item.okWith?.length && before.okWith?.length) {
        merged.okWith = before.okWith
      }
    }
    // Output invariants: a pin is a pair or nothing (never
    // half, minimal rehydration included), and a custom
    // stop's href is a judged link or null — a dangerous
    // scheme a client writes directly is sanitised here,
    // never stored to leak back through another surface.
    merged = {
      ...merged,
      ...safePin(merged.lat, merged.lng),
      ...(merged.kind === 'custom' || before?.kind === 'custom'
        ? { href: safeCustomHref(merged.href) }
        : {}),
      addedAt: Math.min(merged.addedAt, now),
    }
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
    // The person's own note is their data, not snapshot
    // leak: it rides the tombstone so the app can show,
    // edit or clear it, and wire note:null then means
    // genuinely cleared — never stripped by judgement.
    note: item.note,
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
 *  non-http image or a dangerous href into the app. Their
 *  own external https link (public host, no userinfo) rides
 *  whole — the web clean preserves it, so judgement must
 *  not strip what merge would then destroy. Declared: http
 *  and every non-https scheme judge to null. */
function judgedCustom(item: ItineraryItemLike): JudgedItineraryItem {
  return {
    ...item,
    href: safeCustomHref(item.href),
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
    // A gated row's snapshot href is a slug saved before
    // redaction and can carry the school/community name the
    // redacted title no longer shows (RED final M-b): gated
    // rows ride the opaque listing-<id> href, exactly as the
    // snapshot judge builds it, never the snapshot slug.
    href: gated ? `/events/listing-${item.id}` : safeHref(item.href),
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
