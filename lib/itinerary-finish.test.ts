import assert from 'node:assert/strict'
import { test } from 'node:test'
import { itineraryFinish } from './itinerary'
import { formatTime } from './format'

test('a stop with no end time counts as finishing two hours after it starts', () => {
  const finish = itineraryFinish([
    { time: '13:00', endTime: '15:00' },
    { time: '20:00', endTime: null },
  ])
  assert.equal(finish, '22:00')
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

test('a midnight finish renders as 12:00 am, not All day', () => {
  const finish = itineraryFinish([{ time: '22:00', endTime: null }])
  assert.equal(finish, '00:00')
  assert.equal(formatTime(finish), '12:00 am')
})

test('malformed times do not poison the finish', () => {
  const finish = itineraryFinish([
    { time: 'ab:cd', endTime: null },
    { time: '20:00', endTime: '23:45' },
  ])
  assert.equal(finish, '23:45')
  assert.equal(itineraryFinish([{ time: '9:05', endTime: null }]), null)
})
