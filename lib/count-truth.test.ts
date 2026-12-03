import assert from 'node:assert/strict'
import test from 'node:test'
import { boardEndedCount, boardMapCounts } from './board-feed'
import { boardWindowRows, mapWindowScope, pinCounts, statedBoardTotal, type WindowRow } from './count-truth'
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

  // The List's unwindowed headline (EventList: total - endedTotal).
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

test('the Map labels its wider scope only when a window actually narrows the List', () => {
  assert.deepEqual(mapWindowScope({ window: 'now', day: TODAY, today: TODAY, spanning: false }), { window: 'now', label: 'from now' })
  assert.deepEqual(mapWindowScope({ window: 'evening', day: TODAY, today: TODAY, spanning: false }), { window: 'evening', label: 'tonight' })
  assert.equal(mapWindowScope({ window: 'all', day: TODAY, today: TODAY, spanning: false }), null)
  assert.equal(mapWindowScope({ window: 'now', day: TODAY, today: TODAY, spanning: true }), null)
  assert.equal(mapWindowScope({ window: 'now', day: '2026-12-05', today: TODAY, spanning: false }), null)
})
