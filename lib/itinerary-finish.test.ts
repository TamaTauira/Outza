import assert from 'node:assert/strict'
import { test } from 'node:test'
import { itineraryFinish, publishedEndTime } from './itinerary'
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
