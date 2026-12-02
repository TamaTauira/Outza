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

/** The saved rows one toggle removes: the event itself when it is saved, otherwise every saved occurrence of its series. */
export function saveRemovalRows<T extends { id: string; seriesKey?: string | null }>(list: T[], ev: T): T[] {
  const exact = list.filter((s) => s.id === ev.id)
  if (exact.length) return exact
  const key = eventSeriesKey(ev)
  if (!key) return []
  return list.filter((s) => eventSeriesKey(s) === key)
}
