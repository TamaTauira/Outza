import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { FilterState } from '@/components/filter-panel'
import {
  EMPTY_BOARD_FILTERS,
  filtersEqual,
  isDefaultFilters,
  parseGuestBoard,
  restoredSummary,
} from '@/lib/board-restore'

const filters = (p: Partial<FilterState> = {}): FilterState => ({ ...EMPTY_BOARD_FILTERS, ...p })

test('a stored guest record round-trips through parse', () => {
  const memory = { filters: filters({ categories: ['Music'], category: 'Music', datePreset: 'weekend', dateFrom: '2026-12-05', dateTo: '2026-12-06', isFree: true }) }
  assert.deepEqual(parseGuestBoard(JSON.stringify(memory)), memory)
})

test('junk in the device store is no memory at all', () => {
  assert.equal(parseGuestBoard(null), null)
  assert.equal(parseGuestBoard(''), null)
  assert.equal(parseGuestBoard('not json'), null)
  assert.equal(parseGuestBoard('{}'), null)
  assert.equal(parseGuestBoard('{"filters":42}'), null)
  assert.equal(parseGuestBoard('[]'), null)
})

test('a partial record is sanitised field by field, never trusted whole', () => {
  const parsed = parseGuestBoard('{"filters":{"categories":"Music","isFree":"yes","suburb":7,"datePreset":"weekend"}}')
  assert.deepEqual(parsed, { filters: filters({ datePreset: 'weekend' }) })
})

test('the resting state is the default; any single pick is not', () => {
  assert.equal(isDefaultFilters(filters()), true)
  assert.equal(isDefaultFilters(filters({ isFree: true })), false)
  assert.equal(isDefaultFilters(filters({ suburb: 'Surry Hills' })), false)
  assert.equal(isDefaultFilters(filters({ categories: ['Music'] })), false)
  assert.equal(isDefaultFilters(filters({ datePreset: 'weekend', dateFrom: '2026-12-05', dateTo: '2026-12-06' })), false)
})

test('filter equality is field-by-field, list order included', () => {
  assert.equal(filtersEqual(filters({ categories: ['Music', 'Family'] }), filters({ categories: ['Music', 'Family'] })), true)
  assert.equal(filtersEqual(filters({ categories: ['Music', 'Family'] }), filters({ categories: ['Family', 'Music'] })), false)
  assert.equal(filtersEqual(filters(), filters({ category: 'Music' })), false)
})

test('the restore summary speaks in the board\u2019s own words, weekend first', () => {
  assert.deepEqual(restoredSummary(filters()), [])
  assert.deepEqual(
    restoredSummary(filters({ datePreset: 'weekend', dateFrom: '2026-12-05', dateTo: '2026-12-06' })),
    ['This weekend'],
  )
  assert.deepEqual(restoredSummary(filters({ dateFrom: '2026-12-12', dateTo: '2026-12-12' })), ['Custom dates'])
  assert.deepEqual(restoredSummary(filters({ categories: ['Music'], suburb: 'Newtown', isFree: true })), ['Music', 'Newtown', 'Free'])
  assert.deepEqual(restoredSummary(filters({ category: 'Family' })), ['Family'])
  assert.deepEqual(restoredSummary(filters({ categories: ['Music', 'Family', 'Arts & Culture', 'Nightlife'] })), ['Music, Family +2 more'])
  assert.deepEqual(restoredSummary(filters({ isLGBTI: true })), ['LGBTIQ+'])
})
