import assert from 'node:assert/strict'
import { test } from 'node:test'
import { daypartPhraseFor, relativeWhen } from './daypart'

const TODAY = '2026-12-03'
const at = (startMin: number | null, nowMin: number, extra: Partial<Parameters<typeof daypartPhraseFor>[0]> = {}) =>
  daypartPhraseFor({ startKey: TODAY, startMin, endMin: null, todayKey: TODAY, nowMin, ...extra })

test('same-day boundaries: 11:59 is morning, 12:00 is afternoon, 16:59 is afternoon, 17:00 is tonight', () => {
  const morning = 9 * 60
  assert.equal(at(11 * 60 + 59, morning), 'this morning')
  assert.equal(at(12 * 60, morning), 'this afternoon')
  assert.equal(at(16 * 60 + 59, morning), 'this afternoon')
  assert.equal(at(17 * 60, morning), 'tonight')
  // The warehouse fault itself: a 2:00pm start, read at 9:00am.
  assert.equal(at(14 * 60, morning), 'this afternoon')
})

test('same-day untimed listings say today; a started one says on now; a finished one falls back to its daypart', () => {
  assert.equal(at(null, 9 * 60), 'today')
  // 2:00pm–5:00pm, read at 3:00pm: on now.
  assert.equal(at(14 * 60, 15 * 60, { endMin: 17 * 60 }), 'on now')
  // 2:00pm–2:30pm, read at 3:00pm: over, so the daypart speaks.
  assert.equal(at(14 * 60, 15 * 60, { endMin: 14 * 60 + 30 }), 'this afternoon')
  // No known finish: the board's three-hour rule decides "over" —
  // at exactly three hours it is still on, matching scheduleFinished.
  assert.equal(at(9 * 60, 11 * 60, { endMin: null }), 'on now')
  assert.equal(at(9 * 60, 12 * 60, { endMin: null }), 'on now')
  assert.equal(at(9 * 60, 12 * 60 + 30, { endMin: null }), 'this morning')
  // An untimed start with no finish, begun yesterday, proves nothing.
  assert.equal(
    daypartPhraseFor({ startKey: '2026-12-02', startMin: null, endMin: null, todayKey: TODAY, nowMin: 10 * 60 }),
    null,
  )
})

test('tomorrow carries the same clock as a qualifier', () => {
  const today = { startKey: '2026-12-04', todayKey: TODAY, nowMin: 9 * 60 }
  assert.equal(daypartPhraseFor({ ...today, startMin: 11 * 60 + 59, endMin: null }), 'tomorrow morning')
  assert.equal(daypartPhraseFor({ ...today, startMin: 12 * 60, endMin: null }), 'tomorrow afternoon')
  assert.equal(daypartPhraseFor({ ...today, startMin: 16 * 60 + 59, endMin: null }), 'tomorrow afternoon')
  assert.equal(daypartPhraseFor({ ...today, startMin: 17 * 60, endMin: null }), 'tomorrow night')
  assert.equal(daypartPhraseFor({ ...today, startMin: null, endMin: null }), 'tomorrow')
})

test('midnight crossover: late tonight is still tonight; just after midnight the same start is on now', () => {
  // 11:59pm, a gig that started at midnight this morning and runs to 2:00am.
  assert.equal(at(0, 23 * 60 + 59, { endMin: 26 * 60 }), 'on now')
  // 12:01am the next day: yesterday's 11:00pm start, over at 1:00am, is on now.
  assert.equal(
    daypartPhraseFor({ startKey: TODAY, startMin: 23 * 60, endMin: 25 * 60, todayKey: '2026-12-04', nowMin: 1 }),
    'on now',
  )
  // And a start later that new day is read against the new day.
  assert.equal(
    daypartPhraseFor({ startKey: '2026-12-04', startMin: 9 * 60, endMin: null, todayKey: '2026-12-04', nowMin: 1 }),
    'this morning',
  )
})

test('a multi-day run underway says on now; a finished run and anything further out stay silent', () => {
  // Started yesterday 8:00am, finishes today 5:00pm (2460 from its own midnight), read at 10:00am.
  assert.equal(
    daypartPhraseFor({ startKey: '2026-12-02', startMin: 8 * 60, endMin: 1440 + 17 * 60, todayKey: TODAY, nowMin: 10 * 60 }),
    'on now',
  )
  // Started 1 Dec, finished today 10:00am, read at 3:00pm: over — no phrase.
  assert.equal(
    daypartPhraseFor({ startKey: '2026-12-01', startMin: 8 * 60, endMin: 2 * 1440 + 10 * 60, todayKey: TODAY, nowMin: 15 * 60 }),
    null,
  )
  // Yesterday's finished gig: no phrase.
  assert.equal(
    daypartPhraseFor({ startKey: '2026-12-02', startMin: 20 * 60, endMin: 23 * 60, todayKey: TODAY, nowMin: 9 * 60 }),
    null,
  )
  // Two days out: the caller's date wording keeps the floor.
  assert.equal(
    daypartPhraseFor({ startKey: '2026-12-05', startMin: 19 * 60, endMin: null, todayKey: TODAY, nowMin: 9 * 60 }),
    null,
  )
})

test('relativeWhen reads the phrase in the event city timezone', () => {
  // 9:00am in Sydney on 3 Dec (22:00 UTC the night before): a 2:00pm
  // Sydney start is this afternoon — the original fault, end to end.
  const morningSydney = new Date('2026-12-02T22:00:00Z')
  assert.equal(
    relativeWhen({ date: '2026-12-03', time: '14:00', endTime: '17:00', city: 'Sydney' }, morningSydney),
    'this afternoon',
  )
  // 4:00pm Sydney: the same sale is on now.
  assert.equal(
    relativeWhen({ date: '2026-12-03', time: '14:00', endTime: '17:00', city: 'Sydney' }, new Date('2026-12-03T05:00:00Z')),
    'on now',
  )
  // Perth runs three hours behind Sydney in December: at 12:00 AWST an
  // 11:30 Perth start is under way. Read on Sydney's clock (15:00) the
  // same listing would already count as finished — the phrase must
  // come from Perth.
  assert.equal(
    relativeWhen({ date: '2026-12-03', time: '11:30', city: 'Perth' }, new Date('2026-12-03T04:00:00Z')),
    'on now',
  )
  // Untimed today and tomorrow read plainly.
  assert.equal(relativeWhen({ date: '2026-12-03', time: null, city: 'Sydney' }, morningSydney), 'today')
  assert.equal(relativeWhen({ date: '2026-12-04', time: '19:00', city: 'Sydney' }, morningSydney), 'tomorrow night')
  assert.equal(relativeWhen({ date: '2026-12-06', time: '19:00', city: 'Sydney' }, morningSydney), null)
})

test('relativeWhen carries a multi-day run as on now for its whole span', () => {
  // The warehouse shape, generalised: a run filed as one row, 9:00am on
  // the first day to 5:00pm on the last. resolveSchedule leaves the end
  // as the last day's clock; relativeWhen must still read the span.
  const run = { date: '2026-12-03', time: '09:00', endDate: '2026-12-05', endTime: '17:00', city: 'Sydney' }
  // First day, 6:00pm: underway (a first-day-clock reading would call
  // it finished and fall back to "this morning").
  assert.equal(relativeWhen(run, new Date('2026-12-03T07:00:00Z')), 'on now')
  // Middle day, 10:00am: still underway.
  assert.equal(relativeWhen(run, new Date('2026-12-03T23:00:00Z')), 'on now')
  // Last day after the 5:00pm finish: silent.
  assert.equal(relativeWhen(run, new Date('2026-12-05T07:00:00Z')), null)
  // The same span with no end clock at all runs to the end of its last
  // day, the codebase's own fallback for a missing finish.
  const noEnd = { date: '2026-12-03', time: '09:00', endDate: '2026-12-05', endTime: null, city: 'Sydney' }
  assert.equal(relativeWhen(noEnd, new Date('2026-12-03T04:00:00Z')), 'on now')
  assert.equal(relativeWhen(noEnd, new Date('2026-12-03T23:00:00Z')), 'on now')
  // A run whose clocks come from its stored instants (no listed time)
  // already carries a span-inclusive end: it must not gain the span a
  // second time, or it would claim "on now" a full run too long.
  const derived = {
    date: '2026-12-03', time: null, endDate: '2026-12-05', city: 'Sydney',
    startsAt: '2026-12-03T09:00:00+11:00', endsAt: '2026-12-05T17:00:00+11:00',
  }
  assert.equal(relativeWhen(derived, new Date('2026-12-03T23:00:00Z')), 'on now')
  assert.equal(relativeWhen(derived, new Date('2026-12-05T07:00:00Z')), null)
})

test('relativeWhen carries an open-all-day (00:00) run as on now for its whole span', () => {
  // The same run in its 00:00 encoding: open 9:00am-equivalent all day
  // to a 10:00pm close, filed as 00:00–22:00 across three days.
  // resolveSchedule leaves this drop-in's end as the last day's bare
  // clock; relativeWhen must still read the span (red review, Dec 2026).
  const run = { date: '2026-12-03', time: '00:00', endTime: '22:00', endDate: '2026-12-05', city: 'Sydney' }
  // First day reads as an all-day listing: "today".
  assert.equal(relativeWhen(run, new Date('2026-12-02T23:00:00Z')), 'today')
  // Middle day, 10:00am: underway.
  assert.equal(relativeWhen(run, new Date('2026-12-03T23:00:00Z')), 'on now')
  // Last day before the 10:00pm close: still on; after it: silent.
  assert.equal(relativeWhen(run, new Date('2026-12-05T10:00:00Z')), 'on now')
  assert.equal(relativeWhen(run, new Date('2026-12-05T12:00:00Z')), null)
  // The placeholder encoding (00:00, no end clock) runs to the end of
  // its last day, then goes silent the day after.
  const placeholder = { date: '2026-12-03', time: '00:00', endTime: null, endDate: '2026-12-05', city: 'Sydney' }
  assert.equal(relativeWhen(placeholder, new Date('2026-12-03T23:00:00Z')), 'on now')
  assert.equal(relativeWhen(placeholder, new Date('2026-12-05T23:00:00Z')), null)
})
