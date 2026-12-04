/**
 * Pure rules for the account itinerary sync (B10 / R-40).
 *
 * The Itinerary used to live only in this browser's storage, keyed per
 * account, and signing out emptied the guest list — the plan self-
 * destructed. It now also lives on the account (one row per person,
 * the whole stop list as JSON — the UserCollection pattern, E2E-38).
 * The device copy stays the working cache; these functions decide how
 * the two copies reconcile, and what shape is allowed to cross the
 * wire in either direction. No storage, no fetch, no clock reads
 * beyond the stamps passed in — the client in lib/itinerary.ts and
 * the route in app/api/me/itinerary share them.
 */

export interface ItineraryItemLike {
  id: string
  kind: 'event' | 'custom'
  title: string
  date: string
  endDate?: string | null
  time: string | null
  endTime: string | null
  venueName: string | null
  suburb: string | null
  note: string | null
  addedAt: number
  href?: string | null
  place?: string | null
  city?: string | null
  lat?: number | null
  lng?: number | null
  geoFailed?: boolean
  okWith?: string[]
  adId?: string | null
  stopCategory?: string | null
  imageUrl?: string | null
  order?: number | null
}

export const MAX_ITINERARY_ITEMS = 200

const str = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.slice(0, max) : null)
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * One stop, cleaned for the wire or the account row. Returns null for
 * anything that cannot be a stop (no id, no title, no usable date) —
 * a malformed entry is dropped, never repaired into a fake one.
 */
export function cleanItineraryItem(raw: unknown): ItineraryItemLike | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  const id = str(e.id, 160)
  const title = str(e.title, 300)
  const date = str(e.date, 10)
  if (!id || !title || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const okWith = Array.isArray(e.okWith) ? e.okWith.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 160)).slice(0, 50) : undefined
  return {
    id,
    kind: e.kind === 'custom' ? 'custom' : 'event',
    title,
    date,
    endDate: str(e.endDate, 10),
    time: str(e.time, 40),
    endTime: str(e.endTime, 40),
    venueName: str(e.venueName, 200),
    suburb: str(e.suburb, 120),
    note: str(e.note, 300),
    addedAt: num(e.addedAt) ?? 0,
    href: str(e.href, 500),
    place: str(e.place, 400),
    city: str(e.city, 60),
    lat: num(e.lat),
    lng: num(e.lng),
    ...(e.geoFailed === true ? { geoFailed: true } : {}),
    ...(okWith?.length ? { okWith } : {}),
    adId: str(e.adId, 120),
    stopCategory: str(e.stopCategory, 60),
    imageUrl: str(e.imageUrl, 1000),
    order: num(e.order),
  }
}

/** A whole list, cleaned and capped. Non-array input reads as empty. */
export function cleanItineraryItems(raw: unknown): ItineraryItemLike[] {
  if (!Array.isArray(raw)) return []
  const out: ItineraryItemLike[] = []
  const seen = new Set<string>()
  for (const entry of raw) {
    const clean = cleanItineraryItem(entry)
    if (!clean || seen.has(clean.id)) continue
    seen.add(clean.id)
    out.push(clean)
    if (out.length >= MAX_ITINERARY_ITEMS) break
  }
  return out
}

/** Removal markers, cleaned: stop id → when it was removed (epoch ms). Capped at the 500 NEWEST — dropping the newest would resurrect the most recently removed stops. */
export function cleanTombstones(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const valid = Object.entries(raw as Record<string, unknown>)
    .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1]) && entry[1] > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 500)
  const out: Record<string, number> = {}
  for (const [key, value] of valid) out[key.slice(0, 160)] = value
  return out
}

/** Tombstone sets compared by content, never by key order (which differs per device and per JSONB round-trip). */
export function sameTombstones(a: Record<string, number>, b: Record<string, number>): boolean {
  const aKeys = Object.keys(a)
  if (aKeys.length !== Object.keys(b).length) return false
  return aKeys.every((key) => b[key] === a[key])
}

/** Two tombstone sets combined: the later removal wins per stop. */
export function mergeTombstones(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const out = { ...a }
  for (const [key, value] of Object.entries(b)) {
    if (typeof value === 'number' && (out[key] == null || value > out[key])) out[key] = value
  }
  return out
}

/** True when a stop was removed at or after the copy being looked at was added. A re-add (newer addedAt) survives its own tombstone. */
export function isTombstoned(item: Pick<ItineraryItemLike, 'id' | 'addedAt'>, tombstones: Record<string, number>): boolean {
  const at = tombstones[item.id]
  return at != null && item.addedAt <= at
}

/**
 * Union of the device list and the account list, by stop id: a stop
 * that exists on either side survives the merge — except a stop a
 * tombstone kills, because a union alone cannot tell "removed here"
 * from "not yet arrived", and a clear-all would resurrect at the
 * next sync. When both sides hold the same stop, the account copy
 * wins if the account row was written after this device last synced
 * (its edits are the newer ones); otherwise the device copy wins.
 * The result keeps the device list's order, with account-only stops
 * appended in their account order.
 */
export function mergeItineraryItems(
  local: ItineraryItemLike[],
  remote: ItineraryItemLike[],
  opts: { remoteNewer: boolean; tombstones?: Record<string, number> },
): ItineraryItemLike[] {
  const tombstones = opts.tombstones ?? {}
  const remoteById = new Map(remote.map((item) => [item.id, item]))
  const seen = new Set<string>()
  const out: ItineraryItemLike[] = []
  for (const item of local) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    const other = remoteById.get(item.id)
    const winner = other && opts.remoteNewer ? other : item
    if (!isTombstoned(winner, tombstones)) out.push(winner)
  }
  for (const item of remote) {
    if (seen.has(item.id)) continue
    seen.add(item.id)
    if (!isTombstoned(item, tombstones)) out.push(item)
  }
  return out.slice(0, MAX_ITINERARY_ITEMS)
}

/** True when two stop lists carry the same stops with the same content (order-insensitive). */
export function sameItineraryItems(a: ItineraryItemLike[], b: ItineraryItemLike[]): boolean {
  if (a.length !== b.length) return false
  const byId = new Map(b.map((item) => [item.id, item]))
  return a.every((item) => {
    const other = byId.get(item.id)
    if (!other) return false
    const okWith = item.okWith ?? []
    const otherOkWith = other.okWith ?? []
    return item.kind === other.kind
      && item.title === other.title
      && item.date === other.date
      && (item.endDate ?? null) === (other.endDate ?? null)
      && item.time === other.time
      && item.endTime === other.endTime
      && item.venueName === other.venueName
      && item.suburb === other.suburb
      && item.note === other.note
      && item.addedAt === other.addedAt
      && (item.href ?? null) === (other.href ?? null)
      && (item.place ?? null) === (other.place ?? null)
      && (item.city ?? null) === (other.city ?? null)
      && (item.lat ?? null) === (other.lat ?? null)
      && (item.lng ?? null) === (other.lng ?? null)
      && (item.geoFailed ?? false) === (other.geoFailed ?? false)
      && okWith.length === otherOkWith.length
      && okWith.every((id, i) => id === otherOkWith[i])
      && (item.adId ?? null) === (other.adId ?? null)
      && (item.stopCategory ?? null) === (other.stopCategory ?? null)
      && (item.imageUrl ?? null) === (other.imageUrl ?? null)
      && (item.order ?? null) === (other.order ?? null)
  })
}
