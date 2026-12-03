import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectiveRecurrence, localFeedSaveId, localToBoard, parseLocalSaveId, recurrenceLabel, recurrenceLabelForSeries, type LocalOccurrence, type RecurringShape } from './local-shared'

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

// ---------- recurrence label derivation (FB4) ----------
// Saturdays: 2026-11-28, 2026-12-05, 2026-12-12, 2026-12-19, 2026-12-26.
const oneOff = (startDate: string): RecurringShape => ({ startDate, endDate: null, recurrence: 'NONE', recurUntil: null, category: 'MARKET' })

test('a stored recurrence labels from its own shape, series dates or not', () => {
  const weekly: RecurringShape = { startDate: '2026-12-05', endDate: null, recurrence: 'WEEKLY', recurUntil: '2026-12-26', category: 'MARKET' }
  assert.equal(recurrenceLabelForSeries(weekly, []), 'Every Saturday')
  assert.equal(effectiveRecurrence(weekly, []), 'WEEKLY')
  const fortnightly: RecurringShape = { ...weekly, recurrence: 'FORTNIGHTLY' }
  assert.equal(recurrenceLabelForSeries(fortnightly, []), 'Every second Saturday')
  const monthly: RecurringShape = { ...weekly, recurrence: 'MONTHLY_NTH' }
  assert.equal(recurrenceLabelForSeries(monthly, []), 'First Saturday of the month')
})

test('a weekly series filed as separate one-off rows labels as weekly', () => {
  const dates = ['2026-11-28', '2026-12-05', '2026-12-12', '2026-12-19']
  assert.equal(recurrenceLabelForSeries(oneOff('2026-12-05'), dates), 'Every Saturday')
  assert.equal(effectiveRecurrence(oneOff('2026-12-12'), dates), 'WEEKLY')
  // The label is anchored at the run's first date, so a mid-run row reads the same.
  assert.equal(recurrenceLabelForSeries(oneOff('2026-12-19'), dates), 'Every Saturday')
})

test('two Saturdays a week apart are not yet a weekly series', () => {
  assert.equal(recurrenceLabelForSeries(oneOff('2026-12-05'), ['2026-12-05', '2026-12-12']), 'One-off')
  assert.equal(effectiveRecurrence(oneOff('2026-12-05'), ['2026-12-05', '2026-12-12']), 'NONE')
})

test('a gap breaks the weekly chain instead of inventing a series', () => {
  const dates = ['2026-12-05', '2026-12-12', '2026-12-26']
  assert.equal(recurrenceLabelForSeries(oneOff('2026-12-05'), dates), 'One-off')
  assert.equal(recurrenceLabelForSeries(oneOff('2026-12-26'), dates), 'One-off')
})

test('a fortnightly series filed as one-off rows labels as fortnightly', () => {
  const dates = ['2026-12-05', '2026-12-19', '2027-01-02']
  assert.equal(recurrenceLabelForSeries(oneOff('2026-12-19'), dates), 'Every second Saturday')
  assert.equal(effectiveRecurrence(oneOff('2026-12-05'), dates), 'FORTNIGHTLY')
})

test('a monthly nth-weekday series filed as one-off rows labels as monthly', () => {
  // First Saturdays: 5 Dec 2026, 2 Jan 2027, 6 Feb 2027.
  const dates = ['2026-12-05', '2027-01-02', '2027-02-06']
  assert.equal(recurrenceLabelForSeries(oneOff('2027-01-02'), dates), 'First Saturday of the month')
  assert.equal(effectiveRecurrence(oneOff('2026-12-05'), dates), 'MONTHLY_NTH')
})

test('a multi-day span keeps its span label even inside a weekly series', () => {
  const span: RecurringShape = { startDate: '2026-12-05', endDate: '2026-12-07', recurrence: 'NONE', recurUntil: null, category: 'MARKET' }
  const dates = ['2026-11-28', '2026-12-05', '2026-12-12', '2026-12-19']
  assert.equal(recurrenceLabelForSeries(span, dates), '3-day event')
  assert.equal(recurrenceLabel(span), '3-day event')
})

test('a genuine one-off stays one-off', () => {
  assert.equal(recurrenceLabelForSeries(oneOff('2026-12-05'), ['2026-12-05']), 'One-off')
  assert.equal(recurrenceLabelForSeries(oneOff('2026-12-05'), []), 'One-off')
})

test('a local find saves under the dated listing id, and a community row keeps the event id', () => {
  assert.equal(localFeedSaveId({ id: 'cmwc19', date: '2026-11-28', kind: 'local' }), 'local-cmwc19-2026-11-28')
  assert.equal(localFeedSaveId({ id: 'evt1', date: '2026-11-28', kind: 'community' }), 'evt1')
  assert.deepEqual(parseLocalSaveId('local-cmwc19-2026-11-28'), { listingId: 'cmwc19', date: '2026-11-28' })
  assert.equal(parseLocalSaveId('evt1'), null)
})
