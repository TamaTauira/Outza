import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventMove, movedNoticeKind } from './event-move'

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`)

test('a date change is a move carrying old and new days', () => {
  const move = eventMove({ date: day('2026-12-14'), time: '19:00' }, { date: day('2026-12-16'), time: '19:00' })
  assert.ok(move)
  assert.equal(move.dayChanged, true)
  assert.equal(move.timeChanged, false)
  assert.equal(move.oldDate.toISOString().slice(0, 10), '2026-12-14')
  assert.equal(move.newDate.toISOString().slice(0, 10), '2026-12-16')
  assert.equal(move.newTime, '19:00')
})

test('a time-only change is a move and carries the new time', () => {
  const move = eventMove({ date: day('2026-12-14'), time: '19:00' }, { date: day('2026-12-14'), time: '20:30' })
  assert.ok(move)
  assert.equal(move.dayChanged, false)
  assert.equal(move.timeChanged, true)
  assert.equal(move.oldTime, '19:00')
  assert.equal(move.newTime, '20:30')
})

test('an edit that leaves day and time untouched is not a move', () => {
  // The description-only negative control: the caller passes the same
  // date/time before and after, so no watcher mail may be attempted.
  assert.equal(eventMove({ date: day('2026-12-14'), time: '19:00' }, { date: day('2026-12-14'), time: '19:00' }), null)
  assert.equal(eventMove({ date: day('2026-12-14'), time: null }, { date: day('2026-12-14'), time: null }), null)
})

test('setting a start time where there was none is a move', () => {
  const move = eventMove({ date: day('2026-12-14'), time: null }, { date: day('2026-12-14'), time: '18:00' })
  assert.ok(move)
  assert.equal(move.timeChanged, true)
  assert.equal(move.oldTime, null)
  assert.equal(move.newTime, '18:00')
})

test('moving to an earlier day is still a move', () => {
  const move = eventMove({ date: day('2026-12-16'), time: '19:00' }, { date: day('2026-12-14'), time: '19:00' })
  assert.ok(move)
  assert.equal(move.dayChanged, true)
})

test('an unknown previous day or time cannot invent a move', () => {
  assert.equal(eventMove({}, { date: day('2026-12-14'), time: '19:00' }), null)
  assert.equal(eventMove({ date: null, time: null }, { date: day('2026-12-14'), time: null }), null)
})

test('the notice kind names the target, so the same move dedupes and a new move does not', () => {
  const first = eventMove({ date: day('2026-12-14'), time: '19:00' }, { date: day('2026-12-16'), time: '19:00' })
  const retry = eventMove({ date: day('2026-12-14'), time: '19:00' }, { date: day('2026-12-16'), time: '19:00' })
  const secondMove = eventMove({ date: day('2026-12-16'), time: '19:00' }, { date: day('2026-12-18'), time: '19:00' })
  const timeMove = eventMove({ date: day('2026-12-16'), time: '19:00' }, { date: day('2026-12-16'), time: '20:30' })
  assert.ok(first && retry && secondMove && timeMove)
  assert.equal(movedNoticeKind(first), 'LISTING_MOVED_2026-12-16_19:00')
  assert.equal(movedNoticeKind(retry), movedNoticeKind(first))
  assert.notEqual(movedNoticeKind(secondMove), movedNoticeKind(first))
  assert.notEqual(movedNoticeKind(timeMove), movedNoticeKind(first))
})

test('the notice kind marks a timeless target as all-day', () => {
  const move = eventMove({ date: day('2026-12-14'), time: null }, { date: day('2026-12-16'), time: null })
  assert.ok(move)
  assert.equal(movedNoticeKind(move), 'LISTING_MOVED_2026-12-16_all-day')
})
