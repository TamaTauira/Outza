import type { FilterState } from '@/components/filter-panel'

/**
 * The signed-out board's device memory (audit v3 H14): the last city
 * lives in lib/city-pref's device key, as it always has; this module
 * remembers the last FILTER state beside it, so a return visit opens
 * on the board the person left — and can say so, visibly, in the
 * restore row ("Still Sydney · This weekend ×").
 *
 * Device memory only, and only ever a guest's: the record is written
 * solely while signed out, and the board clears it the moment an
 * account signs in or out (the B08 shared-store reset pattern), so
 * one person's filters can never greet another person — or another
 * account — on a shared device.
 */

export const GUEST_BOARD_KEY = 'vp-guest-board:v1'
const ROW_SEEN_KEY = 'vp-restore-row-seen'

export const EMPTY_BOARD_FILTERS: FilterState = {
  category: '', categories: [], subTags: [], suburb: '', isFree: false, isLGBTI: false, dateFrom: '', dateTo: '', datePreset: '',
}

export interface GuestBoardMemory {
  filters: FilterState
}

const stringArray = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
const stringField = (v: unknown): string => (typeof v === 'string' ? v : '')

/** A stored record, validated field by field; anything malformed is no memory at all. */
export function parseGuestBoard(raw: string | null): GuestBoardMemory | null {
  if (!raw) return null
  try {
    const data = JSON.parse(raw) as { filters?: Record<string, unknown> } | null
    if (!data || typeof data !== 'object' || !data.filters || typeof data.filters !== 'object') return null
    const f = data.filters
    return {
      filters: {
        category: stringField(f.category),
        categories: stringArray(f.categories),
        subTags: stringArray(f.subTags),
        suburb: stringField(f.suburb),
        isFree: f.isFree === true,
        isLGBTI: f.isLGBTI === true,
        dateFrom: stringField(f.dateFrom),
        dateTo: stringField(f.dateTo),
        datePreset: stringField(f.datePreset),
      },
    }
  } catch {
    return null
  }
}

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i])

export function filtersEqual(a: FilterState, b: FilterState): boolean {
  return (
    a.category === b.category &&
    sameList(a.categories ?? [], b.categories ?? []) &&
    sameList(a.subTags ?? [], b.subTags ?? []) &&
    a.suburb === b.suburb &&
    a.isFree === b.isFree &&
    a.isLGBTI === b.isLGBTI &&
    a.dateFrom === b.dateFrom &&
    a.dateTo === b.dateTo &&
    a.datePreset === b.datePreset
  )
}

/** True when the state is the board's resting state — nothing was picked, so nothing counts as restored. */
export function isDefaultFilters(f: FilterState): boolean {
  return filtersEqual(f, EMPTY_BOARD_FILTERS)
}

/**
 * The restore row's account of what came back, in the board's own
 * words: the weekend preset by its panel name, a date range as
 * "Custom dates" (the row is a reminder, not a second filter panel),
 * then types, area and the two toggles. Capped at three segments so
 * the row stays one line.
 */
export function restoredSummary(f: FilterState): string[] {
  const out: string[] = []
  if (f.datePreset === 'weekend') out.push('This weekend')
  else if (f.dateFrom || f.dateTo) out.push('Custom dates')
  const cats = (f.categories?.length ? f.categories : f.category ? [f.category] : []).filter(Boolean)
  if (cats.length) out.push(cats.length > 2 ? `${cats.slice(0, 2).join(', ')} +${cats.length - 2} more` : cats.join(', '))
  if (f.suburb) out.push(f.suburb)
  if (f.isFree) out.push('Free')
  if (f.isLGBTI) out.push('LGBTIQ+')
  return out.slice(0, 3)
}

export function readGuestBoard(): GuestBoardMemory | null {
  if (typeof window === 'undefined') return null
  try {
    return parseGuestBoard(localStorage.getItem(GUEST_BOARD_KEY))
  } catch {
    return null
  }
}

export function writeGuestBoard(memory: GuestBoardMemory) {
  try {
    localStorage.setItem(GUEST_BOARD_KEY, JSON.stringify(memory))
  } catch {}
}

export function clearGuestBoard() {
  try {
    localStorage.removeItem(GUEST_BOARD_KEY)
  } catch {}
}

/** The restore row shows at most once per browser session: arriving is the moment it is for, and its × dismisses it for the rest of the visit. */
export function restoreRowSeen(): boolean {
  try {
    return sessionStorage.getItem(ROW_SEEN_KEY) === '1'
  } catch {
    return false
  }
}

export function markRestoreRowSeen() {
  try {
    sessionStorage.setItem(ROW_SEEN_KEY, '1')
  } catch {}
}
