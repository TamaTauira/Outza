import { addDays, dayLabel } from '@/lib/board'
import { statedBoardTotal } from '@/lib/count-truth'
import type { BoardArgs } from '@/lib/board-feed'
import { interpretQuery } from '@/lib/ai-search-parse'
import { applyHints, type SearchHints } from '@/lib/search-hints'
import { areaGroupForPlace } from '@/lib/categories'
import { boardCityForPlace, CITY_NAMES } from '@/lib/cities'

const DATE_NIGHT = ['Food & Drink', 'Music', 'Arts & Culture', 'Nightlife']

/** Board query for a shareable /search URL. Date night is an evening under $80, not a search for the word "date". */
export function searchFeedArgs(q: string, cityName: string, today: string, hints?: SearchHints | null): BoardArgs {
  const parsed = applyHints(interpretQuery(q, today), hints, today)
  const dateNight = /\bdate night\b/i.test(q)
  const timeFrom = parsed.timeOfDay === 'evening' ? '17:00' : parsed.timeOfDay === 'afternoon' ? '12:00' : parsed.timeOfDay === 'morning' ? '05:00' : ''
  const city = parsed.city || cityName
  // A suburb that names a folded-in place (Newcastle, Wollongong) is the
  // board's area group, not a suburb string: hand boardWhere the group label
  // it narrows by, the way the filter drawer does. As a plain suburb value it
  // would exact-match a stored suburb almost nothing carries.
  let suburb = parsed.suburb
  if (suburb && !CITY_NAMES.includes(suburb) && boardCityForPlace(suburb) === city) {
    const group = areaGroupForPlace(city, suburb)
    if (group) suburb = group.label
  }
  return {
    page: 1,
    limit: 40,
    search: dateNight ? '' : parsed.keywords.join(' '),
    categories: dateNight ? DATE_NIGHT : parsed.category ? [parsed.category] : [],
    // No inferred style gate: a tag the parser guessed from the words must
    // not hard-filter /search, the way it no longer gates Ask. Explore
    // applies only the filters the person picked; stacking the guess on the
    // words and the category zeroed searches Explore answers ("jazz" in
    // Adelaide needed the word, the category AND the exact stored tag).
    subTags: [],
    suburb,
    isFree: parsed.isFree,
    maxPrice: parsed.maxPrice,
    isLGBTI: parsed.lgbtiq,
    dateFrom: parsed.dateFrom,
    dateTo: parsed.dateTo,
    timeFrom,
    sortBy: 'date',
    city,
    promoterId: '',
  }
}

/**
 * The /search count line, worded so it never claims more than the feed
 * knows. The feed's total is exact only when its scan ran to the end of
 * the matching set (totalExact); for an unbounded query the gathered
 * count is a lower bound, so the line states what is shown rather than
 * a total. Before this, the line printed the page length — "40 events"
 * whenever the first page filled, whatever the true total was. The
 * total is the stated total for the page's scope — the feed's count
 * of the whole set less the rows already ended in it (see
 * searchStatedTotal) — and the page lists exactly that stated set,
 * so the line can never contradict the rows listed beneath it.
 */
export function searchCountLine(feed: { total: number; totalExact: boolean }, shown: number, place: string, scope = ''): string {
  if (feed.totalExact) {
    const noun = feed.total === 1 ? 'event' : 'events'
    return shown < feed.total
      ? `${feed.total} ${noun} in ${place}${scope}. Showing the first ${shown}.`
      : `${feed.total} ${noun} in ${place}${scope}.`
  }
  return `Showing ${shown} ${shown === 1 ? 'event' : 'events'} in ${place}${scope}.`
}

/**
 * /search's stated total for its feed (audit v3 C2): the board's one
 * truth for the scope — the shaped set less the rows already ended in
 * it — never the feed's raw total. Before this, the page stated the
 * raw total (ended rows included) while the board stated the same
 * scope less its ended rows, so Search disagreed with List and Map
 * even where their filters matched. The page now also lists only the
 * stated set (see app/search/page.tsx), so the line and the rows
 * beneath it describe the same events.
 */
export function searchStatedTotal(feed: { total: number; endedTotal?: number | null }): number {
  return statedBoardTotal(feed)
}

/**
 * The scope words /search's count line carries when its scope is not
 * the board's default day (audit v3 C2). The query parser's default
 * window is fourteen days (lib/ai-search-parse's normalise), so a
 * plain "live music" search covers a fortnight the board's one-day
 * headline does not — the line must say so, or its total reads as a
 * third, contradictory count of the same catalogue. A single-day
 * scope on today needs no words: it is the board's own scope. Any
 * other single day is named, and any other range is named by its
 * ends.
 */
export function searchScopeWords(args: { dateFrom: string; dateTo: string }, today: string): string {
  const { dateFrom, dateTo } = args
  if (!dateFrom || !dateTo) return ''
  if (dateFrom === dateTo) {
    return dateFrom === today ? '' : ` on ${dayLabel(dateFrom, today, 'short')}`
  }
  if (dateFrom === today && dateTo === addDays(today, 13)) return ' over the next 14 days'
  return ` from ${dayLabel(dateFrom, today, 'short')} to ${dayLabel(dateTo, today, 'short')}`
}

/** Drop the evening cutoff, then widen a single day, then drop the words. */
export function relaxedSearchArgs(args: BoardArgs): { args: BoardArgs; note: string } | null {
  if (args.timeFrom) return { args: { ...args, timeFrom: '' }, note: 'Including events that start earlier today.' }
  if (args.dateFrom && args.dateTo && args.dateFrom === args.dateTo) {
    return { args: { ...args, dateTo: addDays(args.dateTo, 7) }, note: 'Nothing that day, so this looks a week further.' }
  }
  if (args.search) return { args: { ...args, search: '' }, note: 'Nothing matched those words, so this is the wider list.' }
  return null
}
