import assert from 'node:assert/strict'
import test from 'node:test'
import { digestDue, sydneyWeekday } from './digest-schedule'

// Sydney is UTC+11 in December (AEDT). 2026-12-03 is a Thursday;
// 2026-12-02T21:30Z is 08:30 on Thursday 3 Dec in Sydney.
const THU_SYDNEY = new Date('2026-12-02T21:30:00Z')
const FRI_SYDNEY = new Date('2026-12-03T21:30:00Z')
const WED_SYDNEY = new Date('2026-12-01T21:30:00Z')

test('sydneyWeekday reads the Sydney calendar, not UTC', () => {
  assert.equal(sydneyWeekday(THU_SYDNEY), 'Thursday')
  assert.equal(sydneyWeekday(FRI_SYDNEY), 'Friday')
  assert.equal(sydneyWeekday(WED_SYDNEY), 'Wednesday')
})

test('a weekly subscriber who has never been sent is due on a Thursday', () => {
  assert.equal(digestDue('weekly', null, THU_SYDNEY), true)
})

test('a weekly subscriber is not due on any other weekday', () => {
  assert.equal(digestDue('weekly', null, WED_SYDNEY), false)
  assert.equal(digestDue('weekly', null, FRI_SYDNEY), false)
})

test('the Thursday anchor cannot double-send inside the weekly interval', () => {
  // Sent Wednesday (legacy cadence): the very next day is a Thursday but
  // only 1 day has elapsed, so the send waits for the following Thursday.
  const sentWed = new Date('2026-12-01T21:30:00Z')
  assert.equal(digestDue('weekly', sentWed, THU_SYDNEY), false)
  const nextThu = new Date('2026-12-09T21:30:00Z')
  assert.equal(digestDue('weekly', sentWed, nextThu), true)
})

test('a weekly subscriber sent last Thursday is due this Thursday', () => {
  const lastThu = new Date('2026-11-25T21:30:00Z')
  assert.equal(digestDue('weekly', lastThu, THU_SYDNEY), true)
})

test('daily and monthly keep their elapsed-time cadence on any weekday', () => {
  const twoDaysAgo = new Date(FRI_SYDNEY.getTime() - 2 * 86400e3)
  assert.equal(digestDue('daily', twoDaysAgo, FRI_SYDNEY), true)
  const anHourAgo = new Date(FRI_SYDNEY.getTime() - 3600e3)
  assert.equal(digestDue('daily', anHourAgo, FRI_SYDNEY), false)
  const fortyDaysAgo = new Date(FRI_SYDNEY.getTime() - 40 * 86400e3)
  assert.equal(digestDue('monthly', fortyDaysAgo, FRI_SYDNEY), true)
  assert.equal(digestDue('monthly', twoDaysAgo, FRI_SYDNEY), false)
})

test('an unknown frequency falls back to the weekly Thursday rule', () => {
  assert.equal(digestDue('fortnightly', null, THU_SYDNEY), true)
  assert.equal(digestDue('fortnightly', null, FRI_SYDNEY), false)
  assert.equal(digestDue(null, null, THU_SYDNEY), true)
})
