import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localFeedSaveId, localToBoard, parseLocalSaveId, seriesSchedule, type LocalOccurrence } from './local-shared'

const full: LocalOccurrence = {
  id: 'abc',
  title: 'Sunday garage sale',
  category: 'GARAGE',
  description: 'word '.repeat(200),
  address: '12 King St',
  suburb: 'Newtown',
  city: 'Sydney',
  startTime: '09:00',
  endTime: '13:00',
  priceNote: 'Free entry',
  date: '2026-11-01',
  schedule: 'One-off',
}

test('maps a full listing and caps the description at 400 characters', () => {
  const board = localToBoard(full)
  assert.equal(board.description.length, 400)
  assert.equal(board.description, full.description!.slice(0, 400))
  assert.equal(board.time, '09:00')
  assert.equal(board.endTime, '13:00')
  assert.equal(board.venueName, '12 King St')
  assert.equal(board.category, 'Garage sale')
  assert.equal(board.isFree, true)
  assert.equal(board.price, 'Free entry')
  assert.equal(board.city, 'Sydney')
})

test('a known section label wins over the stored bucket short name', () => {
  assert.equal(localToBoard({ ...full, sectionLabel: 'Pop-up' }).category, 'Pop-up')
  assert.equal(localToBoard({ ...full, sectionLabel: null }).category, 'Garage sale')
  assert.equal(localToBoard(full).category, 'Garage sale')
})

test('a missing or null description degrades to an empty string', () => {
  const rest: LocalOccurrence = { ...full, description: undefined }
  assert.equal(localToBoard(rest).description, '')
  assert.equal(localToBoard({ ...full, description: null }).description, '')
})

test('the shaped /api/local feed item does not throw', () => {
  const item = {
    city: 'Sydney',
    date: '2026-11-01',
    href: '/local/market',
    id: 'abc',
    isFree: true,
    kind: 'local',
    price: null,
    section: 'markets',
    suburb: 'Newtown',
    time: '09:00',
    title: 'Market',
  }
  const board = localToBoard(item as unknown as LocalOccurrence)
  assert.equal(board.description, '')
  assert.equal(board.title, 'Market')
  assert.equal(board.id, 'local-abc-2026-11-01')
  assert.equal(board.id, localFeedSaveId({ id: 'abc', date: '2026-11-01', kind: 'local' }))
})

test('a local find saves under the dated listing id, and a community row keeps the event id', () => {
  assert.equal(localFeedSaveId({ id: 'cmwc19', date: '2026-11-28', kind: 'local' }), 'local-cmwc19-2026-11-28')
  assert.equal(localFeedSaveId({ id: 'evt1', date: '2026-11-28', kind: 'community' }), 'evt1')
  assert.deepEqual(parseLocalSaveId('local-cmwc19-2026-11-28'), { listingId: 'cmwc19', date: '2026-11-28' })
  assert.equal(parseLocalSaveId('evt1'), null)
})

const none = { startDate: '2026-12-05', endDate: null, recurrence: 'NONE', recurUntil: null, category: 'MARKET' }

test('a stored recurrence always wins over series dates', () => {
  assert.deepEqual(seriesSchedule({ ...none, recurrence: 'WEEKLY' }, []), { schedule: 'Every Saturday', recurring: true })
  assert.deepEqual(seriesSchedule({ ...none, recurrence: 'FORTNIGHTLY' }, []), { schedule: 'Every second Saturday', recurring: true })
  assert.deepEqual(seriesSchedule({ ...none, recurrence: 'MONTHLY_NTH' }, []), { schedule: 'First Saturday of the month', recurring: true })
})

test('a weekly imported series reads Every Saturday, not One-off', () => {
  const dates = ['2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26']
  assert.deepEqual(seriesSchedule(none, dates), { schedule: 'Every Saturday', recurring: true })
  // The middle row of the run reads the same.
  assert.deepEqual(seriesSchedule({ ...none, startDate: '2026-12-19' }, dates), { schedule: 'Every Saturday', recurring: true })
})

test('a fortnightly imported series reads Every second Saturday', () => {
  assert.deepEqual(seriesSchedule(none, ['2026-12-05', '2026-12-19', '2027-01-02']), { schedule: 'Every second Saturday', recurring: true })
})

test('a monthly nth-weekday series reads the monthly label', () => {
  const firstSundays = { startDate: '2026-12-06', endDate: null, recurrence: 'NONE', recurUntil: null, category: 'MARKET' }
  assert.deepEqual(seriesSchedule(firstSundays, ['2026-12-06', '2027-01-03', '2027-02-07']), { schedule: 'First Sunday of the month', recurring: true })
})

test('genuine one-offs keep One-off', () => {
  assert.deepEqual(seriesSchedule(none, []), { schedule: 'One-off', recurring: false })
  assert.deepEqual(seriesSchedule(none, ['2026-12-05']), { schedule: 'One-off', recurring: false })
  // A pair seven days apart is not yet a weekly series.
  assert.deepEqual(seriesSchedule(none, ['2026-12-05', '2026-12-12']), { schedule: 'One-off', recurring: false })
  // Irregular and seasonal spacings are not a recurrence.
  assert.deepEqual(seriesSchedule(none, ['2026-12-05', '2026-12-12', '2026-12-21']), { schedule: 'One-off', recurring: false })
  assert.deepEqual(seriesSchedule(none, ['2026-12-05', '2027-03-06', '2027-06-05']), { schedule: 'One-off', recurring: false })
})

test('a multi-day span keeps its span label even in a spaced series', () => {
  const span = { startDate: '2026-12-05', endDate: '2026-12-07', recurrence: 'NONE', recurUntil: null, category: 'GARAGE' }
  assert.deepEqual(seriesSchedule(span, ['2026-12-05', '2026-12-12', '2026-12-19']), { schedule: '3-day sale', recurring: false })
})
