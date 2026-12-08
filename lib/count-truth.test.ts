import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { boardEndedCount, boardMapCounts } from './board-feed'
import { boardWindowRows, endedRowCount, mapWindowScope, pinCounts, statedBoardTotal, statedPinCounts, type WindowRow } from './count-truth'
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
  assert.ok(homeClient.includes('onFirstScreenDrop={setBoardDropIds}'))
  assert.ok(homeClient.includes('dropIds={boardDropIds}'))
  const mapView = readFileSync(new URL('../components/map-view.tsx', import.meta.url), 'utf8')
  assert.ok(mapView.includes('const [windowApplied, setWindowApplied] = useState(true)'))
  assert.ok(mapView.includes('rows.filter((row) => !dropIds.includes(row.id))'))
})

test('the Map labels its wider scope only when a window actually narrows the List', () => {
  assert.deepEqual(mapWindowScope({ window: 'now', day: TODAY, today: TODAY, spanning: false }), { window: 'now', label: 'from now' })
  assert.deepEqual(mapWindowScope({ window: 'evening', day: TODAY, today: TODAY, spanning: false }), { window: 'evening', label: 'tonight' })
  assert.equal(mapWindowScope({ window: 'all', day: TODAY, today: TODAY, spanning: false }), null)
  assert.equal(mapWindowScope({ window: 'now', day: TODAY, today: TODAY, spanning: true }), null)
  assert.equal(mapWindowScope({ window: 'now', day: '2026-12-05', today: TODAY, spanning: false }), null)
})
