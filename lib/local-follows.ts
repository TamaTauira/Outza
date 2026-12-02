/**
 * Suburb follows for VibePeep Local (B9 / R-51): the "new near you" loop.
 *
 * Device-held, like guest saves and the itinerary: a person follows a
 * suburb on this device, and the Local board shows what has appeared in
 * their followed suburbs since their last visit. The "new" baseline is
 * client-held — the same pattern B4's return strip uses (no schema change,
 * no new tracking): the first time a followed suburb's listings are seen
 * they are recorded silently, and only listings that arrive afterwards are
 * ever called new. Nothing is sent to a server and nothing is invented:
 * with no baseline there is no "new" claim, just the follow itself.
 *
 * A listing's identity is the listing, not the date: a weekly market is
 * the same listing next week, so it is new once, not every week. Imported
 * venue series are the exception — each date is its own row — so a
 * venue-flagged item keys on its series (title + suburb) instead of its
 * row id, and a place you already know is never "new" again either.
 */

export interface SuburbFollow { city: string; suburb: string }

export interface NearYouItem {
  id: string
  kind?: string | null
  date: string
  suburb: string
  city: string
  /** Series identity for venue-flagged items (title + suburb), whose dates are separate rows. */
  seriesKey?: string | null
}

const FOLLOWS_KEY = 'vp-local-suburb-follows'
const SEEN_KEY = 'vp-local-suburb-seen'
const SEEN_CAP = 500

export const followKey = (f: SuburbFollow) => `${f.city}|${f.suburb}`.toLowerCase()
export const nearYouItemKey = (item: NearYouItem) => item.seriesKey ?? `${item.kind ?? 'row'}:${item.id}`

const samePlace = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

export function isFollowed(follows: SuburbFollow[], city: string, suburb: string): boolean {
  return follows.some((f) => samePlace(f.city, city) && samePlace(f.suburb, suburb))
}

export function toggleFollow(follows: SuburbFollow[], city: string, suburb: string): SuburbFollow[] {
  if (isFollowed(follows, city, suburb)) return follows.filter((f) => !(samePlace(f.city, city) && samePlace(f.suburb, suburb)))
  return [...follows, { city, suburb }]
}

const baselineOf = (seen: Record<string, string[]>, key: string): string[] | null => {
  const value = seen[key]
  return Array.isArray(value) ? value : null
}

/**
 * Listings in followed suburbs that were not in the seen baseline. A
 * followed suburb with no baseline yet contributes nothing — its current
 * listings become the baseline instead of being dressed up as new.
 */
export function freshNearYou<T extends NearYouItem>(items: T[], follows: SuburbFollow[], seen: Record<string, string[]>): T[] {
  return items.filter((item) => {
    const follow = follows.find((f) => samePlace(f.city, item.city) && samePlace(f.suburb, item.suburb))
    if (!follow) return false
    const baseline = baselineOf(seen, followKey(follow))
    if (!baseline) return false
    return !baseline.includes(nearYouItemKey(item))
  })
}

/** Fold the currently visible followed-suburb listings into the baseline. */
export function recordSeen<T extends NearYouItem>(items: T[], follows: SuburbFollow[], seen: Record<string, string[]>): Record<string, string[]> {
  const next: Record<string, string[]> = { ...seen }
  for (const follow of follows) {
    const keys = items.filter((i) => samePlace(i.city, follow.city) && samePlace(i.suburb, follow.suburb)).map(nearYouItemKey)
    if (!keys.length && !next[followKey(follow)]) continue
    const merged = [...(baselineOf(next, followKey(follow)) ?? [])]
    for (const k of keys) if (!merged.includes(k)) merged.push(k)
    next[followKey(follow)] = merged.slice(-SEEN_CAP)
  }
  return next
}

export function readSuburbFollows(): SuburbFollow[] {
  try {
    const raw = window.localStorage.getItem(FOLLOWS_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((f) => f && typeof f.city === 'string' && typeof f.suburb === 'string') : []
  } catch { return [] }
}

export function writeSuburbFollows(follows: SuburbFollow[]) {
  try { window.localStorage.setItem(FOLLOWS_KEY, JSON.stringify(follows)) } catch {}
}

export function readSuburbSeen(): Record<string, string[]> {
  try {
    const raw = window.localStorage.getItem(SEEN_KEY)
    const parsed = raw ? JSON.parse(raw) : {}
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
  } catch { return {} }
}

export function writeSuburbSeen(seen: Record<string, string[]>) {
  try { window.localStorage.setItem(SEEN_KEY, JSON.stringify(seen)) } catch {}
}

/** Drop a suburb's baseline (on unfollow, so a later re-follow starts honestly from that day). */
export function clearSuburbSeen(city: string, suburb: string) {
  const seen = readSuburbSeen()
  const key = followKey({ city, suburb })
  if (key in seen) {
    delete seen[key]
    writeSuburbSeen(seen)
  }
}
