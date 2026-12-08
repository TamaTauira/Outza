import type { TimeWindow } from '@/lib/board'
import { dateKeyOf, liveStatus, rankBoard, resolveSchedule } from '@/lib/listing-window'

/**
 * One catalogue, one truth (audit v3 C2). Three surfaces used to state
 * three different totals for what read as the same catalogue:
 *
 * - The board List headline counted its time-of-day window — in the
 *   default state the 'now' window (happening now, starting within
 *   twelve hours, all-day and untimed rows of today's span), derived
 *   from the rows it renders.
 * - The Map chip counted the whole span the map fetches (today, the
 *   full day), less the ended rows — its total came from
 *   boardMapCounts in lib/board-feed, a different scope from the
 *   List's window, with nothing on either surface saying so. Tapping
 *   Map — a pure presentation change — nearly doubled the stated
 *   catalogue (255 vs 499 in the audit capture).
 * - The /search page stated its feed's raw total over the query
 *   parser's own scope (for "live music": the Music category over a
 *   default fourteen-day window), ended rows included, while the
 *   board's stated total for any scope is the shaped set less the
 *   ended rows — a third number (596) for a third, unlabelled scope.
 *
 * The shared truth every surface now states for a given filter state
 * is: the shaped set for that scope, less the rows already ended in
 * it (the board's hide-ended default). This module holds the pieces
 * of that truth that are computed on the client or shared between
 * surfaces, so they cannot drift apart again:
 *
 * - statedBoardTotal: the unwindowed stated total — the List's
 *   headline for an unwindowed board, and /search's stated total for
 *   its scope (lib/search-feed's searchStatedTotal delegates here).
 * - boardWindowRows: the exact row set a windowed List headline
 *   counts. EventList's headline counts these rows, and the Map's
 *   "Apply" action (below) filters its pins to these same rows, so
 *   an applied map states the List's total by construction.
 * - endedRowCount / statedPinCounts: the ended-row rule and the
 *   pinned/total/unpinned counts over a gathered set, on either
 *   ended basis. lib/board-feed's boardEndedCount and
 *   boardMapCounts delegate here (audit v3 B02b), so the server's
 *   map counts and the client's stated totals are one
 *   implementation, not three copies of one formula.
 *
 * The board's "Show ended" toggle is part of the filter state
 * (audit v3 B02b): every stated total takes the toggle's basis —
 * with ended rows shown, statedBoardTotal returns the full total
 * and statedPinCounts counts the ended rows too — so the List and
 * the Map chip state the same number for the same state. The
 * toggle's state itself is held by the board's parent and passed
 * to both surfaces; neither surface keeps a private copy.
 *
 * The Map's whole-span scope is intentional — a map of "now & next"
 * would hide most of the day's pins — so where the board's window
 * narrows the List, the Map labels its wider scope on its count line
 * and offers the one-tap Apply instead of silently disagreeing
 * (see mapWindowScope). Local needs none of this: its list is
 * unwindowed, so its stated total and its map counts already agree.
 */

/**
 * The stated total for one scope, on the board's current ended
 * basis: the shaped set less its ended rows while ended rows are
 * hidden (the default), or the full shaped set when the visitor
 * has toggled "Show ended" on — the List states the full total in
 * that state, so every other surface must too.
 */
export function statedBoardTotal(feed: { total: number; endedTotal?: number | null }, hideEnded = true): number {
  return hideEnded ? feed.total - (feed.endedTotal ?? 0) : feed.total
}

export interface SpanRow {
  date: Date | string
  time?: string | null
  endTime?: string | null
  allDay?: boolean | null
  startsAt?: Date | string | null
  endsAt?: Date | string | null
  endDate?: Date | string | null
  city?: string | null
  status?: string | null
  latitude?: number | null
  longitude?: number | null
}

/**
 * The board day a row is judged on for ended-ness: the span's own
 * day on a single-day board, the row's own date on a spanning one.
 * Null when the row's date cannot be read.
 */
export function rowBoardDay(row: { date: Date | string }, span: { dateFrom: string; dateTo: string }): string | null {
  const singleDay = !!span.dateFrom && span.dateFrom === span.dateTo
  return singleDay ? span.dateFrom : dateKeyOf(row.date)
}

/**
 * How many of a gathered set are already over, by the same status
 * rule the list renders with (liveStatus on the row's board day).
 * The one implementation of the ended-row count: lib/board-feed's
 * boardEndedCount delegates here.
 */
export function endedRowCount(
  rows: readonly SpanRow[],
  span: { dateFrom: string; dateTo: string },
  today: string,
  nowMinutes: number,
): number {
  let ended = 0
  for (const row of rows) {
    const day = rowBoardDay(row, span)
    if (!day) continue
    if (liveStatus(row as never, day, today, nowMinutes).tone === 'done') ended++
  }
  return ended
}

/**
 * Pinned / total / unpinned over a gathered set, on the board's
 * current ended basis — the Map chip's three numbers for the span
 * scope. With ended rows hidden, the total is the set less its
 * ended rows (so it equals statedBoardTotal of the same set); with
 * "Show ended" on, the ended rows count too, exactly as the List's
 * headline states them. The one implementation: lib/board-feed's
 * boardMapCounts delegates here, and the feed computes both bases
 * so the Map can follow the toggle without recounting.
 */
export function statedPinCounts(
  rows: readonly SpanRow[],
  span: { dateFrom: string; dateTo: string },
  today: string,
  nowMinutes: number,
  hideEnded = true,
): { pinned: number; total: number; unpinned: number } {
  let pinned = 0
  let total = 0
  for (const row of rows) {
    if (hideEnded) {
      const day = rowBoardDay(row, span)
      if (day && liveStatus(row as never, day, today, nowMinutes).tone === 'done') continue
    }
    total++
    if (row.latitude != null && row.longitude != null) pinned++
  }
  return { pinned, total, unpinned: total - pinned }
}

/**
 * A stated span-scope count (statedPinCounts' three numbers, as the
 * feed certifies them) with the board's first-screenful rail drop
 * taken out (P1-002 fix round 2). The List's headline subtracts its
 * drop in every board state, so the Map's pill must too — in the
 * span scope as well as the windowed one, or Tomorrow / Weekend /
 * 'all' / 'hour' boards state a pill total that includes rows the
 * headline excludes. The subtraction is membership-exact: a dropped
 * id is subtracted only when a row with that id is actually in the
 * gathered set the counts describe, and only when that row is itself
 * counted on the current ended basis (an ended dropped row is not in
 * a hide-ended total to begin with). A stale id — one the current
 * scope's set does not contain — therefore subtracts nothing and can
 * never shrink a count it does not belong to.
 */
export function dropAdjustedPinCounts(
  counts: { pinned: number; total: number; unpinned: number },
  rows: readonly (SpanRow & { id: string })[],
  dropIds: readonly string[] | undefined,
  span: { dateFrom: string; dateTo: string },
  today: string,
  nowMinutes: number,
  hideEnded = true,
): { pinned: number; total: number; unpinned: number } {
  if (!dropIds?.length) return counts
  const drop = new Set(dropIds)
  const seen = new Set<string>()
  let droppedTotal = 0
  let droppedPinned = 0
  for (const row of rows) {
    if (!drop.has(row.id) || seen.has(row.id)) continue
    seen.add(row.id)
    if (hideEnded) {
      const day = rowBoardDay(row, span)
      if (day && liveStatus(row as never, day, today, nowMinutes).tone === 'done') continue
    }
    droppedTotal++
    if (row.latitude != null && row.longitude != null) droppedPinned++
  }
  if (!droppedTotal) return counts
  const total = counts.total - droppedTotal
  const pinned = counts.pinned - droppedPinned
  return { pinned, total, unpinned: total - pinned }
}

export interface WindowRow {
  id: string
  date: Date | string
  time?: string | null
  endTime?: string | null
  allDay?: boolean | null
  startsAt?: Date | string | null
  endsAt?: Date | string | null
  endDate?: Date | string | null
  latitude?: number | null
  longitude?: number | null
}

/**
 * The rows a windowed board headline counts, for the 'now' and
 * 'evening' windows on a single day — the same construction
 * EventList renders its sections from, extracted so the List's
 * headline and the Map's applied scope count one identical set:
 *
 * - 'evening' (rankBoard's 'tonight'): the ranked lead, soon and
 *   possibly buckets — EventList's evening groups plus its
 *   time-not-listed group.
 * - 'now': the rendered sections themselves — Coming up (the soon
 *   bucket re-admitted with every timed, non-drop-in row starting
 *   within twelve hours), Happening now (lead and still, less the
 *   rows already claimed by Coming up), All day, and Time not
 *   listed. The bucket sums alone undercount 'now', because
 *   rankBoard sets rows starting more than three hours out aside
 *   while the sections re-admit them to twelve hours (E2E-17).
 */
export function boardWindowRows<T extends WindowRow>(
  rows: readonly T[],
  input: { window: 'now' | 'evening'; day: string; today: string; nowMinutes: number; hideEnded: boolean },
): T[] {
  const ranked = rankBoard(rows as never[], {
    window: input.window === 'evening' ? 'tonight' : 'now',
    day: input.day,
    nowMinutes: input.nowMinutes,
    dropEnded: input.day === input.today && input.hideEnded,
  }) as unknown as { lead: T[]; soon: T[]; still: T[]; allday: T[]; possibly: T[] }
  if (input.window === 'evening') {
    return [...ranked.lead, ...ranked.soon, ...ranked.possibly]
  }
  const horizon = input.nowMinutes + 12 * 60
  const upcoming = rows.filter((ev) => {
    if (dateKeyOf(ev.date) !== input.day) return false
    const sched = resolveSchedule(ev as never, input.day)
    if (sched.dropIn || sched.start == null) return false
    return sched.start >= input.nowMinutes && sched.start <= horizon
  })
  const seen = new Set<string>()
  const coming = [...ranked.soon, ...upcoming].filter((ev) => {
    if (seen.has(ev.id)) return false
    seen.add(ev.id)
    return true
  })
  const happening = [...ranked.lead, ...ranked.still].filter((ev) => !seen.has(ev.id))
  return [...coming, ...happening, ...ranked.allday, ...ranked.possibly]
}

/** Pinned / total / unpinned over one row set — the Map chip's three numbers for any scope it states. */
export function pinCounts(rows: readonly { latitude?: number | null; longitude?: number | null }[]): { pinned: number; total: number; unpinned: number } {
  let pinned = 0
  for (const row of rows) if (row.latitude != null && row.longitude != null) pinned++
  return { pinned, total: rows.length, unpinned: rows.length - pinned }
}

export interface MapWindowScope {
  window: 'now' | 'evening'
  /** The window's name as the board's own controls use it: "from now" / "tonight". */
  label: string
}

/**
 * Whether the Map's whole-day scope differs from the board's stated
 * scope, and so must be labelled: only a single-day board on today
 * carrying a time-of-day window narrows the List below the span the
 * Map fetches. An 'all' window, a future day, or a spanning board
 * already state the span total on both surfaces, so there is
 * nothing to label. The label is the window's own name, so the
 * Map's line can say exactly which filter it has not applied and
 * offer to apply it.
 */
export function mapWindowScope(input: {
  window: TimeWindow
  day: string | null
  today: string | null
  spanning: boolean
}): MapWindowScope | null {
  if (input.spanning || !input.day || !input.today || input.day !== input.today) return null
  if (input.window === 'now') return { window: 'now', label: 'from now' }
  if (input.window === 'evening') return { window: 'evening', label: 'tonight' }
  return null
}
