import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cosWhen } from './cos-event'

test('an all-day City of Sydney listing gets no synthetic 23:59 finish', () => {
  // The all-day encoding used to stamp endTime '23:59' on listings that
  // state no end clock; downstream that read as a published 11:59pm
  // finish. All-day listings now carry no end time at all.
  const when = cosWhen({
    upcomingDateStart: '2026-12-05T00:00:00+11:00',
    upcomingDateEnd: '2026-12-05T23:59:59+11:00',
    isUpcomingAllDayEvent: true,
  })
  assert.equal(when.date, '2026-12-05')
  assert.equal(when.time, '00:00')
  assert.equal(when.endDate, null)
  assert.equal(when.endTime, null)
})

test('a timed City of Sydney listing keeps the end the source published', () => {
  const when = cosWhen({
    upcomingDateStart: '2026-12-05T20:00:00+11:00',
    upcomingDateEnd: '2026-12-05T22:30:00+11:00',
    isUpcomingAllDayEvent: false,
  })
  assert.equal(when.date, '2026-12-05')
  assert.equal(when.time, '20:00')
  assert.equal(when.endTime, '22:30')
})
