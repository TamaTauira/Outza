import { CITY_NAMES } from '@/lib/cities'
import { knownSubTags } from '@/lib/categories'

/**
 * Pure decisions for the board's URL ingestion. The state application
 * lives in components/home-client.tsx; the navigation events live in
 * lib/scroll-memory.ts.
 *
 * The board reads its link parameters (?q=, ?city=, ?category=, ?date=, …)
 * when it loads. It also has to read them when an in-app link carrying
 * them arrives while the board is already mounted: HomeClient lives in
 * the layout the board views share, so a client-side navigation does not
 * remount it and a load-time-only read silently drops the link's search
 * or city (the gap PR #407 worked around for one link with a full-load
 * anchor). Both paths run through the one parse below so a link means
 * the same thing however it is arrived at.
 */

/** The filter fields a board URL can set — a Partial<FilterState> by shape. */
export interface BoardFilterPatch {
  category?: string
  categories?: string[]
  subTags?: string[]
  suburb?: string
  isFree?: boolean
  isLGBTI?: boolean
  dateFrom?: string
  dateTo?: string
}

export interface BoardUrlParams {
  /**
   * Legacy ?view= links. 'saved' still forwards to its own address;
   * 'map' is the map hand-off — Discover engages its in-page map mode
   * (the /map redirect lands on /?view=map) and cleans the parameter.
   */
  view: 'map' | 'saved' | null
  patch: BoardFilterPatch
  hasPatch: boolean
  /** The day the board should open on (the dateFrom/date value), if named. */
  day: string | null
  /** The search text, '' when the URL names none. */
  q: string
  /**
   * The city the URL names: a catalogue name, or '' for All of Australia.
   * null when the URL names no city, or names one the board does not
   * honour — an unknown city in a link must not move the board.
   */
  city: string | null
}

export function parseBoardUrlParams(search: string): BoardUrlParams {
  const p = new URLSearchParams(search)
  const v = p.get('view')
  const patch: BoardFilterPatch = {}
  const category = p.get('category') || ''
  const subTag = p.get('subTag') || p.get('subtag') || ''
  // Both style parameters contribute: the multi-select list, plus the
  // legacy single-style spelling older links still carry.
  const subTags = knownSubTags([...(p.get('subTags') ?? '').split(','), ...(subTag ? [subTag] : [])])
  const suburb = p.get('suburb') || ''
  const dateFrom = p.get('dateFrom') || p.get('date') || ''
  const dateTo = p.get('dateTo') || ''
  if (category) { patch.category = category; patch.categories = [category] }
  if (subTags.length) patch.subTags = subTags
  if (suburb) patch.suburb = suburb
  if (p.get('free') === '1' || p.get('isFree') === 'true') patch.isFree = true
  if (p.get('lgbtiq') === '1' || p.get('isLGBTI') === 'true') patch.isLGBTI = true
  if (dateFrom) patch.dateFrom = dateFrom
  if (dateTo) patch.dateTo = dateTo
  const rawCity = p.get('city')
  return {
    view: v === 'map' || v === 'saved' ? v : null,
    patch,
    hasPatch: Object.keys(patch).length > 0,
    day: dateFrom || null,
    q: p.get('q') || p.get('search') || '',
    city: rawCity === null || (rawCity !== '' && !CITY_NAMES.includes(rawCity)) ? null : rawCity,
  }
}

/**
 * Whether an in-app navigation should re-run the ingestion. Only a
 * fresh navigation to a board address counts:
 * - a history traversal (Back/Forward, or an in-app return) lands on
 *   remembered board state that PR #385 restores, and the URL it
 *   arrives with must not overwrite that state;
 * - a navigation away from the board (the hero search handing off to
 *   /search, an event opening) must not be ingested into the board at
 *   all — its parameters belong to the destination, and ingesting them
 *   here would write them over the board's remembered state and the
 *   persisted city stores;
 * - a navigation to the search string already ingested changes
 *   nothing — view switches within the board layout fire these events
 *   with the same (or an empty) search and must keep the board exactly
 *   as it is.
 */
export function shouldIngestOnNav(input: {
  history: boolean
  /** pathname + search of the page landed on. */
  key: string
  search: string
  lastIngested: string | null
}): boolean {
  if (input.history) return false
  if (input.lastIngested === null) return false
  const path = input.key.split('?')[0]
  if (path !== '/' && path !== '/map' && path !== '/saved') return false
  return input.search !== input.lastIngested
}
