import { addDays, dayLabel } from '@/lib/board'
import { statedBoardTotal } from '@/lib/count-truth'
import { getBoardFeed, type BoardArgs, type BoardFeed } from '@/lib/board-feed'
import { interpretQuery } from '@/lib/ai-search-parse'
import { applyHints, type SearchHints } from '@/lib/search-hints'
import { areaGroupForPlace } from '@/lib/categories'
import { boardCityForPlace, CITY_NAMES } from '@/lib/cities'
import { dateKeyOf, liveStatus, minutesOf } from '@/lib/listing-window'
import { toSydneyParts } from '@/lib/event-store-parts'
import { rankSearchEvents, SEARCH_FETCH_LIMIT } from '@/lib/search-rank'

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
 *
 * The exact line no longer appends "Showing the first N" (audit v3
 * N8): the list under it is no longer capped at a first page — it
 * opens with the first slice of the ranked set and its own "Show
 * more" extends the same list, with the list's own footer stating
 * how many of the total are on screen. A total in the header plus a
 * shown-count at the list's foot says the same thing without
 * implying the rest is unreachable.
 */
export function searchCountLine(feed: { total: number; totalExact: boolean }, shown: number, place: string, scope = ''): string {
  if (feed.totalExact) {
    const noun = feed.total === 1 ? 'event' : 'events'
    return `${feed.total} ${noun} in ${place}${scope}.`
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

/**
 * True when a non-empty query carries no searchable signal at all for
 * this loader (P1-016): interpretQuery produced no keywords and no
 * category, suburb or city, and none of the other parsed signals is
 * present either — no free/price gate, no LGBTIQ+ flag, no time of
 * day, no soon pick and no explicit date scope. The signal set mirrors
 * Ask's own no-signal guard (app/api/ai-search/route.ts) over the same
 * parser output, so the two surfaces agree on what counts as a signal:
 * keywords, category, subTag, suburb, city, isFree, paidOnly, maxPrice,
 * lgbtiq, timeOfDay, soon, nearMe, a non-default date scope, an
 * uncovered place and pastIntent (Ask's remaining terms — picked
 * hints and price/tag chips — are route inputs there; here hints are
 * already folded into these same fields by applyHints, and /search
 * has no chip inputs). An explicit date scope is a signal at ANY
 * window: the parser records explicitness (explicitDates), so a bare
 * explicit range that happens to equal the default window (today
 * through today+13) is a signal, not a false empty — window inequality
 * alone no longer has to carry that distinction. Emoji-only and
 * SQL-shaped strings parse to none of this, and the empty search
 * string they used to produce is the board feed's unfiltered mode, so
 * they returned the whole catalogue as "results". A spaces-only query
 * is not this: it is no query, and the page's prompt state handles it
 * before the loader. Picked hints count as signals because applyHints
 * folds them into the same parsed fields (a vibe pick is a category,
 * a suburb pick is a suburb, a budget pick is a price/free gate, a
 * when pick is a date or time scope).
 */
export function searchQueryHasNoSignal(q: string, today: string, hints?: SearchHints | null): boolean {
  if (!q.trim()) return false
  const parsed = applyHints(interpretQuery(q, today), hints, today)
  const hasDateScope = parsed.explicitDates === true || parsed.dateFrom !== today || parsed.dateTo !== addDays(today, 13)
  return (
    parsed.keywords.length === 0 &&
    !parsed.category &&
    !parsed.subTag &&
    !parsed.suburb &&
    !parsed.city &&
    !parsed.isFree &&
    !parsed.paidOnly &&
    parsed.maxPrice == null &&
    !parsed.lgbtiq &&
    parsed.timeOfDay === 'any' &&
    !parsed.soon &&
    !parsed.nearMe &&
    !parsed.uncoveredPlace &&
    !parsed.pastIntent &&
    !hasDateScope
  )
}

export interface SearchResults {
  /** The board args actually searched, after any relaxation. */
  args: BoardArgs
  /** The relaxation note, when the first args came back empty and were widened. */
  note: string
  /** The stated set — the feed's rows less the ended ones — in ranked order. */
  events: BoardFeed['events']
  /** Where the loose group starts in `events` (lib/search-rank), or null. */
  looseStart: number | null
  /** The tag the loose group is labelled with, when there is one. */
  looseTag: string
  /** The stated total for the scope: lib/count-truth's truth, via searchStatedTotal. */
  total: number
  totalExact: boolean
  /** The city actually searched (the words can name one over the URL's). */
  searchedCity: string
}

/**
 * One load of a /search result set, shared by the page (which renders
 * the first slice) and the /api/search route (which serves the slices
 * "Show more" appends) — one implementation, so a later slice is a
 * slice of the same ranked list the page opened with, never a
 * re-ranked or differently-filtered set (audit v3 N8).
 *
 * The fetch asks the feed for the whole set at once (SEARCH_FETCH_LIMIT
 * rows; the feed's bounded search scopes gather exactly well past
 * that — see lib/search-rank) instead of a first page of 40, because
 * the ranking is a property of the whole set: a strong match on the
 * old page three must outrank a loose one on page one. The ended-row
 * filter is the page's own C2 rule, unchanged — the stated set is the
 * shaped set less the rows already ended in it, judged exactly as
 * boardEndedCount judges them — now applied to the whole set rather
 * than to a 40-row page, so the list and the stated total describe
 * the same events at every depth the visitor pages to.
 */
export async function loadSearchResults(q: string, cityName: string, today: string, hints?: SearchHints | null): Promise<SearchResults> {
  let args = searchFeedArgs(q, cityName, today, hints)
  // A query that parses to nothing must not fall through to the board
  // feed's unfiltered mode (P1-016): return the empty set so the page
  // renders its "Nothing matched those words" state. Guarding here, in
  // the shared loader, fixes /api/search the same way.
  if (searchQueryHasNoSignal(q, today, hints)) {
    return { args, note: '', events: [], looseStart: null, looseTag: '', total: 0, totalExact: true, searchedCity: args.city }
  }
  let note = ''
  let feed = await getBoardFeed({ ...args, page: 1, limit: SEARCH_FETCH_LIMIT })
  if (feed.events.length === 0) {
    const relaxed = relaxedSearchArgs(args)
    // A nonsense query stays empty. Widening by dropping the words hid the miss.
    if (relaxed && !/wider list/i.test(relaxed.note)) {
      args = relaxed.args
      note = relaxed.note
      feed = await getBoardFeed({ ...args, page: 1, limit: SEARCH_FETCH_LIMIT })
    }
  }
  const nowParts = toSydneyParts(new Date())
  const nowMinutes = minutesOf(nowParts.time) ?? 0
  const singleDay = !!args.dateFrom && args.dateFrom === args.dateTo
  const live = feed.events.filter((event) => {
    const day = singleDay ? args.dateFrom : dateKeyOf(event.date)
    if (!day) return true
    return liveStatus(event, day, nowParts.date, nowMinutes).tone !== 'done'
  })
  const { ranked, looseStart, looseTag } = rankSearchEvents(live, {
    search: args.search,
    category: args.categories.length === 1 ? args.categories[0] : '',
  })
  return {
    args,
    note,
    events: ranked,
    looseStart,
    looseTag,
    total: searchStatedTotal(feed),
    totalExact: feed.totalExact,
    searchedCity: args.city,
  }
}
