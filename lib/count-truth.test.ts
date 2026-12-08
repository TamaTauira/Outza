import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { boardEndedCount, boardMapCounts } from './board-feed'
import { boardWindowRows, dropAdjustedPinCounts, endedRowCount, mapWindowScope, pinCounts, statedBoardTotal, statedPinCounts, type WindowRow } from './count-truth'
import { searchStatedTotal } from './search-feed'

/**
 * The C2 release check (audit v3): for the default state, the List,
 * Map and Search stated totals are one number. Asserted at the
 * data-path level — the shared count source — because the three
 * surfaces render from the one feed: the List's unwindowed headline
 * is the feed's total less its ended rows, the Map chip's total is
 * boardMapCounts over the same gathered set, and /search states
 * searchStatedTotal of its feed. If those three expressions ever
 * disagree over one set, this check fails before release.
 */

const TODAY = '2026-12-04'
const SPAN = { dateFrom: TODAY, dateTo: TODAY }
// 10:00am in Sydney: the 8:00–9:00am row is over, the rest are not.
const NOW_MINUTES = 10 * 60

function row(partial: Partial<WindowRow> & { id: string }): WindowRow {
  return {
    // The client-side shape: the feed serialises dates to strings.
    date: TODAY,
    time: '20:00',
    endTime: '22:00',
    allDay: false,
    startsAt: null,
    endsAt: null,
    endDate: null,
    latitude: -33.86,
    longitude: 151.21,
    status: null,
    city: 'Sydney',
    ...partial,
  } as WindowRow
}

const ROWS: WindowRow[] = [
  row({ id: 'ended', time: '08:00', endTime: '09:00' }),
  row({ id: 'morning', time: '09:30', endTime: '11:00' }),
  row({ id: 'midday-unpinned', time: '12:00', endTime: '13:00', latitude: null, longitude: null }),
  row({ id: 'evening', time: '19:00', endTime: '21:00' }),
  row({ id: 'untimed', time: null, endTime: null }),
]

test('the default state: List, Map and Search state one total from one set', () => {
  const endedTotal = boardEndedCount(ROWS, SPAN, TODAY, NOW_MINUTES)
  assert.equal(endedTotal, 1)

  // The List's unwindowed headline (EventList, via statedBoardTotal).
  const listTotal = statedBoardTotal({ total: ROWS.length, endedTotal })
  // The Map chip's total for the same scope (board-feed's mapCounts).
  const mapCounts = boardMapCounts(ROWS, SPAN, TODAY, NOW_MINUTES)
  // /search's stated total for its feed of the same set.
  const searchTotal = searchStatedTotal({ total: ROWS.length, endedTotal })

  assert.equal(listTotal, 4)
  assert.equal(mapCounts.total, listTotal)
  assert.equal(searchTotal, listTotal)
  assert.deepEqual(
    { pinned: mapCounts.pinned, unpinned: mapCounts.unpinned },
    { pinned: 3, unpinned: 1 },
  )
  // pinCounts over the stated (non-ended) set is the same chip truth.
  const stated = ROWS.filter((r) => r.id !== 'ended')
  assert.deepEqual(pinCounts(stated), { pinned: 3, total: 4, unpinned: 1 })
})

test('the windowed List count and the applied Map count are the same rows', () => {
  const evening = boardWindowRows(ROWS, { window: 'evening', day: TODAY, today: TODAY, nowMinutes: NOW_MINUTES, hideEnded: true })
  assert.deepEqual(evening.map((r) => r.id).sort(), ['evening', 'untimed'])

  const now = boardWindowRows(ROWS, { window: 'now', day: TODAY, today: TODAY, nowMinutes: NOW_MINUTES, hideEnded: true })
  // Happening now (09:30–11:00), the midday and evening starts within
  // twelve hours, and the untimed row; the ended row is in neither.
  assert.deepEqual(now.map((r) => r.id).sort(), ['evening', 'midday-unpinned', 'morning', 'untimed'])
  assert.equal(pinCounts(now).total, now.length)
})

test('the "Show ended" toggle: List and Map state the full total on the shown basis (B02b D2)', () => {
  const endedTotal = boardEndedCount(ROWS, SPAN, TODAY, NOW_MINUTES)
  assert.equal(endedTotal, 1)
  // boardEndedCount is a delegate: the one ended-row implementation
  // is count-truth's endedRowCount.
  assert.equal(endedRowCount(ROWS, SPAN, TODAY, NOW_MINUTES), endedTotal)

  // The List's unwindowed headline on both bases: hidden states the
  // set less its ended rows; shown states the full set.
  assert.equal(statedBoardTotal({ total: ROWS.length, endedTotal }), 4)
  assert.equal(statedBoardTotal({ total: ROWS.length, endedTotal }, false), ROWS.length)

  // The Map chip on both bases: boardMapCounts is the hidden basis,
  // and the feed's ended-shown counts (mapCountsWithEnded) are
  // statedPinCounts with the toggle on — the ended row carries a
  // pin, so all three chip numbers move together.
  assert.deepEqual(boardMapCounts(ROWS, SPAN, TODAY, NOW_MINUTES), statedPinCounts(ROWS, SPAN, TODAY, NOW_MINUTES))
  assert.deepEqual(boardMapCounts(ROWS, SPAN, TODAY, NOW_MINUTES), { pinned: 3, total: 4, unpinned: 1 })
  assert.deepEqual(statedPinCounts(ROWS, SPAN, TODAY, NOW_MINUTES, false), { pinned: 4, total: 5, unpinned: 1 })

  // Same state, same number: on the shown basis the chip's total is
  // the List's stated total.
  assert.equal(
    statedPinCounts(ROWS, SPAN, TODAY, NOW_MINUTES, false).total,
    statedBoardTotal({ total: ROWS.length, endedTotal }, false),
  )
})

test('the "Show ended" toggle: an applied Map counts the List’s windowed rows on the shown basis (B02b D2)', () => {
  // 8:00pm: the 6:00–7:00pm row is over, the 9:00pm row is not.
  const EVENING_NOW = 20 * 60
  const rows: WindowRow[] = [
    row({ id: 'early-evening-ended', time: '18:00', endTime: '19:00' }),
    row({ id: 'late-evening', time: '21:00', endTime: '23:00' }),
    row({ id: 'untimed', time: null, endTime: null }),
  ]
  const hidden = boardWindowRows(rows, { window: 'evening', day: TODAY, today: TODAY, nowMinutes: EVENING_NOW, hideEnded: true })
  assert.deepEqual(hidden.map((r) => r.id).sort(), ['late-evening', 'untimed'])
  // The Map's Apply passes the board's real toggle basis (no longer a
  // hard-coded hide), so on the shown basis the applied Map counts
  // exactly the rows the List's windowed headline counts.
  const shown = boardWindowRows(rows, { window: 'evening', day: TODAY, today: TODAY, nowMinutes: EVENING_NOW, hideEnded: false })
  assert.deepEqual(shown.map((r) => r.id).sort(), ['early-evening-ended', 'late-evening', 'untimed'])
})

test('the surfaces route through the shared truth — no inline copy survives (B02b D3)', () => {
  const eventList = readFileSync(new URL('../components/event-list.tsx', import.meta.url), 'utf8')
  assert.ok(eventList.includes('statedBoardTotal({ total, endedTotal }, hideEnded)'))
  assert.ok(!eventList.includes('total - endedTotal'))
  const mapView = readFileSync(new URL('../components/map-view.tsx', import.meta.url), 'utf8')
  assert.ok(mapView.includes('mapCountsWithEnded'))
  assert.ok(!mapView.includes('hideEnded: true'))
  const boardFeed = readFileSync(new URL('./board-feed.ts', import.meta.url), 'utf8')
  assert.ok(boardFeed.includes('return statedPinCounts(rows, span, today, nowMinutes)'))
  assert.ok(boardFeed.includes('return endedRowCount(rows, span, today, nowMinutes)'))
})

test('the "Show ended" key has exactly one storage owner per surface (B02b fix round)', () => {
  const occurrences = (src: string) => src.split("useBackState('board:showEnded'").length - 1
  const eventList = readFileSync(new URL('../components/event-list.tsx', import.meta.url), 'utf8')
  // The back-state hook exists exactly once in the list, inside the
  // uncontrolled wrapper; the exported component dispatches on the
  // controlled prop and the inner component takes the toggle as a
  // required prop. A controlled mount therefore runs no storage
  // writer on the key, so a Map → List remount cannot overwrite the
  // parent's persisted toggle with a dummy hook's mount value (the
  // first B02b shape's defect: Back restored the toggle off after
  // the UI had shown it on).
  assert.equal(occurrences(eventList), 1)
  assert.ok(eventList.includes('function EventListUncontrolled(props: EventListProps)'))
  assert.ok(eventList.indexOf("useBackState('board:showEnded'") > eventList.indexOf('function EventListUncontrolled'))
  assert.ok(eventList.includes('if (props.showEnded !== undefined)'))
  assert.ok(eventList.includes('function EventListInner('))

  // The board parent is the controlled owner: it holds the one hook
  // for its subtree and passes the toggle to both surfaces, so the
  // List and the Map state one basis (red note 7b wiring pin).
  const homeClient = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')
  assert.equal(occurrences(homeClient), 1)
  assert.ok(homeClient.includes('showEnded={showEnded}'))
  assert.ok(homeClient.includes('onShowEndedChange={setShowEnded}'))
  assert.ok(homeClient.includes('hideEnded={!showEnded}'))
})

test('P1-002: the headline and the Map pill state the rendered set, rail drop included', () => {
  // The windowed set the List counts, and the drop its first screenful
  // makes when a rail above already showed one of those rows: the
  // headline is the difference, by the construction EventList now
  // uses — boardWindowRows minus firstScreenDrop.
  const evening = boardWindowRows(ROWS, { window: 'evening', day: TODAY, today: TODAY, nowMinutes: NOW_MINUTES, hideEnded: true })
  assert.deepEqual(evening.map((r) => r.id).sort(), ['evening', 'untimed'])
  const drop = new Set(['evening'])
  assert.equal(evening.length - drop.size, 1)
  assert.deepEqual(pinCounts(evening.filter((r) => !drop.has(r.id))), { pinned: 1, total: 1, unpinned: 0 })

  // The wiring is pinned in source, like the B02b pins above: the
  // List subtracts its drop and reports it, the board parent carries
  // it to the Map, and the Map opens applied to the windowed scope
  // and leaves the dropped rows out of that scope's counts.
  const eventList = readFileSync(new URL('../components/event-list.tsx', import.meta.url), 'utf8')
  assert.ok(eventList.includes('const listedCount = rawListedCount - firstScreenDrop.size'))
  assert.ok(eventList.includes('onFirstScreenDrop?.('))
  const homeClient = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')
  assert.ok(homeClient.includes('onFirstScreenDrop={reportBoardDrop}'))
  assert.ok(homeClient.includes('dropIds={boardDropIds}'))
  const mapView = readFileSync(new URL('../components/map-view.tsx', import.meta.url), 'utf8')
  assert.ok(mapView.includes('const [windowApplied, setWindowApplied] = useState(true)'))
  assert.ok(mapView.includes('rows.filter((row) => !dropIds.includes(row.id))'))
})

test('P1-002 fix round 2: the span scope states the rendered set too — drop adjusted, membership-exact', () => {
  // The pill's span scope (Tomorrow, Weekend, 'all', 'hour' — every
  // state where mapWindowScope is null) states the feed's certified
  // counts; the headline subtracts the drop in those states too, so
  // the pill takes the same drop out of the certified counts.
  const certified = statedPinCounts(ROWS, SPAN, TODAY, NOW_MINUTES)
  assert.deepEqual(certified, { pinned: 3, total: 4, unpinned: 1 })

  // A dropped pinned row comes out of pinned and total; a dropped
  // unpinned row comes out of total and unpinned.
  assert.deepEqual(
    dropAdjustedPinCounts(certified, ROWS, ['evening'], SPAN, TODAY, NOW_MINUTES),
    { pinned: 2, total: 3, unpinned: 1 },
  )
  assert.deepEqual(
    dropAdjustedPinCounts(certified, ROWS, ['midday-unpinned'], SPAN, TODAY, NOW_MINUTES),
    { pinned: 3, total: 3, unpinned: 0 },
  )
  // The adjusted span total is the headline's own arithmetic: the
  // unwindowed stated total less the drop present in the set.
  assert.equal(
    dropAdjustedPinCounts(certified, ROWS, ['evening', 'midday-unpinned'], SPAN, TODAY, NOW_MINUTES).total,
    statedBoardTotal({ total: ROWS.length, endedTotal: 1 }) - 2,
  )

  // An ended dropped row is not in a hide-ended total to begin with,
  // so it subtracts nothing on that basis — and exactly one row on
  // the ended-shown basis, where it was counted.
  assert.deepEqual(
    dropAdjustedPinCounts(certified, ROWS, ['ended'], SPAN, TODAY, NOW_MINUTES),
    certified,
  )
  const certifiedShown = statedPinCounts(ROWS, SPAN, TODAY, NOW_MINUTES, false)
  assert.deepEqual(certifiedShown, { pinned: 4, total: 5, unpinned: 1 })
  assert.deepEqual(
    dropAdjustedPinCounts(certifiedShown, ROWS, ['ended'], SPAN, TODAY, NOW_MINUTES, false),
    { pinned: 3, total: 4, unpinned: 1 },
  )

  // A stale id — one the current scope's set does not contain —
  // subtracts nothing: it can never shrink a count (or hide a pin)
  // for a set it does not belong to. No drop at all is the counts
  // untouched.
  assert.deepEqual(
    dropAdjustedPinCounts(certified, ROWS, ['not-in-this-scope'], SPAN, TODAY, NOW_MINUTES),
    certified,
  )
  assert.deepEqual(dropAdjustedPinCounts(certified, ROWS, [], SPAN, TODAY, NOW_MINUTES), certified)
  assert.deepEqual(dropAdjustedPinCounts(certified, ROWS, undefined, SPAN, TODAY, NOW_MINUTES), certified)

  // A spanning span judges ended-ness on each row's own day: the
  // dropped row dated tomorrow is counted (its day has not ended),
  // so it subtracts, while today's ended row still does not.
  const spanning = { dateFrom: TODAY, dateTo: '2026-12-06' }
  const spanRows = [...ROWS, row({ id: 'tomorrow', date: '2026-12-05', time: '08:00', endTime: '09:00' })]
  const spanCertified = statedPinCounts(spanRows, spanning, TODAY, NOW_MINUTES)
  assert.deepEqual(
    dropAdjustedPinCounts(spanCertified, spanRows, ['tomorrow', 'ended'], spanning, TODAY, NOW_MINUTES),
    { pinned: spanCertified.pinned - 1, total: spanCertified.total - 1, unpinned: spanCertified.unpinned },
  )

  // The wiring is pinned in source: the Map adjusts its stated span
  // counts through the shared helper and filters its span pins the
  // same way; the board parent reads a drop only under the shape it
  // was reported for, and the List gates its drop report like its
  // count report.
  const mapView = readFileSync(new URL('../components/map-view.tsx', import.meta.url), 'utf8')
  assert.ok(mapView.includes('dropAdjustedPinCounts(feedScopeCounts, fetchedEvents, dropIds'))
  assert.ok(mapView.includes('fetchedEvents.filter((row) => !dropIds.includes(row.id))'))
  const homeClient = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')
  assert.ok(homeClient.includes('dropReport.shape === boardShapeKey ? dropReport.ids : []'))
  const eventList = readFileSync(new URL('../components/event-list.tsx', import.meta.url), 'utf8')
  assert.ok(eventList.includes("const dropReportKey = staleCity || staleQuery || countGated ? '' : dropKey"))
  assert.ok(eventList.includes('const dropGuardKey ='))
})

test('P1-002 fix round 3: the drop guard carries the parent window prop, so a promotion re-reports', () => {
  // Wiring pin only (the behaviour is React effect ordering across
  // EventList and its parent, which this lib test cannot execute):
  // the guard must contain the timeWindow PROP alongside
  // effectiveWindow. After an unpinned promotion the prop changes
  // ('now' -> the promoted window) while effectiveWindow stays at
  // the promoted value, so this segment is the only guard input
  // that changes on the promotion re-render — it is what makes
  // EventList re-report its drop, stamped with the promoted shape,
  // instead of the pre-promotion report being retired for good.
  const eventList = readFileSync(new URL('../components/event-list.tsx', import.meta.url), 'utf8')
  assert.ok(eventList.includes('${timeWindow}|${effectiveWindow}'))
  assert.ok(eventList.includes('const dropGuardKey ='))
})

test('P1-002 fix round 4: the first-screenful drop is drawn in the collapsed preview too', () => {
  // Wiring pin only, stated plainly like the round-3 pin: the drop
  // computation is a render-time derivation inside EventList, which
  // this lib test cannot execute — the behavioural proof is the rig
  // retest (quiet board, collapsed: headline and the "See all N"
  // label state the rows expansion delivers). What this pin locks
  // is the round-4 mechanism: firstScreenDrop must NOT be carved out
  // in preview mode. Rounds 1–3 returned the empty drop whenever
  // previewLimit was set, so the collapsed headline stated the
  // un-dropped total (8 on the quiet Hobart board) while the
  // preview's own rows — and expansion — delivered only the
  // non-dropped remainder (2). With the carve-out gone, the same
  // drop feeds listedCount, the drop report to the Map, and the
  // *Shown groups in both modes, so the collapsed headline, the
  // expanded headline and the Map pill state one set.
  const eventList = readFileSync(new URL('../components/event-list.tsx', import.meta.url), 'utf8')
  assert.ok(!eventList.includes('previewLimit != null || railSkip.size === 0'))
  assert.ok(eventList.includes('if (railSkip.size === 0) return NO_FIRST_SCREEN_DROP'))
  assert.ok(eventList.includes('const listedCount = rawListedCount - firstScreenDrop.size'))
})

test('the Map labels its wider scope only when a window actually narrows the List', () => {
  assert.deepEqual(mapWindowScope({ window: 'now', day: TODAY, today: TODAY, spanning: false }), { window: 'now', label: 'from now' })
  assert.deepEqual(mapWindowScope({ window: 'evening', day: TODAY, today: TODAY, spanning: false }), { window: 'evening', label: 'tonight' })
  assert.equal(mapWindowScope({ window: 'all', day: TODAY, today: TODAY, spanning: false }), null)
  assert.equal(mapWindowScope({ window: 'now', day: TODAY, today: TODAY, spanning: true }), null)
  assert.equal(mapWindowScope({ window: 'now', day: '2026-12-05', today: TODAY, spanning: false }), null)
})
