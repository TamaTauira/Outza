import assert from 'node:assert/strict'
import test from 'node:test'
import { anySavedTomorrow } from './reminder-due'
import type { SavedRow } from './home-personal'

// P6 (H6 placement): the banner's home escalation fires on exactly
// one fact — a saved event STARTS tomorrow, so its day-before
// reminder falls due today and cannot be sent to an unconfirmed
// address. The judgement is lib/daypart's, in the event's own city:
// these pins fix "now" at midnight starting Friday 4 Dec 2026 in
// Sydney (2026-12-03T13:00:00Z) and vary the saved rows.

const NOW = new Date('2026-12-03T13:00:00Z')

const row = (over: Partial<SavedRow>): SavedRow => ({
  eventId: 'evt-1',
  title: 'Gig',
  date: '2026-12-05',
  time: '19:00',
  venueName: 'The Hall',
  status: 'SCHEDULED',
  duplicateOfId: null,
  city: 'Sydney',
  endDate: null,
  endTime: null,
  allDay: false,
  startsAt: null,
  endsAt: null,
  ...over,
})

test('a saved event starting tomorrow makes the reminder due', () => {
  assert.equal(anySavedTomorrow([row({})], NOW), true)
  assert.equal(anySavedTomorrow([row({ time: '09:00' })], NOW), true, 'a morning start is still tomorrow')
  assert.equal(anySavedTomorrow([row({ time: null })], NOW), true, 'an untimed listing tomorrow counts')
})

test('a saved event today (or none) does not', () => {
  assert.equal(anySavedTomorrow([row({ date: '2026-12-04' })], NOW), false)
  assert.equal(anySavedTomorrow([], NOW), false)
})

test('a run that started today and ends tomorrow is not a tomorrow start', () => {
  // Its day-before reminder fell due before it started; the
  // escalation is for starts, not spans.
  assert.equal(anySavedTomorrow([row({ date: '2026-12-04', endDate: '2026-12-05', time: '10:00' })], NOW), false)
})

test('unspeakable rows never make the reminder due', () => {
  assert.equal(anySavedTomorrow([row({ status: 'CANCELLED' })], NOW), false)
  assert.equal(anySavedTomorrow([row({ status: 'POSTPONED' })], NOW), false)
  assert.equal(anySavedTomorrow([row({ duplicateOfId: 'evt-orig' })], NOW), false)
})

test('one due row among many is enough', () => {
  assert.equal(anySavedTomorrow([row({ date: '2026-12-04' }), row({ eventId: 'evt-2' })], NOW), true)
})
