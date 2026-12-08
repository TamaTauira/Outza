import { CITIES } from './cities'
import { toSydneyParts } from './event-store-parts'
import { isPastEvent } from './seo'

/**
 * Saved favourites are per account. A device cache from another account is
 * never uploaded or shown.
 *
 * Signed-out saves are the one exception, and they belong to no account:
 * they sit in this device's guest bucket until a sign-in lands the ones the
 * account doesn't already hold (guestSavesToLand), through the account's own
 * one-at-a-time save path. The bucket is emptied as they land, so the next
 * account on this device starts from its own saves only.
 */

export const SAVED_KEY_PREFIX = 'sydney-events-saved-v1'
export const LEGACY_SAVED_KEY = 'sydney-events-saved-v1'
export const REMOVED_KEY_PREFIX = 'sydney-events-saved-removed-v1'
export const LEGACY_REMOVED_KEY = 'sydney-events-saved-removed-v1'
export const PENDING_KEY_PREFIX = 'sydney-events-saved-pending-v1'

/** Storage key for one account. Null when signed out — nothing is shared across accounts. */
export function savedStorageKey(userId: string | null | undefined): string | null {
  if (!userId) return null
  return `${SAVED_KEY_PREFIX}:user:${userId}`
}

export function pendingStorageKey(userId: string): string {
  return `${PENDING_KEY_PREFIX}:user:${userId}`
}

export const GUEST_SAVED_KEY = 'sydney-events-saved-v1:guest'

/** Storage key for this device's signed-out saves. One bucket per device; it is not an account cache. */
export function guestStorageKey(): string {
  return GUEST_SAVED_KEY
}

/** The join ask is made once, when the second event is saved on this device. */
export function joinAskDue(guestCountAfterSave: number, alreadyAsked: boolean): boolean {
  return guestCountAfterSave >= 2 && !alreadyAsked
}

/**
 * Which of this device's signed-out saves land in an account at sign-in.
 * A save the account already holds — the same event, or another date of a
 * series it already holds — is not landed twice. The rest are queued
 * through the account's own one-at-a-time save path, never a bulk import.
 */
export function guestSavesToLand<T extends { id: string; seriesKey?: string | null }>(guest: T[], account: T[]): T[] {
  const ids = new Set(account.map((row) => row.id))
  const series = new Set(account.map((row) => eventSeriesKey(row)).filter(Boolean))
  return guest.filter((row) => {
    if (ids.has(row.id)) return false
    const key = eventSeriesKey(row)
    return !(key && series.has(key))
  })
}

/** Badge count. Signed out is always zero, even if this browser still holds another account's cache. */
export function visibleSavedCount(signedIn: boolean, accountCount: number): number {
  if (!signedIn) return 0
  return Math.max(0, accountCount)
}

/**
 * Event ids to push up when an account is linked.
 * Only this account's pending toggles. The legacy shared list is never uploaded.
 */
const LOCAL_SAVE_ID = /^local-[A-Za-z0-9]+-\d{4}-\d{2}-\d{2}$/

export function isLocalSaveId(id: string) {
  return LOCAL_SAVE_ID.test(id)
}

/**
 * Local listings are not board events, so the account payload never includes them.
 * Keep this account's device copies when the server list is applied.
 */
export function keepDeviceLocalSaves<T extends { id: string }>(server: T[], device: T[]): T[] {
  const seen = new Set(server.map((row) => row.id))
  const extra = device.filter((row) => isLocalSaveId(row.id) && !seen.has(row.id))
  return extra.length ? [...server, ...extra] : server
}

export function savesToUpload(userId: string | null | undefined, pendingEventIds: string[]): string[] {
  if (!userId) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const id of pendingEventIds) {
    if (typeof id !== 'string' || !id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * A recurring series reads as saved as a whole. Board events carry the series
 * key ingest assigned them (same title, venue and city), so one saved
 * occurrence stands for the run: another date of the same series presents as
 * saved, and toggling it takes the series back out. Local listings keep
 * per-date saves — their ids encode the date and they carry no series key.
 */
export function eventSeriesKey(ev: { seriesKey?: string | null }): string | null {
  return typeof ev.seriesKey === 'string' && ev.seriesKey ? ev.seriesKey : null
}

export function isSavedEvent(
  list: { id: string; seriesKey?: string | null }[],
  id: string,
  seriesKey?: string | null,
): boolean {
  if (list.some((s) => s.id === id)) return true
  const key = seriesKey ?? null
  return !!key && list.some((s) => eventSeriesKey(s) === key)
}

/**
 * The double-fire guard for one save toggle (P1-006): a second toggle of
 * the same event landing inside this window is the same tap arriving
 * twice (a double-click, a button and its row both firing), not a
 * deliberate unsave — toggle is a pure flip, so without the guard the
 * pair silently cancels the save the visitor just made. Deliberate
 * toggles are seconds apart at the fastest; 400ms only swallows the
 * duplicate.
 */
export const REPEAT_TOGGLE_WINDOW_MS = 400

/** True when a toggle at `now` repeats the previous toggle of the same event inside the double-fire window. */
export function isRepeatToggle(lastAt: number | undefined, now: number, windowMs = REPEAT_TOGGLE_WINDOW_MS): boolean {
  return lastAt !== undefined && now >= lastAt && now - lastAt < windowMs
}

/** The saved rows one toggle removes: the event itself when it is saved, otherwise every saved occurrence of its series. */
export function saveRemovalRows<T extends { id: string; seriesKey?: string | null }>(list: T[], ev: T): T[] {
  const exact = list.filter((s) => s.id === ev.id)
  if (exact.length) return exact
  const key = eventSeriesKey(ev)
  if (!key) return []
  return list.filter((s) => eventSeriesKey(s) === key)
}

/**
 * Saved reads soonest first (B10 / R-47): the next thing on is the first
 * thing on the page, not the bottom of a save-order list. Ordering is by
 * the event's own date, then its clock time — an untimed event sits after
 * the day's timed ones — then id, so the order is stable across renders.
 */
export function sortSavedSoonest<T extends { id: string; date: string; time?: string | null }>(list: T[]): T[] {
  const key = (ev: T) => `${ev.date.slice(0, 10)} ${ev.time && /^\d{1,2}:\d{2}/.test(ev.time) ? ev.time : '99:99'}`
  return [...list].sort((a, b) => key(a).localeCompare(key(b)) || a.id.localeCompare(b.id))
}

const DAY_MS = 86400000

/** The slice of a saved event the past/upcoming partition reads. */
export type SavedTiming = {
  date: string
  endDate?: string | null
  time?: string | null
  endTime?: string | null
  endsAt?: string | null
  startsAt?: string | null
  allDay?: boolean | null
  city?: string | null
}

/**
 * Past vs upcoming for the Saved page (audit v3 H6, corrected by audit
 * v4 H1): a save is PAST once the end of the session the user saved has
 * passed. What counts as the end, deliberately:
 * - With a clock end time, the end is that time on the save's own date
 *   (an after-midnight finish rolls to the next morning, as elsewhere).
 *   The listing's endDate does NOT extend a timed session: endDate is
 *   the last date of the listing's run or series (Bauble Workshop's
 *   record spans Thu 3 & Thu 10 Dec, 12:00-13:00 each day), and v3's
 *   partition delegated to isPastEvent — the board's finished rule,
 *   which keeps a listing alive until its endDate — so the Thu 3 Dec
 *   session stayed "upcoming" until Thu 10 Dec and was counted in
 *   Coming up. That is the v4 H1 root cause: the partition was built,
 *   but it judged a different end than the save's own session end.
 * - With no end time, no finish is invented (the settled multi-day
 *   end-time guard convention): the save stays upcoming for the whole
 *   of its last day — its endDate's day when the listing spans days,
 *   else its own day — exactly as isPastEvent judges it.
 * - A stored endsAt instant in the past is past, as in isPastEvent.
 * The partition is display-only: nothing stored changes, and a past
 * save is still the user's save — it is shown under "Past saves",
 * excluded from the "Coming up" count and never badged NEXT UP.
 */
export function isPastSave(ev: SavedTiming, now = new Date()): boolean {
  const end = clockMinutesOf(ev.endTime)
  const start = clockMinutesOf(ev.time)
  // A real clock finish (00:00-00:00 is the all-day placeholder, not a
  // finish) is judged on the save's own date: the endDate span is the
  // listing's run, not this session's length.
  if (end != null && !(end === 0 && (start == null || start === 0))) {
    return isPastEvent({ ...ev, endDate: null }, now)
  }
  return isPastEvent(ev, now)
}

export function partitionSaved<T extends SavedTiming>(list: T[], now = new Date()): { upcoming: T[]; past: T[] } {
  const upcoming: T[] = []
  const past: T[] = []
  for (const ev of list) (isPastSave(ev, now) ? past : upcoming).push(ev)
  return { upcoming, past }
}

function clockMinutesOf(value?: string | null): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec((value ?? '').trim())
  if (!m) return null
  const mins = Number(m[1]) * 60 + Number(m[2])
  return mins >= 0 && mins < 1440 ? mins : null
}

/**
 * Whether a save's start is still ahead at `now` (audit v3 H6: NEXT UP =
 * the earliest save with start > now). A stored startsAt instant decides
 * directly. Otherwise the start is the event's own wall clock in its own
 * city (Sydney for a city-less save, matching isPastEvent): a future
 * date is ahead; today is ahead only with a clock time still to come —
 * an untimed or all-day save for today has already begun (it is on now,
 * not next up), and a past date never is.
 */
export function savedStartInFuture(ev: SavedTiming, now = new Date()): boolean {
  const startsAtMs = ev.startsAt ? new Date(ev.startsAt).getTime() : NaN
  if (!Number.isNaN(startsAtMs)) return startsAtMs > now.getTime()
  const city = CITIES.find((c) => c.name === ev.city) ?? CITIES[0]
  const parts = toSydneyParts(now, city.tz)
  const startKey = (ev.date ?? '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startKey)) return false
  if (startKey !== parts.date) return startKey > parts.date
  const start = clockMinutesOf(ev.time)
  if (start == null) return false
  const nowMin = clockMinutesOf(parts.time)
  return nowMin != null && start > nowMin
}

/**
 * The NEXT UP save (audit v3 H6): from the upcoming saves in soonest
 * order, the first whose start is still ahead. A save that is on now —
 * started, not yet finished — is upcoming but is not NEXT UP; when no
 * save starts in the future there is no NEXT UP at all.
 */
export function nextUpSave<T extends SavedTiming>(upcomingSoonest: T[], now = new Date()): T | null {
  return upcomingSoonest.find((ev) => savedStartInFuture(ev, now)) ?? null
}

/**
 * The parts of a saved event's "when" (B10 / R-47): a date label that
 * carries the year whenever the event is not in today's year — a January
 * save read as this January is how tonight ended up buried under next
 * year's gigs — plus a relative label for the near term ("Today",
 * "Tomorrow", "In 3 days", up to 13 days out). Dates are the stored
 * YYYY-MM-DD keys, compared in UTC like every other board date.
 */
export function savedWhenParts(dateIso: string, todayKey: string): { year: number | null; relative: string | null } {
  const key = (dateIso ?? '').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !/^\d{4}-\d{2}-\d{2}$/.test(todayKey)) return { year: null, relative: null }
  const then = Date.parse(`${key}T00:00:00Z`)
  const now = Date.parse(`${todayKey}T00:00:00Z`)
  if (!Number.isFinite(then) || !Number.isFinite(now)) return { year: null, relative: null }
  const days = Math.round((then - now) / DAY_MS)
  const year = key.slice(0, 4) !== todayKey.slice(0, 4) ? Number(key.slice(0, 4)) : null
  const relative = days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : days >= 2 && days <= 13 ? `In ${days} days` : null
  return { year, relative }
}
