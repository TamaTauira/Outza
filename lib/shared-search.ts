/**
 * ONE search state for the three doors (audit v3 H3): the hero vibe box,
 * the board keyword search (the shared FilterBar, on Discover and Local)
 * and the Ask sheet are one room. Whatever is typed in any of them lives
 * here — in memory for the live page, mirrored to sessionStorage so a
 * remount (the Ask sheet mounts fresh on every open) or a soft navigation
 * still finds it — and every other mounted door is told about it through
 * the `vp-shared-search` window event, so the boxes mirror each other
 * instead of each keeping a private, divergent query.
 *
 * Recent asks are the person's own, on this device only: localStorage,
 * newest first, capped, de-duplicated case-insensitively. Nothing here
 * is sent anywhere; Ask still searches only when a query is submitted
 * or an explicit ask is dispatched.
 */

export const SHARED_SEARCH_KEY = 'vp-shared-search-v1'
export const SHARED_SEARCH_EVENT = 'vp-shared-search'
export const RECENT_ASKS_KEY = 'vp-recent-asks-v1'
export const RECENT_ASKS_MAX = 5

/** The three tappable example prompts the Ask sheet leads with (H3). */
export const ASK_EXAMPLE_PROMPTS = ['Saturday date night', 'Comedy under $40', 'Family Sunday'] as const

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

let memoryValue = ''

function defaultSessionStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null
  } catch {
    return null
  }
}

function defaultLocalStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

/** The current shared query, verbatim as typed (untrimmed). */
export function readSharedSearch(storage: StorageLike | null = defaultSessionStorage()): string {
  if (storage) {
    try {
      const stored = storage.getItem(SHARED_SEARCH_KEY)
      if (typeof stored === 'string') {
        memoryValue = stored
        return stored
      }
    } catch { /* storage unavailable: fall through to the in-memory copy */ }
  }
  return memoryValue
}

/**
 * Record a keystroke-level change from any door and tell the others.
 * `source` lets the originating component ignore its own echo.
 */
export function writeSharedSearch(text: string, storage: StorageLike | null = defaultSessionStorage()): void {
  memoryValue = text
  if (storage) {
    try {
      if (text) storage.setItem(SHARED_SEARCH_KEY, text)
      else storage.removeItem(SHARED_SEARCH_KEY)
    } catch { /* private mode: the in-memory copy still carries the page */ }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(SHARED_SEARCH_EVENT, { detail: { text } }))
  }
}

/** Pure: the next recent-asks list after submitting `text`. */
export function nextRecentAsks(current: readonly string[], text: string): string[] {
  const trimmed = text.trim()
  if (trimmed.length < 2) return [...current]
  const lower = trimmed.toLowerCase()
  return [trimmed, ...current.filter((item) => item.trim().toLowerCase() !== lower)].slice(0, RECENT_ASKS_MAX)
}

/** Pure: parse a stored recent-asks payload, tolerating anything. */
export function parseRecentAsks(raw: string | null): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length >= 2).slice(0, RECENT_ASKS_MAX)
  } catch {
    return []
  }
}

export function readRecentAsks(storage: StorageLike | null = defaultLocalStorage()): string[] {
  if (!storage) return []
  try {
    return parseRecentAsks(storage.getItem(RECENT_ASKS_KEY))
  } catch {
    return []
  }
}

/** Forget every recent ask on this device (account-owner change). */
export function clearRecentAsks(storage: StorageLike | null = defaultLocalStorage()): void {
  if (!storage) return
  try {
    storage.removeItem(RECENT_ASKS_KEY)
  } catch { /* storage unavailable: nothing persisted to forget */ }
}

export function recordRecentAsk(text: string, storage: StorageLike | null = defaultLocalStorage()): string[] {
  const next = nextRecentAsks(readRecentAsks(storage), text)
  if (storage) {
    try {
      storage.setItem(RECENT_ASKS_KEY, JSON.stringify(next))
    } catch { /* private mode: recents simply do not persist */ }
  }
  return next
}
