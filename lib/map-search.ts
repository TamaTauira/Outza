import { addDays, dayLabel } from '@/lib/board'

/**
 * Search on the board map. The plumbing always worked — typing in the map
 * toolbar fetches matching events and they become the pin set — but the map
 * itself never moved to them, and everything the visitor can see (the count
 * pill, the "In view" rail, the empty card) is gated to the current frame.
 * A search whose matches sat outside the frame looked exactly like a broken
 * search, and the empty card compounded it by claiming there were no
 * matches and advising another city. These helpers hold the pure decisions
 * behind the fix: when a landed search is owed one framing, and what the
 * empty state may honestly say. The component only wires them to Leaflet.
 */

export interface SearchPinPoint {
  lat: number
  lng: number
}

/** The usable coordinates among a pin set, in order. Pins without coordinates are never on the map. */
export function searchPinPoints(
  pins: readonly { latitude?: number | null; longitude?: number | null }[],
): SearchPinPoint[] {
  const points: SearchPinPoint[] = []
  for (const pin of pins) {
    if (pin.latitude == null || pin.longitude == null) continue
    if (!Number.isFinite(pin.latitude) || !Number.isFinite(pin.longitude)) continue
    points.push({ lat: pin.latitude, lng: pin.longitude })
  }
  return points
}

/**
 * A framing the map owes a search: recorded when an applied (debounced)
 * query changes, discharged once the fetch for it lands. `gen` is the
 * locate generation at arm time — a Near me locate, a city change or an
 * area jump moves the generation on, and those jumps keep their own
 * framing, so a stale arm must never fire over them. `before` is the
 * fetched set as it stood when the query was applied; the fit is due only
 * once a different set has landed, so the map never frames the previous
 * query's results in the render between the change and the fetch.
 */
export interface SearchFitArm {
  query: string
  gen: number
  before: unknown
}

export function searchFitDue(
  arm: SearchFitArm | null,
  now: { query: string; gen: number; loading: boolean; locked: boolean; events: unknown },
): boolean {
  if (!arm || now.locked || now.loading) return false
  if (!now.query || arm.query !== now.query || arm.gen !== now.gen) return false
  return arm.before !== now.events
}

/**
 * The day scope a map search is silently bounded to, in the words the
 * toolbar itself uses: "today" or "tomorrow" for the single-day spans the
 * plan chips name, the short date for any other single day, and the two
 * dates for a range (the weekend and next-week chips). '' when the search
 * carries no day bound at all.
 */
export function searchScopeLabel(span: { from?: string | null; to?: string | null }, today: string): string {
  const from = span.from || span.to || ''
  const to = span.to || span.from || ''
  if (!from || !to) return ''
  if (from === to) {
    if (from === today) return 'today'
    if (from === addDays(today, 1)) return 'tomorrow'
    return `on ${dayLabel(from, today, 'short')}`
  }
  return `between ${dayLabel(from, today, 'short')} and ${dayLabel(to, today, 'short')}`
}

/**
 * Which empty state a search with nothing in view is in — the three ways
 * "no pins here" can be true, which the old card flattened into one false
 * claim:
 * - 'out-of-frame': matches are pinned on the map, just not in this frame
 *   (reachable once the visitor pans away from a framed search).
 * - 'outside-radius': the fetch found matches but Near me's radius cut
 *   removed every one — the only cut between the fetched set and the
 *   shown set, so fetched pins with none shown means exactly this.
 * - 'no-matches': nothing in the fetched set has a pin in scope at all.
 * Counts are of pinnable events (usable coordinates): a match without
 * coordinates is not on the map whatever the frame.
 */
export type SearchEmptyKind = 'no-matches' | 'outside-radius' | 'out-of-frame'

export function searchEmptyKind(input: { fetchedPins: number; shownPins: number; inView: number }): SearchEmptyKind | null {
  if (input.inView > 0) return null
  if (input.shownPins > 0) return 'out-of-frame'
  if (input.fetchedPins > 0) return 'outside-radius'
  return 'no-matches'
}

/**
 * The empty card's line for a search, per kind. The no-matches line names
 * the actual scope the search ran in — the city and the day span — and
 * points at the day as the thing to change; it never claims the wider
 * world has no matches or sends the visitor to another city.
 */
export function searchEmptyMessage(
  kind: SearchEmptyKind,
  input: { query: string; cityName: string; scope: string; shownPins: number; countNoun: string; radiusKm: number },
): string {
  const where = input.cityName ? ` in ${input.cityName}` : ''
  const when = input.scope ? ` ${input.scope}` : ''
  switch (kind) {
    case 'outside-radius':
      return `Nothing matching “${input.query}” within ${input.radiusKm} km of you${when}. Try a wider radius, or clear the search.`
    case 'out-of-frame':
      return `${input.shownPins} ${input.countNoun} matching “${input.query}” — just out of frame.`
    case 'no-matches':
      return `Nothing matches “${input.query}”${where}${when}. Try a different day, or clear the search.`
  }
}
