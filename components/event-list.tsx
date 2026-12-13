'use client'

import { useState, useEffect, useCallback, useMemo, useRef, type ReactNode } from 'react'
import { useSession } from 'next-auth/react'
import { FilterState } from '@/components/filter-panel'
import { areaGroupFor, CATEGORIES, knownCategories, selectedSubTags } from '@/lib/categories'
import { boardDisplayName, cityDef } from '@/lib/cities'
import { BoardRow, BoardHeadings, GroupBar, getStatus, type BoardEvent, type Status } from '@/components/board-row'
import { ListingBoardCard } from '@/components/listing-board-card'
import { DAY_PARTS, categoryIcon, dayLabel, listSpan, orderedDayParts, toMinutes, type TimeWindow } from '@/lib/board'
import { listPriceLabel } from '@/lib/price'
import { formatBoardRange, rankBoard, resolveSchedule } from '@/lib/listing-window'
import { serviceRank } from '@/lib/service-listing'
import { isPaidListing } from '@/lib/quality'
import { useSaved } from '@/lib/saved'
import { ChevronRight, Loader2, Sparkles } from 'lucide-react'
import { SaveButton } from '@/components/save-button'
import { ItineraryButton } from '@/components/itinerary-button'
import { cn } from '@/lib/utils'
import { holdScrollRestore, isHistoryNav, readListDepth, useBackState, writeListDepth } from '@/lib/scroll-memory'
import { boardPagesToLoad, boardTopUpAppendFailed, boardTopUpTarget } from '@/lib/scroll-restore'
import { ReachBeacon } from '@/components/reach-beacon'
import { displaySuburb, tidyVenueName } from '@/lib/cities'
import { displayTitle, parentCategory } from '@/lib/display-public'
import { listPlaceLine } from '@/components/list-clock'
import { eventPath, weekendRange } from '@/lib/seo'
import { armReconnect, createReconnectRetry, readJson } from '@/lib/client-fetch'
import { cityDataIsStale } from '@/lib/city-pref'
import { boardCountGate, boardDataIsStale, boardLoadIsWindowed, boardQueryKey, boardWindowSuffix } from '@/lib/board-query'
import { boardWindowRows, statedBoardTotal } from '@/lib/count-truth'
import { boardGenuinelyEmpty, quietBoardCopy, selectWeekendPeekRows, WEEKEND_PEEK_FETCH_LIMIT } from '@/lib/board-empty'
/**
 * The board's first screenful, in rows, for the rail de-duplication
 * (audit v3 N7): the same bound the home page's collapsed preview
 * renders by (home-client's previewLimit), so the resting board and
 * the opened board open on the same screenful.
 */
const BOARD_FIRST_SCREENFUL = 8
const NO_FIRST_SCREEN_DROP: ReadonlySet<string> = new Set()

export type BoardSeed = {
  city: string
  from: string
  to: string
  events: BoardEvent[]
  total: number
  totalPages: number
  /** Ended rows inside total, from the same server set (see board-feed). */
  endedTotal?: number
}

interface EventListProps {
  filters: FilterState
  searchQuery: string
  day: string | null
  today: string | null
  nowMinutes: number
  timeWindow: TimeWindow
  onWindowChange?: (w: TimeWindow) => void
  windowPinned?: boolean
  city?: string
  initialBoard?: BoardSeed | null
  activeId?: string | null
  layout?: 'list' | 'board'
  /**
   * Ids already shown above the board on the home page (the rails,
   * the personal rail, the Spotlight, the hero's Tonight mini-list).
   * The board's first screenful does not repeat them (audit v3 N7):
   * the collapsed preview leaves them out of its rows entirely, and
   * the open board leaves them out of its first screenful only —
   * beyond it they take their natural place in the full list.
   */
  excludeIds?: string[]
  /** The "Show ended" toggle, controlled by the board's parent when
   * it needs the same state (the Map states its totals on the same
   * ended basis — audit v3 B02b). Omit both props and the toggle is
   * held by EventListUncontrolled's back-state instead (see the
   * dispatcher below). */
  showEnded?: boolean
  onShowEndedChange?: (showEnded: boolean) => void
  /** When set, only this many rows render. Omit it for the full list. */
  previewLimit?: number
  onListedCount?: (count: number) => void
  /**
   * The ids the board's first-screenful rail exclusion dropped
   * from its rendered groups (P1-002), reported so the parent can hand
   * them to the Map: the Map's windowed scope states the List's
   * rendered set, so it must leave the same rows out of its count.
   * The drop is drawn identically in the collapsed preview and the
   * open board (P1-002 fix round 4), so the count reported in the
   * preview already states the set expansion will deliver.
   */
  onFirstScreenDrop?: (ids: string[]) => void
}

type EventListInnerProps = Omit<EventListProps, 'showEnded' | 'onShowEndedChange'> & {
  showEnded: boolean
  onShowEndedChange: (showEnded: boolean) => void
}

/**
 * The board's "Show ended" toggle has exactly one storage owner per
 * mount (audit v3 B02b, fix round). When the board's parent controls
 * it (home-client, so the Map can state the same basis), the parent
 * holds the back-state hook and the inner component runs no storage
 * hook on the key at all. When nobody controls it,
 * EventListUncontrolled holds the hook — the only place in this
 * file that does — and passes the value down as props.
 *
 * The first B02b shape kept an unconditional dummy back-state hook
 * inside the controlled component: the hook is an active
 * sessionStorage writer, and EventList unmounts whenever the Map
 * shows, so a Map → List remount (not a history navigation) mounted
 * the dummy at its default and overwrote the parent's persisted
 * value; the parent, its value unchanged, never rewrote it, and a
 * later event → Back restored the toggle off after the UI had shown
 * it on. Single ownership removes the second writer entirely.
 */
export function EventList(props: EventListProps) {
  if (props.showEnded !== undefined) {
    return <EventListInner {...props} showEnded={props.showEnded} onShowEndedChange={props.onShowEndedChange ?? (() => {})} />
  }
  return <EventListUncontrolled {...props} />
}

function EventListUncontrolled(props: EventListProps) {
  const [showEnded, setShowEnded] = useBackState('board:showEnded', false)
  return <EventListInner {...props} showEnded={showEnded} onShowEndedChange={setShowEnded} />
}

function filtersAreOpen(filters: FilterState) {
  return Boolean(
    filters.category || filters.categories?.length || selectedSubTags(filters).length || filters.suburb ||
    filters.isFree || filters.isLGBTI || filters.dateFrom || filters.dateTo,
  )
}

function EventListInner({ filters, searchQuery, day, today, nowMinutes, timeWindow, onWindowChange, windowPinned, city, initialBoard = null, activeId = null, layout = 'list', excludeIds = [], previewLimit, onListedCount, onFirstScreenDrop, showEnded, onShowEndedChange }: EventListInnerProps) {
  const { status: authStatus } = useSession()
  const span = listSpan(day, filters.dateFrom, filters.dateTo)
  const selectedTags = selectedSubTags(filters)
  // The C8 quality floor applies only in the board's default state. A
  // search or an explicit category/subtag/suburb choice is the visitor
  // asking for exactly those listings, so service desks and meetings
  // keep their natural order there.
  const floorActive = !searchQuery && !filters.category && !filters.categories?.length && !selectedTags.length && !filters.suburb
  const subTagsKey = selectedTags.join(',')
  const seedMatches = !!initialBoard
    && !searchQuery
    && !filtersAreOpen(filters)
    && (city ?? '') === initialBoard.city
    && !!span
    && span.from === initialBoard.from
    && span.to === initialBoard.to
  // The identity of the query the board is currently asking for, in the
  // same terms fetchSpan fetches by. Held rows and totals are only ever
  // presented under the query that loaded them (see staleQuery below).
  const queryKey = span
    ? boardQueryKey({
      from: span.from,
      to: span.to,
      city,
      search: searchQuery,
      categories: knownCategories(filters.categories?.length ? filters.categories : filters.category ? [filters.category] : []),
      subTags: selectedTags,
      suburb: filters.suburb,
      isFree: filters.isFree,
      isLGBTI: filters.isLGBTI,
    })
    : null
  const [events, setEvents] = useState<BoardEvent[]>(initialBoard && seedMatches ? initialBoard.events : [])
  const [total, setTotal] = useState(initialBoard && seedMatches ? initialBoard.total : 0)
  const [endedTotal, setEndedTotal] = useState(initialBoard && seedMatches ? initialBoard.endedTotal ?? 0 : 0)
  const [page, setPage] = useState(1)
  const [totalPages, setTotalPages] = useState(initialBoard && seedMatches ? initialBoard.totalPages : 1)
  const [loading, setLoading] = useState(!(initialBoard && seedMatches))
  const [offline, setOffline] = useState(false)
  // The city the held rows and total were loaded for. The summary count is
  // computed from the held rows, so the count (and the rows) may only be
  // presented under the selected city's name when the two match — see
  // staleCity below.
  const [dataCity, setDataCity] = useState<string | null>(initialBoard && seedMatches ? initialBoard.city : null)
  // The query key the held rows and total were loaded under, recorded by
  // every successful fetch (and by the seed application below).
  const [dataKey, setDataKey] = useState<string | null>(initialBoard && seedMatches ? queryKey : null)
  // The query whose first load stopped at the page ceiling (see
  // boardPagesToLoad): its held set can never complete, so its windowed
  // headline falls back to the server's full-set numbers rather than
  // publishing a partial count (see boardCountGate).
  const [cappedKey, setCappedKey] = useState<string | null>(null)
  // The weekend rows the quiet-city empty state previews (see
  // boardGenuinelyEmpty), keyed by the city and weekend span they were
  // fetched for so a stale peek is never presented under a new board.
  // The response's own total rides along: the preview bar counts the
  // whole weekend, not just the handful of rows the preview shows.
  const [weekendPeek, setWeekendPeek] = useState<{ key: string; events: BoardEvent[]; total?: number } | null>(null)
  // The rows on screen must belong to the city the heading names. The heading
  // and picker follow HomeClient's resolved city the moment it lands, but this
  // list used to keep whatever it already held — the Sydney server seed, or a
  // previous city's fetch — until a fetch for the new city completed, and if
  // that fetch was skipped or failed the wrong city stayed up indefinitely
  // (E2E-13). So when the city changes, drop the previous city's rows and go
  // back to the loading state; the fetch below fills in the new city.
  const [prevCity, setPrevCity] = useState(city)
  if (prevCity !== city) {
    setPrevCity(city)
    setEvents([])
    setTotal(0)
    setEndedTotal(0)
    setTotalPages(1)
    setPage(1)
    setLoading(true)
    setDataCity(null)
    setDataKey(null)
    setCappedKey(null)
  }
  // Held data loaded for another city is stale the moment the selection
  // moves on, whatever path put it there (a fetch or seed application that
  // completed after the switch, say). While stale, the list presents its
  // loading state — the summary shows no number and no rows render — until
  // this city's fetch lands.
  const staleCity = cityDataIsStale(dataCity, city, events.length + total)
  // The same treatment for the query itself. When the span or a filter
  // moves, the held rows and total still belong to the previous query
  // until the new query's fetch lands — but the summary kept publishing
  // that previous total in the meantime, with the date-range suffix
  // withheld until loading finished, so a bare count for the old query
  // showed first and the count and suffix only updated together at the
  // end (Today -> This weekend: the old total, then the span's). While
  // the held data is stale for the current query, the list presents its
  // loading state, exactly as it does for a stale city. A load-more for
  // the same query keeps its key, so the count stays stable across it.
  const staleQuery = queryKey !== null && boardDataIsStale(dataKey, queryKey, events.length + total)
  const listed = events
  const railSkip = useMemo(() => new Set(excludeIds), [excludeIds])
  const [loadingMore, setLoadingMore] = useState(false)
  // Ended rows are hidden by default; "Show ended" is the opt-in.
  // The state arrives as a required prop from the toggle's single
  // owner (the controlling parent, or EventListUncontrolled above)
  // — this component holds no back-state for it (audit v3 B02b).
  const hideEnded = !showEnded
  const setShowEnded = onShowEndedChange
  const [closed, setClosed] = useBackState<Record<string, boolean>>('board:closed', {})
  const [allDayOpen, setAllDayOpen] = useBackState('board:allDayOpen', false)
  const { isSaved, toggle } = useSaved()
  const fetchSeq = useRef(0)
  // Guards and mirrors for the window-switch top-up below. Its loop is
  // async and outlives the render that started it, so it reads the
  // current query, window and page total from refs the top-up effect
  // refreshes on every run, rather than from its own closure. The
  // settled mark records the query a top-up already completed, so it
  // cannot re-fire for that query; the failed mark records the query
  // a top-up append genuinely failed for (boardTopUpAppendFailed), so
  // the effect cannot re-fire that attempt either. A fresh first load
  // (the load effect or reloadInitial) clears both marks, because a
  // new load can leave the held set short again under a different
  // window.
  const topUpQueryRef = useRef<string | null>(null)
  const topUpWindowedRef = useRef(false)
  const topUpTotalPagesRef = useRef(1)
  const topUpRunningRef = useRef(false)
  const topUpSettledRef = useRef<string | null>(null)
  const topUpFailedRef = useRef<string | null>(null)

  const fetchSpan = useCallback(async (from: string, to: string, pageNum: number, append: boolean) => {
    const seq = ++fetchSeq.current
    try {
      if (append) setLoadingMore(true)
      else setLoading(true)
      const params = new URLSearchParams({ page: String(pageNum), limit: '300', dateFrom: from, dateTo: to })
      if (searchQuery) params.set('search', searchQuery)
      if (city) params.set('city', city)
      const cats = knownCategories(filters.categories?.length ? filters.categories : filters.category ? [filters.category] : [])
      const requestKey = boardQueryKey({ from, to, city, search: searchQuery, categories: cats, subTags: selectedTags, suburb: filters.suburb, isFree: filters.isFree, isLGBTI: filters.isLGBTI })
      if (cats.length === 1) params.set('category', cats[0])
      else if (cats.length > 1) params.set('categories', cats.join(','))
      if (selectedTags.length) params.set('subTags', selectedTags.join(','))
      if (filters.suburb) params.set('suburb', filters.suburb)
      if (filters.isFree) params.set('isFree', 'true')
      if (filters.isLGBTI) params.set('isLGBTI', 'true')
      const result = await readJson<{ events?: BoardEvent[]; total?: number; totalPages?: number; endedTotal?: number }>(`/api/events?${params.toString()}`)
      if (seq !== fetchSeq.current || (!result.ok && result.reason === 'abort')) return null
      if (!result.ok) {
        if (result.reason === 'network') setOffline(true)
        else console.error('Failed to fetch events:', result.status)
        return null
      }
      const data = result.data
      const list: BoardEvent[] = (data?.events ?? []).filter((ev: BoardEvent) => !filters.isFree || !isPaidListing(ev))
      setEvents((prev) => (append ? [...prev, ...list] : list))
      const totalPages = data?.totalPages ?? 1
      setTotal(data?.total ?? 0)
      setEndedTotal(data?.endedTotal ?? 0)
      setDataCity(city ?? '')
      setDataKey(requestKey)
      setTotalPages(totalPages)
      setOffline(false)
      return { totalPages }
    } catch (err) {
      console.error('Failed to fetch events:', err)
      return null
    } finally {
      if (seq === fetchSeq.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [searchQuery, city, filters.category, filters.categories, subTagsKey, filters.suburb, filters.isFree, filters.isLGBTI])

  const isToday = !!day && day === today
  const requestedWindow: TimeWindow = isToday ? timeWindow : timeWindow === 'evening' ? 'evening' : 'all'
  // The one window decision the first load, the count gate and the
  // window-switch top-up all take (see boardLoadIsWindowed), computed
  // once per render so the three can never read it differently.
  const loadWindowed = boardLoadIsWindowed({ requestedWindow, windowPinned })

  // The quiet-city empty state (lib/board-empty) may only speak when
  // this query has genuinely come back empty for the selected city —
  // a failed or still-running load keeps the board's existing
  // presentation. While it speaks, it previews the coming weekend
  // through the board's own feed: the same /api/events path fetchSpan
  // uses, scoped to the same city (whose where-clause already widens
  // to the board's region), over the This-weekend preset's own span
  // (weekendRange). No other filters ride along — the preview is the
  // board's weekend, not the failed view's. The held rows are the
  // weekend's upcoming ones (see selectWeekendPeekRows): the board
  // hides ended rows, so the preview does too. A failed peek leaves
  // the state unsettled and the empty state in its headline-and-copy
  // form.
  const boardZero = boardGenuinelyEmpty({
    city,
    spanning: !!span?.spanning,
    isToday,
    loading,
    offline,
    dataKey,
    queryKey,
    total,
    heldRows: events.length,
  })
  useEffect(() => {
    if (!boardZero || !city) return
    const range = weekendRange(cityDef(city))
    const key = `${city}|${range.from}|${range.to}`
    if (weekendPeek?.key === key) return
    let cancelled = false
    ;(async () => {
      const params = new URLSearchParams({ page: '1', limit: String(WEEKEND_PEEK_FETCH_LIMIT), dateFrom: range.from, dateTo: range.to, city })
      const result = await readJson<{ events?: BoardEvent[]; total?: number }>(`/api/events?${params.toString()}`)
      if (cancelled || !result.ok) return
      // The preview shows upcoming rows only: the feed's hand runs
      // wider than the preview (see WEEKEND_PEEK_FETCH_LIMIT) and the
      // selection drops the rows the board itself would call ended —
      // the same live-status test its own rows are hidden by.
      const events = selectWeekendPeekRows(result.data?.events ?? [], (ev) => getStatus(ev, String(ev.date).slice(0, 10), today, nowMinutes).tone === 'done')
      setWeekendPeek({ key, events, total: result.data?.total })
    })()
    return () => { cancelled = true }
  }, [boardZero, city, weekendPeek, today, nowMinutes])

  useEffect(() => {
    if (!span || authStatus === 'loading') return
    topUpSettledRef.current = null
    topUpFailedRef.current = null
    let cancelled = false
    const release = holdScrollRestore('board-list')
    // Read before the depth writer below replaces a saved page count with 1.
    const depthWanted = isHistoryNav() ? readListDepth() : 1
    // The remaining pages of this span's first load, fetched in order. A
    // windowed board loads every page (to the ceiling) so its stated
    // count covers the whole set; the load records whether the ceiling
    // bound it, which the count gate below reads. A failed append stops
    // the load without recording a completion — the gate stays on.
    const loadRest = async (totalPages: number) => {
      const pages = boardPagesToLoad({ saved: depthWanted, totalPages, spanning: span.spanning, windowed: loadWindowed })
      for (let n = 2; n <= pages && !cancelled; n++) {
        const more = await fetchSpan(span.from, span.to, n, true)
        if (!more || cancelled) return
        setPage(n)
      }
      if (!cancelled) setCappedKey(pages < totalPages ? queryKey : null)
    }
    ;(async () => {
      try {
        // Anonymous visitors use the server-rendered day. Signed-in visitors refetch for their own flags.
        if (initialBoard && seedMatches && authStatus !== 'authenticated') {
          setEvents(initialBoard.events)
          setTotal(initialBoard.total)
          setEndedTotal(initialBoard.endedTotal ?? 0)
          setDataCity(initialBoard.city)
          setDataKey(queryKey)
          setTotalPages(initialBoard.totalPages)
          setPage(1)
          setLoading(false)
          await loadRest(initialBoard.totalPages)
          return
        }
        setPage(1)
        const first = await fetchSpan(span.from, span.to, 1, false)
        if (!first || cancelled) return
        await loadRest(first.totalPages)
      } finally {
        release()
      }
    })()
    return () => {
      cancelled = true
      fetchSeq.current += 1
      release()
    }
  }, [span?.from, span?.to, fetchSpan, seedMatches, authStatus, initialBoard, city, queryKey])

  // A retry after a dropped connection re-runs the whole first load —
  // page 1 and every planned page after it — so a windowed board whose
  // appends were stranded mid-load completes its set instead of sitting
  // on the partial rows the page-1 refetch alone brought back.
  const reloadInitial = useCallback(async () => {
    if (!span) return
    topUpSettledRef.current = null
    topUpFailedRef.current = null
    setPage(1)
    const first = await fetchSpan(span.from, span.to, 1, false)
    if (!first) return
    const pages = boardPagesToLoad({ saved: 1, totalPages: first.totalPages, spanning: span.spanning, windowed: loadWindowed })
    for (let n = 2; n <= pages; n++) {
      const more = await fetchSpan(span.from, span.to, n, true)
      if (!more) return
      setPage(n)
    }
    setCappedKey(pages < first.totalPages ? queryKey : null)
  }, [span, fetchSpan, requestedWindow, windowPinned, queryKey])

  useEffect(() => {
    if (!offline || !span) return
    const retry = createReconnectRetry()
    armReconnect(retry, () => { void reloadInitial() })
    return () => retry.stop()
  }, [offline, span, reloadInitial])

  // A window switch can make this board windowed after its first load
  // already ran unwindowed. The plan chips pin 'all' for Today and
  // 'evening' for Tonight over the same day with the same cleared
  // filters, so the span and the board query are identical and the
  // first-load effect above — whose deps are the query, not the
  // window — never re-runs; the filter panel's When choices have the
  // same shape. The held set is then the depth the unwindowed load
  // stopped at, while the count gate reads the board as windowed over
  // that partial set and holds the headline. Top the load up instead:
  // append the remaining planned pages (boardTopUpTarget — the first
  // load's own decision, ceiling included) without refetching page 1
  // or disturbing the rows already held, and record the ceiling the
  // same way the first load does. The guards keep it out of the first
  // load's way: it waits until the held rows are this query's own
  // (dataKey recorded) and no fetch is in flight (a retry's page-1
  // refetch must land first, or the appends would land on the set it
  // is about to replace), and it never runs for a spanning span (the
  // target reads the held depth back). The loop follows the first
  // load's discipline — fetchSpan's sequence guard drops its fetches
  // when a newer query supersedes them, the mirrors abandon it when
  // the query moves on or the board stops being windowed, and a
  // failed append stops it without recording a completion, leaving
  // recovery to the same retry paths as a failed first load. A
  // genuinely failed append also records the query in the failed
  // mark: the effect's deps include the loading flags the failed
  // fetch toggles on its way out, so without the mark it would fire
  // the same attempt again at round-trip rate against a persistently
  // failing endpoint. With it, the headline simply stays gated until
  // a retry path (which clears the mark) reloads the board. A
  // superseded or abandoned append records nothing — its board
  // belongs to a newer fetch, or to no fetch at all.
  const topUpTarget = span
    ? boardTopUpTarget({ heldPages: page, totalPages, spanning: span.spanning, windowed: loadWindowed })
    : page
  useEffect(() => {
    topUpQueryRef.current = queryKey
    topUpWindowedRef.current = loadWindowed
    topUpTotalPagesRef.current = totalPages
    if (!span || span.spanning || authStatus === 'loading' || loading || loadingMore || offline) return
    if (dataKey !== queryKey) return
    if (topUpTarget <= page) return
    if (topUpRunningRef.current || topUpSettledRef.current === queryKey || topUpFailedRef.current === queryKey) return
    topUpRunningRef.current = true
    const target = topUpTarget
    const key = queryKey
    ;(async () => {
      try {
        for (let n = page + 1; n <= target; n++) {
          if (topUpQueryRef.current !== key || !topUpWindowedRef.current) return
          const seqBefore = fetchSeq.current
          const more = await fetchSpan(span.from, span.to, n, true)
          if (!more) {
            if (boardTopUpAppendFailed({ seqBefore, seqNow: fetchSeq.current, stillCurrent: topUpQueryRef.current === key && topUpWindowedRef.current })) {
              topUpFailedRef.current = key
            }
            return
          }
          setPage(n)
        }
        if (topUpQueryRef.current === key) {
          setCappedKey(target < topUpTotalPagesRef.current ? key : null)
          topUpSettledRef.current = key
        }
      } finally {
        topUpRunningRef.current = false
      }
    })()
  }, [span?.from, span?.to, span?.spanning, authStatus, loading, loadingMore, offline, dataKey, queryKey, loadWindowed, topUpTarget, page, totalPages, fetchSpan])

  useEffect(() => { writeListDepth(page) }, [page])

  useEffect(() => {
    if (!activeId) return
    const nodes = document.querySelectorAll<HTMLElement>(`[data-event-id="${CSS.escape(activeId)}"]`)
    const visible = [...nodes].find((el) => el.getClientRects().length > 0)
    visible?.scrollIntoView({ block: 'center' })
  }, [activeId])

  const countFor = (list: BoardEvent[], w: TimeWindow) => {
    const dayKey = day ?? today ?? ''
    if ((w === 'now' || w === 'evening') && dayKey) {
      const ranked = rankBoard(list, {
        window: w === 'evening' ? 'tonight' : 'now',
        day: dayKey,
        nowMinutes,
        dropEnded: true,
      })
      return ranked.lead.length + ranked.soon.length + ranked.still.length + ranked.allday.length + ranked.possibly.length
    }
    let n = 0
    for (const ev of list) {
      const rowDay = day ?? String(ev.date).slice(0, 10)
      const sched = resolveSchedule(ev, rowDay)
      if (sched.dropIn) continue
      const start = sched.start
      if (start === null) continue
      if (isToday && getStatus(ev, rowDay, today, nowMinutes).tone === 'done') continue
      if (w === 'hour' && !(start >= nowMinutes && start - nowMinutes <= 60)) continue
      n++
    }
    return n
  }

  const effectiveWindow: TimeWindow = useMemo(() => {
    if (span?.spanning) return 'all'
    if (windowPinned || loading) return requestedWindow
    if (countFor(listed, requestedWindow) > 0) return requestedWindow
    if (countFor(listed, 'evening') > 0) return 'evening'
    if (countFor(listed, 'all') > 0) return 'all'
    return requestedWindow
  }, [span?.spanning, windowPinned, loading, requestedWindow, listed, nowMinutes])

  useEffect(() => {
    if (span?.spanning) return
    if (!windowPinned && !loading && effectiveWindow !== timeWindow) onWindowChange?.(effectiveWindow)
  }, [span?.spanning, windowPinned, loading, effectiveWindow, timeWindow, onWindowChange])

  const { timed, untimed } = useMemo(() => {
    const t: { ev: BoardEvent; status: ReturnType<typeof getStatus>; start: number; date: string }[] = []
    const u: BoardEvent[] = []
    if (!span) return { timed: t, untimed: u }
    for (const ev of listed) {
      const date = String(ev.date).slice(0, 10)
      const rowDay = span.spanning ? date : (day ?? span.from)
      const sched = resolveSchedule(ev, rowDay)
      const status = getStatus(ev, rowDay, today, nowMinutes)
      // No clock, or a midnight-to-late guide time: not a morning session on a single day.
      if (sched.start === null) {
        if (!(hideEnded && status.tone === 'done')) u.push(ev)
        continue
      }
      if (sched.dropIn) {
        if (hideEnded && status.tone === 'done') continue
        if (span.spanning) t.push({ ev, status, start: sched.start, date })
        else if (effectiveWindow === 'all') u.push(ev)
        continue
      }
      const start = sched.start
      if (effectiveWindow === 'hour' && !(start >= nowMinutes && start - nowMinutes <= 60)) continue
      if (effectiveWindow === 'evening' && start < 17 * 60) continue
      if (hideEnded && status.tone === 'done') continue
      t.push({ ev, status, start, date })
    }
    return { timed: t, untimed: u }
  }, [listed, day, span, today, nowMinutes, effectiveWindow, hideEnded])

  const windowRank = useMemo(() => {
    if (!span || span.spanning || (effectiveWindow !== 'now' && effectiveWindow !== 'evening')) return null
    const dayKey = day ?? span.from
    return rankBoard(listed, {
      window: effectiveWindow === 'evening' ? 'tonight' : 'now',
      day: dayKey,
      nowMinutes,
      dropEnded: !!today && dayKey === today && hideEnded,
      floorServices: floorActive,
    })
  }, [listed, day, span, today, nowMinutes, effectiveWindow, hideEnded, floorActive])

  const rowFor = (ev: BoardEvent) => {
    const date = String(ev.date).slice(0, 10)
    const rowDay = day ?? date
    return { ev, status: getStatus(ev, rowDay, today, nowMinutes), start: toMinutes(ev.time) ?? 0, date }
  }
  const partOrder = isToday ? orderedDayParts(nowMinutes) : [...DAY_PARTS]
  const groups = partOrder.map((p) => {
    const rows = timed.filter((r) => r.start >= p.from && r.start < p.to)
    // Default state only: a stable floor-only pass within each day-part,
    // so service listings sit behind genuine events while the feed
    // order stands inside each class. (A new insertion, not a change
    // to any existing comparator: the groups path had none.)
    if (floorActive) rows.sort((a, b) => serviceRank(a.ev.title) - serviceRank(b.ev.title))
    return { ...p, rows }
  }).filter((g) => g.rows.length)
  const eveningGroups = windowRank && effectiveWindow === 'evening'
    ? partOrder.map((p) => ({
      ...p,
      rows: [...windowRank.lead, ...windowRank.soon].flatMap((ev) => {
        const row = rowFor(ev)
        if (row.start < p.from || row.start >= p.to) return []
        return [row]
      }),
    })).filter((g) => g.rows.length)
    : []
  const nowSections = windowRank && effectiveWindow === 'now'
    ? (() => {
      const horizon = nowMinutes + 12 * 60
      const dayKey = day ?? ''
      // The re-admission reads the start the same way rankBoard does —
      // through resolveSchedule, which derives a start from startsAt
      // when the listing carries no clock string. Reading ev.time alone
      // silently dropped that whole storage shape from this band: a
      // startsAt-only listing starting more than three hours out was in
      // no 'now' section at all, though the full-day board renders it
      // with its derived clock. (Drop-ins stay out: they belong to the
      // All day section, and a midnight-placeholder start of 0 would
      // otherwise double-count one at the day's first minute.)
      const upcoming = listed.filter((ev) => {
        if (!dayKey || String(ev.date).slice(0, 10) !== dayKey) return false
        const sched = resolveSchedule(ev, dayKey)
        if (sched.dropIn || sched.start == null) return false
        return sched.start >= nowMinutes && sched.start <= horizon
      })
      const seen = new Set<string>()
      const coming = [...windowRank.soon, ...upcoming].filter((ev) => {
        if (seen.has(ev.id)) return false
        seen.add(ev.id)
        return true
      }).sort((a, b) => (floorActive ? serviceRank(a.title) - serviceRank(b.title) : 0) || (resolveSchedule(a, dayKey).start ?? 0) - (resolveSchedule(b, dayKey).start ?? 0))
      const happening = [...windowRank.lead, ...windowRank.still].filter((ev) => !seen.has(ev.id))
      return [
        { key: 'next', label: 'Coming up', rows: coming.map(rowFor), possibly: false },
        { key: 'on', label: 'Happening now', rows: happening.map(rowFor), possibly: false },
        { key: 'allday', label: 'All day', rows: windowRank.allday.map(rowFor), possibly: false },
        { key: 'possibly', label: 'Time not listed', rows: windowRank.possibly.map(rowFor), possibly: true },
      ].filter((section) => section.rows.length)
    })()
    : []

  // The board's first screenful never repeats an event a rail above
  // it has already shown (audit v3 N7). "First screenful" is bounded
  // in code as the first BOARD_FIRST_SCREENFUL rows of the board's
  // own ordered row sequence — the same sequence the preview below
  // flattens, in the same order the open board renders its groups —
  // and it is also the collapsed preview's row bound (home-client
  // passes previewLimit 8), so the resting board and the opened board
  // open on the same screenful. The exclusion is a row selection made
  // here, before anything renders — never a hidden card: in preview
  // mode previewFlat additionally skips the excluded ids across the
  // whole preview; in both modes only the excluded ids that fall
  // inside the first screenful are dropped from the groups this drop
  // is drawn from, and an excluded event whose natural place is
  // beyond it renders exactly where it always did in the open board.
  // The stated count counts the rendered set (P1-002):
  // listedCount subtracts this drop, so the headline states exactly
  // the rows a visitor can scroll through — the rails above are the
  // highlights, and the signpost at the board's head says so.
  // The drop is computed in the collapsed preview too (P1-002 fix
  // round 4): rounds 1–3 left it empty there, so the preview's
  // headline (and the parent's "See all N events" label, which reads
  // the same reported count) stated the un-dropped total while
  // previewFlat rendered only the non-excluded rows and expansion
  // delivered the dropped remainder's complement. Drawing the same
  // drop in both modes makes the collapsed headline state exactly
  // the rows expansion will deliver; the preview's rendered rows do
  // not change, because previewFlat already skipped every excluded
  // id and this drop is a subset of them.
  const firstScreenDrop = ((): ReadonlySet<string> => {
    if (railSkip.size === 0) return NO_FIRST_SCREEN_DROP
    const sequence: string[] = []
    if (span?.spanning) timed.forEach((row) => sequence.push(row.ev.id))
    else if (windowRank && effectiveWindow === 'now') nowSections.forEach((section) => section.rows.forEach((row) => sequence.push(row.ev.id)))
    else if (windowRank) {
      eveningGroups.forEach((group) => group.rows.forEach((row) => sequence.push(row.ev.id)))
      windowRank.possibly.forEach((ev) => sequence.push(ev.id))
    } else groups.forEach((group) => group.rows.forEach((row) => sequence.push(row.ev.id)))
    const first = new Set(sequence.slice(0, BOARD_FIRST_SCREENFUL))
    const drop = new Set([...railSkip].filter((id) => first.has(id)))
    // Never let the exclusion empty the board: if every row the board
    // has is inside its first screenful and already in a rail, the
    // full list stands — the same min-content fallback the rails
    // themselves take (railWithExclusions in home-rails).
    if (drop.size >= sequence.length) return NO_FIRST_SCREEN_DROP
    return drop
  })()
  const timedShown = firstScreenDrop.size ? timed.filter((row) => !firstScreenDrop.has(row.ev.id)) : timed
  const groupsShown = firstScreenDrop.size
    ? groups.map((group) => ({ ...group, rows: group.rows.filter((row) => !firstScreenDrop.has(row.ev.id)) })).filter((group) => group.rows.length)
    : groups
  const eveningGroupsShown = firstScreenDrop.size
    ? eveningGroups.map((group) => ({ ...group, rows: group.rows.filter((row) => !firstScreenDrop.has(row.ev.id)) })).filter((group) => group.rows.length)
    : eveningGroups
  const nowSectionsShown = firstScreenDrop.size
    ? nowSections.map((section) => ({ ...section, rows: section.rows.filter((row) => !firstScreenDrop.has(row.ev.id)) })).filter((section) => section.rows.length)
    : nowSections
  const possiblyShown = windowRank && firstScreenDrop.size ? windowRank.possibly.filter((ev) => !firstScreenDrop.has(ev.id)) : (windowRank?.possibly ?? [])
  // The all-day section sits below the board's groups, outside the
  // first-screenful sequence — except in the collapsed preview, where
  // it renders directly under the preview rows, so there the excluded
  // ids are skipped too (the open board leaves it whole).
  const untimedShown = previewLimit != null ? untimed.filter((ev) => !railSkip.has(ev.id)) : untimed

  // The summary count derives from the same set as the listed rows. In a
  // time window it counts the rendered sections themselves — the 'now'
  // sections re-admit rows rankBoard set aside, so the bucket sums and
  // the rendered rows can differ (E2E-17: "5 events" over 8 visible
  // rows). In the 'hour' window there is no windowRank, so the count is
  // the hour-filtered rows themselves (timed is already cut to the hour
  // in the memo above). Unwindowed, it is the board query's total — the
  // full shaped set for these filters — less the ended rows in that
  // same server set while they are hidden, so the stated count equals
  // the rows the visitor can scroll to at any page depth.
  // A windowed count is a sum over the held rows, so it may only be
  // published once the first load has fetched every page of the span —
  // until then it would be a partial sum that grows as the appends land.
  // The gate holds the summary on its loading treatment and reports 0
  // to the parent, exactly as a stale query does. When the first load's
  // page ceiling bound the load, the held set can never complete, and
  // the headline falls back to the server's full-set numbers for the
  // span rather than ever publishing the partial sum.
  // The gate and the full load apply to the collapsed preview board
  // too: its summary line is the same count line (on the homepage it is
  // the site's main one), so it loads the whole set and holds "…"
  // until the set lands. #308 exempted previews from both, and its
  // post-release check caught the landing headline settled on page 1's
  // partial sum (296) while the open board stated the full windowed
  // count (373).
  // The gate and the load take their `windowed` from the same
  // decision (boardLoadIsWindowed): the requested window, or any
  // window at all when unpinned — an unpinned board's effective
  // window is picked by the fallback chain above once rows land, and
  // can land on 'evening' over an 'all' request. Reading the load
  // from the request alone left that promotion gated over a
  // depth-loaded set, with no load left to release it.
  const countGate = boardCountGate({
    windowed: !span?.spanning && loadWindowed,
    heldPages: page,
    totalPages,
    capped: cappedKey !== null && cappedKey === queryKey,
  })
  const countGated = countGate === 'gated'
  // The windowed headline counts boardWindowRows (lib/count-truth) —
  // the one row-set construction for a windowed scope, shared with
  // the Map's applied scope, so a windowed List and an applied Map
  // can never state different totals for the same filter state
  // (audit v3 C2). For 'now' it equals the rendered sections' sum
  // and for 'evening' the evening groups plus the time-not-listed
  // group, by the construction documented there. The unwindowed and
  // fallback headlines likewise state lib/count-truth's
  // statedBoardTotal on the toggle's basis (audit v3 B02b) — no
  // inline copy of the formula survives in this component.
  const rawListedCount = countGate === 'fallback'
    ? statedBoardTotal({ total, endedTotal }, hideEnded)
    : windowRank
      ? boardWindowRows(listed, {
        window: effectiveWindow === 'evening' ? 'evening' : 'now',
        day: day ?? span?.from ?? '',
        today: today ?? '',
        nowMinutes,
        hideEnded,
      }).length
      : effectiveWindow === 'hour'
        ? timed.length + untimed.length
        : statedBoardTotal({ total, endedTotal }, hideEnded)
  // The headline counts what renders (P1-002): every branch above
  // counts a set that still contains the first-screenful rail drop,
  // while the *Shown groups below render without those rows — so the
  // drop comes off the headline. Every dropped id is a member of the
  // counted set in each branch (the drop is drawn from the rendered
  // sequence itself), so the subtraction is exact, never a clamp.
  const listedCount = rawListedCount - firstScreenDrop.size
  useEffect(() => { onListedCount?.(staleCity || staleQuery || countGated ? 0 : listedCount) }, [listedCount, staleCity, staleQuery, countGated, onListedCount])
  // The drop itself is the parent's to pass on (to the Map, so its
  // pill states the same rendered set in every scope). The report is
  // gated and scoped exactly like the count report above it (P1-002
  // fix round 2): while the held rows are stale for the current
  // query, or the count is gated, the drop drawn from that unsettled
  // sequence is not reported — an empty drop is, and the settled
  // drop follows when the gate lifts, so a drop set can never
  // outlive the count it belongs to. The guard key also carries the
  // scope the drop was drawn from (query, effective window, ended
  // basis, rail exclusions), so a scope change re-reports even when
  // the dropped ids happen to be the same set.
  const dropKey = [...firstScreenDrop].sort().join(',')
  const dropReportKey = staleCity || staleQuery || countGated ? '' : dropKey
  // The guard also carries the parent's timeWindow prop, separately
  // from effectiveWindow (P1-002 fix round 3): on an unpinned board
  // this component promotes the window itself, via the
  // onWindowChange effect above, in the same commit the settled drop
  // is reported — so that first report is stamped (by the parent,
  // from its shape ref) with the pre-promotion window and the parent
  // retires it on the promotion re-render. effectiveWindow does not
  // change on that re-render (it already holds the promoted value),
  // but the timeWindow prop does, so carrying it in the guard makes
  // the report fire once more, now stamped with the promoted shape,
  // and the drop survives under the key the parent now computes.
  // The guard then settles: the re-report changes no guard input.
  const dropGuardKey = `${queryKey ?? ''}|${timeWindow}|${effectiveWindow}|${hideEnded ? 'ended-hidden' : 'ended-shown'}|${excludeIds.join(',')}::${dropReportKey}`
  const lastDropKey = useRef('')
  useEffect(() => {
    if (dropGuardKey === lastDropKey.current) return
    lastDropKey.current = dropGuardKey
    onFirstScreenDrop?.(dropReportKey ? dropReportKey.split(',') : [])
  }, [dropGuardKey, dropReportKey, onFirstScreenDrop])
  const previewFlat = previewLimit == null ? null : (() => {
    const rows: { ev: BoardEvent; status?: Status; showDate?: string }[] = []
    const push = (list: { ev: BoardEvent; status?: Status; showDate?: string }[]) => {
      for (const row of list) {
        if (railSkip.has(row.ev.id)) continue
        if (rows.length < previewLimit) rows.push(row)
      }
    }
    if (span?.spanning) push(timedShown.map((row) => ({ ...row, showDate: dayLabel(row.date, today) })))
    else if (windowRank && effectiveWindow === 'now') nowSectionsShown.forEach((section) => push(section.rows.map(({ ev }) => ({ ev }))))
    else if (windowRank) {
      eveningGroupsShown.forEach((group) => push(group.rows))
      push(possiblyShown.map((ev) => ({ ev, status: { label: 'Time not listed', tone: 'tbc' as const } })))
    } else groupsShown.forEach((group) => push(group.rows))
    return rows
  })()
  let previewLeft = previewLimit ?? Number.POSITIVE_INFINITY
  const take = <T,>(rows: T[]): T[] => {
    if (!Number.isFinite(previewLeft)) return rows
    const next = rows.slice(0, previewLeft)
    previewLeft -= next.length
    return next
  }

  const showRows = (rows: { ev: BoardEvent; status?: Status; showDate?: string }[]) => {
    if (layout !== 'board') {
      return rows.map(({ ev, status, showDate }) => (
        <BoardRow key={ev.id} ev={ev} status={status ?? getStatus(ev, day ?? String(ev.date).slice(0, 10), today, nowMinutes)} saved={isSaved(ev.id, ev.seriesKey)} onToggleSave={toggle} showDate={showDate} trackSearch={!!searchQuery} active={activeId === ev.id} />
      ))
    }
    return (
      <div className="vp-board-grid">
        {rows.map(({ ev }) => {
          const catName = parentCategory(ev.category) || ev.category
          const cat = CATEGORIES.find((item) => item.name === catName)
          const price = listPriceLabel(ev.isFree, ev.price, ev.priceMin, ev.priceMax)
          const when = formatBoardRange(ev)
          // Board cards carry the suburb only (R-19): no venue name or
          // street address on a card — the venue lives on the event page.
          // The venue name is the fallback when a listing has no suburb.
          const place = listPlaceLine(
            displaySuburb(ev.suburb, ev.venueAddress, ev.city, ev.venueName) || tidyVenueName(ev.venueName, ev.venueAddress, ev.city),
            when.endNote,
          )
          const Icon = categoryIcon(catName)
          return (
            <ListingBoardCard
              key={ev.id}
              title={displayTitle(ev.title)}
              href={ev.href ?? eventPath(ev)}
              imageUrl={ev.imageUrl}
              imageCategory={ev.category}
              imageSubTags={ev.subTags}
              imageWidth={ev.imageWidth}
              imageHeight={ev.imageHeight}
              imageColor={ev.imageColor}
              imageBlur={ev.imageBlur}
              imageDisplay={ev.imageDisplay}
              venue={place}
              tag={catName}
              accent={cat?.color ?? '#FF7A35'}
              priceText={price.text}
              priceKind={price.kind}
              when={when}
              icon={Icon}
              actions={(
                <>
                  <SaveButton variant="bare" saved={isSaved(ev.id, ev.seriesKey)} onClick={() => toggle(ev)} label={isSaved(ev.id, ev.seriesKey) ? 'Remove from saved' : 'Save event'} />
                  <ItineraryButton bare event={ev} />
                </>
              )}
            />
          )
        })}
      </div>
    )
  }

  const firstLoad = (loading && events.length === 0) || staleCity || staleQuery
  // The summary names the selected area group when one is picked (e.g.
  // 'Newcastle & the Hunter' on the Sydney board), else the board city's
  // display name (the NSW Coast region on the Sydney board).
  const selectedArea = city ? areaGroupFor(city, filters.suburb) : undefined
  const placeName = selectedArea ? selectedArea.label : city ? boardDisplayName(city) : 'Australia'
  // The count line names a place only when a picked area group scopes
  // it ('Newcastle & the Hunter'): the board city is already named once
  // in the header lede, so the unscoped line reads "259 events from
  // now" rather than naming the city a second time (owner direction,
  // 2026-12-14). With no board city in force (the All-of-Australia
  // board) the line keeps ' in Australia' — the one true scope word
  // that state has, and not a repeat of the city the lede names.
  // placeName still serves the quiet-board copy below, whose sentences
  // name the place themselves.
  const countPlace = selectedArea ? ` in ${selectedArea.label}` : city ? '' : ' in Australia'
  // The quiet-city empty state, when this board is genuinely empty:
  // the approved copy for this view (a search or a single picked
  // category names itself in the admission; the evening window says
  // "tonight"), the weekend peek's rows rendered by the board's own
  // row renderer, and nothing at all when the board is not genuinely
  // empty — the branches below then keep their existing empty states.
  // The collapsed preview defers to it on the same terms: a genuinely
  // empty board is quiet there too, while a window that is merely
  // empty keeps the preview's own "this window" wording.
  const quietCategory = filters.category || (filters.categories?.length === 1 ? filters.categories[0] : '')
  const quietCopy = boardZero ? quietBoardCopy({ place: placeName, window: effectiveWindow, category: quietCategory, search: searchQuery }) : null
  const weekendNow = boardZero && city ? weekendRange(cityDef(city)) : null
  const weekendKey = weekendNow ? `${city}|${weekendNow.from}|${weekendNow.to}` : null
  const weekendEvents = weekendPeek && weekendKey && weekendPeek.key === weekendKey ? weekendPeek.events : null
  // The preview bar counts the whole weekend — the peek response's
  // own total — not just the rows the preview shows; a response
  // without a total falls back to the shown rows' count.
  const weekendCount = weekendEvents ? weekendPeek?.total ?? weekendEvents.length : 0
  const weekendRows = weekendEvents && weekendEvents.length > 0
    ? showRows(weekendEvents.map((ev) => ({ ev, status: getStatus(ev, String(ev.date).slice(0, 10), today, nowMinutes), showDate: dayLabel(String(ev.date).slice(0, 10), today) })))
    : null
  const quietBoard = quietCopy ? (
    <QuietBoard headline={quietCopy.headline} body={quietCopy.body} weekendRows={weekendRows} weekendCount={weekendCount} />
  ) : null
  return (
    <div>
      <ReachBeacon surface={searchQuery ? 'search' : 'board'} ids={events.map((event) => event.id)} term={searchQuery} />
      {/* Summary row */}
      {offline && events.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-2 text-sm sm:px-5" role="status">
          <p>The connection dropped. Showing the last list we loaded.</p>
          <button type="button" onClick={() => { void reloadInitial() }} className="font-semibold text-primary">Try again</button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 px-3 sm:px-5 py-2.5 border-b border-border text-sm text-muted-foreground">
        {/* The count phrase is one unbreakable unit (R-27): the number and
            its "events …" wording never split across lines — the row's
            trailing extras wrap instead. */}
        <span className="inline-flex items-center gap-2 whitespace-nowrap">
          <span className="w-1.5 h-1.5 shrink-0 rounded-full bg-free" />
          <span><span className="font-semibold text-foreground">{firstLoad || countGated ? '…' : listedCount}</span> {listedCount === 1 ? 'event' : 'events'}{countPlace}{boardWindowSuffix(effectiveWindow)}</span>
        </span>
        {/* The separator spans carry their leading space in the text
            itself (audit v4 N8): as bare flex items their text joined
            the count phrase as "from now· 1 all-day". */}
        {span?.spanning && !loading && !staleCity && !staleQuery && <span>{' · '}{dayLabel(span.from, today)} – {dayLabel(span.to, today)}</span>}
        {!loading && !staleCity && !staleQuery && !countGated && untimedShown.length > 0 && <span>{' · '}{untimedShown.length} all-day</span>}
        {isToday && !staleCity && !staleQuery && endedTotal > 0 && effectiveWindow !== 'now' && effectiveWindow !== 'hour' && (
          <label className="ml-2 inline-flex items-center gap-1.5 cursor-pointer select-none">
            <input type="checkbox" checked={showEnded} onChange={(e) => setShowEnded(e.target.checked)} className="w-4 h-4 accent-[hsl(var(--primary))]" />
            Show ended ({endedTotal})
          </label>
        )}
      </div>

      {layout === 'list' && <BoardHeadings />}

      {firstLoad ? (
        <div aria-busy="true" aria-label="Loading events">
          <div className="flex flex-col items-center justify-center gap-2 py-8" aria-live="polite">
            <Loader2 className="h-6 w-6 animate-spin text-primary" />
            <p className="text-sm text-muted-foreground">Having a peep…</p>
          </div>
          <div className="xl:hidden">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="vp-mrow pointer-events-none" aria-hidden>
                <span className="vp-mrow-rail"><span className="vp-mrow-dot" /></span>
                <span className="vp-mrow-start"><span className="inline-block h-3 w-12 rounded bg-muted animate-pulse" /></span>
                <span className="vp-mrow-line1"><span className="inline-block h-3 w-2/3 rounded bg-muted animate-pulse" /></span>
                <span className="vp-mrow-venue"><span className="inline-block h-3 w-1/2 rounded bg-muted animate-pulse" /></span>
                <span className="vp-mrow-meta"><span className="inline-block h-3 w-16 rounded-full bg-muted animate-pulse" /></span>
                <span className="vp-mrow-actions" />
              </div>
            ))}
          </div>
          <div className="hidden divide-y divide-border xl:block">
            {Array.from({ length: 8 }, (_, i) => (
              <div key={i} className="flex gap-4 px-5 py-4">
                <div className="h-4 w-16 rounded bg-muted animate-pulse" />
                <div className="flex-1 space-y-2">
                  <div className="h-4 w-2/3 rounded bg-muted animate-pulse" />
                  <div className="h-3 w-1/3 rounded bg-muted animate-pulse" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : offline && events.length === 0 ? (
        <PeepEmpty title="The signal dropped." body="We couldn't reach the list. The page is fine. Try again when you're back online." action={(
          <button type="button" onClick={() => { void reloadInitial() }} className="mt-4 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90">Try again</button>
        )} />
      ) : previewFlat ? (
        previewFlat.length ? showRows(previewFlat) : (
          quietBoard ?? (
            <PeepEmpty title="Crickets. I checked twice." body="Nothing else in this window. Open the full list or loosen a filter." />
          )
        )
      ) : span?.spanning && timed.length === 0 ? (
        <PeepEmpty title="Crickets. I checked twice." body="Nothing in that date range. Widen the dates or loosen your filters." />
      ) : span?.spanning ? (
        [...timedShown.reduce((map, row) => map.set(row.date, [...(map.get(row.date) ?? []), row]), new Map<string, typeof timed>())].map(([date, rows]) => (
          <section key={date}>
            <GroupBar label={dayLabel(date, today)} count={rows.length} open={!closed[date]} onToggle={() => setClosed((c) => ({ ...c, [date]: !c[date] }))} />
            {!closed[date] && showRows(take(rows.map((row) => ({ ...row, showDate: dayLabel(date, today) }))))}
          </section>
        ))
      ) : windowRank ? (
        <>
          {(effectiveWindow === 'now' ? nowSectionsShown.length === 0 : eveningGroupsShown.length === 0 && possiblyShown.length === 0) ? (
            quietBoard ?? (
              <PeepEmpty
                title="Crickets. I checked twice."
                body="Nothing listed tonight yet. Try this weekend."
                action={onWindowChange ? (
                  <button onClick={() => onWindowChange('all')} className="mt-4 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90">Show the Full Day</button>
                ) : null}
              />
            )
          ) : effectiveWindow === 'now' ? nowSectionsShown.map((section) => {
            const open = !closed[section.key]
            return (
              <section key={section.key}>
                <GroupBar label={section.label} count={section.rows.length} open={open} onToggle={() => setClosed((c) => ({ ...c, [section.key]: open }))} />
                {open && showRows(take(section.rows.map(({ ev }) => ({ ev, status: section.possibly ? { label: 'Time not listed', tone: 'tbc' as const } : getStatus(ev, day ?? String(ev.date).slice(0, 10), today, nowMinutes) }))))}
              </section>
            )
          }) : eveningGroupsShown.map((g) => {
            const open = !closed[g.key]
            return (
              <section key={g.key}>
                <GroupBar label={g.label} count={g.rows.length} open={open} onToggle={() => setClosed((c) => ({ ...c, [g.key]: open }))} />
                {open && showRows(take(g.rows))}
              </section>
            )
          })}
          {effectiveWindow === 'evening' && possiblyShown.length > 0 && (
            <section>
              <GroupBar label="Time not listed" count={possiblyShown.length} open={!closed.possibly} onToggle={() => setClosed((c) => ({ ...c, possibly: !c.possibly }))} />
              {!closed.possibly && showRows(take(possiblyShown.map((ev) => ({ ev, status: { label: 'Time not listed', tone: 'tbc' as const } }))))}
            </section>
          )}
        </>
      ) : groupsShown.length === 0 ? (
        quietBoard ?? (
          <PeepEmpty
            title="Crickets. I checked twice."
            body={effectiveWindow !== 'all' ? 'Nothing in this window. Hit “Full day”, pick another date or loosen your filters.' : 'Try widening the dates: pick another date or loosen your filters.'}
            action={effectiveWindow !== 'all' && onWindowChange ? (
              <button onClick={() => onWindowChange('all')} className="mt-4 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90">Show the Full Day</button>
            ) : null}
          />
        )
      ) : (
        groupsShown.map((g) => {
          const open = !closed[g.key]
          return (
            <section key={g.key}>
              <GroupBar label={g.label} count={g.rows.length} open={open} onToggle={() => setClosed((c) => ({ ...c, [g.key]: open }))} />
              {open && showRows(take(g.rows))}
            </section>
          )
        })
      )}

      {!loading && !staleCity && !staleQuery && previewLimit == null && page < totalPages && span && (
        <div className="flex justify-center py-5 border-t border-border">
          <button
            onClick={async () => { const n = page + 1; const more = await fetchSpan(span.from, span.to, n, true); if (more) setPage(n) }}
            disabled={loadingMore}
            className="px-5 py-2.5 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90 disabled:opacity-50 flex items-center gap-2"
          >
            {loadingMore && <Loader2 className="w-4 h-4 animate-spin" />}
            Show {Math.max(total - events.length, 0)} More
          </button>
        </div>
      )}

      {/* All-day / untimed */}
      {!loading && !staleCity && !staleQuery && !windowRank && untimedShown.length > 0 && (
        <div className="border-t border-border">
          <button onClick={() => setAllDayOpen((o) => !o)} className="w-full flex items-center gap-3 px-3 sm:px-5 py-3.5 text-left hover:bg-muted/50" aria-expanded={allDayOpen}>
            <Sparkles className="w-4 h-4 text-muted-foreground" />
            <span className="text-sm">Also on {day ? dayLabel(day, today).toLowerCase() : 'today'} · exhibitions, markets & all-day events</span>
            <span className="ml-auto font-mono text-xs text-muted-foreground">{untimedShown.length}</span>
            <ChevronRight className={cn('w-4 h-4 text-muted-foreground transition-transform', allDayOpen && 'rotate-90')} />
          </button>
          {allDayOpen && day && showRows(take(untimedShown.map((ev) => ({ ev, status: getStatus(ev, day, today, nowMinutes) }))))}
        </div>
      )}
    </div>
  )
}

function PeepEmpty({ title, body, action }: { title: string; body: string; action?: ReactNode }) {
  return (
    <div className="px-4 py-8 text-center">
      <p className="mb-1 font-semibold">{title}</p>
      <p className="mx-auto max-w-sm text-sm text-muted-foreground">{body}</p>
      {action}
    </div>
  )
}

/**
 * The quiet-city empty state (see lib/board-empty): the approved
 * headline, then — when the coming weekend has anything on — a live
 * preview of it under its own label and the VibePeep Local button
 * (the board city's Local board: /local resolves the same stored
 * city the board itself is showing). With no weekend rows to show,
 * it falls back to the headline and the full copy — with the same
 * Local button under it, so the state's call to action is a real
 * link in both layouts, never unlinked prose in the emptiest case.
 */
function QuietBoard({ headline, body, weekendRows, weekendCount }: { headline: string; body: string; weekendRows: ReactNode | null; weekendCount: number }) {
  const localButton = (
    <div className="flex justify-center px-4 py-5">
      <a href="/local" className="px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90">Take a peep at VibePeep Local</a>
    </div>
  )
  return (
    <div>
      <div className="px-4 pt-8 text-center">
        <p className="font-semibold">{headline}</p>
      </div>
      {weekendRows ? (
        <>
          <div className="mt-4 flex h-11 items-center gap-3 border-y border-border px-3 sm:px-5">
            <span className="text-sm font-semibold">This weekend</span>
            <span className="font-mono text-xs text-muted-foreground">{weekendCount} {weekendCount === 1 ? 'event' : 'events'}</span>
            <span className="h-px flex-1 bg-primary/25" />
          </div>
          {weekendRows}
          {localButton}
        </>
      ) : (
        <>
          <p className="mx-auto max-w-sm px-4 pt-1 text-center text-sm text-muted-foreground">{body}</p>
          {localButton}
        </>
      )}
    </div>
  )
}
