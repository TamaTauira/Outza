import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localFeedSaveId, localToBoard, parseLocalSaveId, type LocalOccurrence } from './local-shared'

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
