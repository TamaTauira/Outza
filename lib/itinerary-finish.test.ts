import assert from 'node:assert/strict'
import { test } from 'node:test'
import { eventToItem, itineraryFinish, publishedEndTime } from './itinerary'
import { formatTime } from './format'

test('a stop with no end time is excluded from the finish, never given an invented one (H6)', () => {
  const finish = itineraryFinish([
    { time: '13:00', endTime: '15:00' },
    { time: '20:00', endTime: null },
  ])
  assert.equal(finish, '15:00')
  assert.equal(itineraryFinish([{ time: '20:00', endTime: null }]), null)
})

test('a past-midnight end beats an earlier same-evening end', () => {
  const finish = itineraryFinish([
    { time: '20:00', endTime: '23:30' },
    { time: '22:00', endTime: '01:00' },
  ])
  assert.equal(finish, '01:00')
})

test('the plain latest end wins when nothing runs past midnight', () => {
  const finish = itineraryFinish([
    { time: '09:00', endTime: '10:30' },
    { time: '13:00', endTime: '15:00' },
    { time: '11:00', endTime: '12:00' },
  ])
  assert.equal(finish, '15:00')
})

test('no timed stops means no finish', () => {
  assert.equal(itineraryFinish([]), null)
  assert.equal(itineraryFinish([{ time: null, endTime: null }]), null)
})

test('a stop with only an end time counts at that end time', () => {
  const finish = itineraryFinish([
    { time: null, endTime: '21:15' },
    { time: '13:00', endTime: '15:00' },
  ])
  assert.equal(finish, '21:15')
})

test('a published midnight finish renders as 12:00am, not All day', () => {
  const finish = itineraryFinish([{ time: '22:00', endTime: '00:00' }])
  assert.equal(finish, '00:00')
  assert.equal(formatTime(finish), '12:00am')
})

test('the 23:59 end-of-day sentinel is not a published finish (H6, the VERÃO case)', () => {
  // VERÃO starts 3:00pm and publishes no end; its stored end is the 23:59
  // sentinel. The plan must not render "8 h 59 min" or "Finishes 11:59pm".
  assert.equal(publishedEndTime({ time: '15:00', endTime: '23:59' }), null)
  assert.equal(itineraryFinish([{ time: '15:00', endTime: '23:59' }]), null)
  const finish = itineraryFinish([
    { time: '15:00', endTime: '23:59' },
    { time: '13:00', endTime: '15:00' },
  ])
  assert.equal(finish, '15:00')
})

test('a backwards or equal end is bogus, not a finish — the itinerary agrees with the event page (F1)', () => {
  // resolveSchedule / hasPublishedEndTime classify exactly these shapes
  // as bogusEnd (unpublished). The itinerary must not print a finish or
  // a duration for them either.
  assert.equal(publishedEndTime({ time: '15:00', endTime: '14:00' }), null)
  assert.equal(itineraryFinish([{ time: '15:00', endTime: '14:00' }]), null)
  assert.equal(publishedEndTime({ time: '15:00', endTime: '15:00' }), null)
  assert.equal(itineraryFinish([{ time: '15:00', endTime: '15:00' }]), null)
  // A backwards morning end is bogus too — it is outside the next-morning
  // window resolveSchedule accepts (06:15 → 06:00 is a bad finish).
  assert.equal(publishedEndTime({ time: '06:15', endTime: '06:00' }), null)
  assert.equal(itineraryFinish([{ time: '06:15', endTime: '06:00' }]), null)
  // A bogus stop does not poison a plan whose other stop really finishes.
  assert.equal(itineraryFinish([
    { time: '15:00', endTime: '14:00' },
    { time: '13:00', endTime: '15:00' },
  ]), '15:00')
})

test('the sentinel test is minute-based: seconds forms and 24:00 are not published finishes (F2)', () => {
  // The event-page side compares minute 1439 (minutesOf), so a stored
  // end carrying seconds is still the sentinel, and 24:00 is no clock.
  assert.equal(publishedEndTime({ time: '15:00', endTime: '23:59:00' }), null)
  assert.equal(itineraryFinish([{ time: '15:00', endTime: '23:59:00' }]), null)
  assert.equal(publishedEndTime({ time: '15:00', endTime: '24:00' }), null)
  assert.equal(itineraryFinish([{ time: '15:00', endTime: '24:00' }]), null)
})

test('genuine overnight finishes stay published (F1 window)', () => {
  // The same next-morning window resolveSchedule accepts: an evening
  // start running past midnight, and an end one minute before the start.
  assert.equal(publishedEndTime({ time: '22:00', endTime: '02:00' }), '02:00')
  assert.equal(itineraryFinish([{ time: '22:00', endTime: '02:00' }]), '02:00')
  assert.equal(publishedEndTime({ time: '17:00', endTime: '16:59' }), '16:59')
  assert.equal(itineraryFinish([{ time: '17:00', endTime: '16:59' }]), '16:59')
})

test('a genuine later-day 23:59 finish stays published in the itinerary, as on the event page (F3)', () => {
  // lib/listing-window.test.ts pins hasPublishedEndTime === true for
  // these same shapes (a multi-day run's last-day 23:59, and an
  // overnight next-day 23:59). The itinerary item now carries endDate
  // (via eventToItem), so both surfaces agree instead of the itinerary
  // dropping a finish the event page prints.
  const run = { date: '2026-10-30', endDate: '2026-11-02', time: '15:00', endTime: '23:59' }
  assert.equal(publishedEndTime(run), '23:59')
  assert.equal(itineraryFinish([run]), '23:59')
  const overnight = { date: '2026-10-30', endDate: '2026-10-31', time: '22:00', endTime: '23:59' }
  assert.equal(publishedEndTime(overnight), '23:59')
  assert.equal(itineraryFinish([overnight]), '23:59')
  // The same stored end WITHOUT the later end date is still the
  // same-day sentinel (the VERÃO case above): endDate is what tells
  // the two apart, never a guess.
  assert.equal(publishedEndTime({ date: '2026-10-30', time: '15:00', endTime: '23:59' }), null)
  // eventToItem carries the end date through from the event.
  const item = eventToItem({ id: 'run1', title: 'Long Run', date: '2026-10-30', endDate: '2026-11-02', time: '15:00', endTime: '23:59' })
  assert.equal(item.endDate, '2026-11-02')
  assert.equal(publishedEndTime(item), '23:59')
})

test('a multi-day overnight or almost-day finish stays published, as on the event page (R2-F1)', () => {
  // resolveSchedule applies its intoNextMorning / almostDay exceptions
  // BEFORE the span>1 bogus rule, so a backwards clock over a multi-day
  // span that lands in the next-morning window (start ≥10:00, end
  // ≤08:00), or one minute before the start, is a genuine overnight
  // finish — e.g. a multi-day festival whose last night runs past
  // midnight. publishedEndTime must agree, not unpublish them.
  const lateNight = { date: '2026-11-01', endDate: '2026-11-04', time: '22:00', endTime: '02:00' }
  assert.equal(publishedEndTime(lateNight), '02:00')
  assert.equal(itineraryFinish([lateNight]), '02:00')
  const festival = { date: '2026-11-01', endDate: '2026-11-03', time: '10:00', endTime: '02:00' }
  assert.equal(publishedEndTime(festival), '02:00')
  assert.equal(itineraryFinish([festival]), '02:00')
  const almostDay = { date: '2026-11-01', endDate: '2026-11-04', time: '15:00', endTime: '14:59' }
  assert.equal(publishedEndTime(almostDay), '14:59')
  assert.equal(itineraryFinish([almostDay]), '14:59')
})

test('publishedEndTime passes real ends through and rejects junk', () => {
  assert.equal(publishedEndTime({ time: '15:00', endTime: '17:30' }), '17:30')
  assert.equal(publishedEndTime({ time: '15:00', endTime: null }), null)
  assert.equal(publishedEndTime({ time: '15:00', endTime: 'ab:cd' }), null)
})

test('malformed times do not poison the finish', () => {
  const finish = itineraryFinish([
    { time: 'ab:cd', endTime: null },
    { time: '20:00', endTime: '23:45' },
  ])
  assert.equal(finish, '23:45')
  assert.equal(itineraryFinish([{ time: '9:05', endTime: null }]), null)
})
