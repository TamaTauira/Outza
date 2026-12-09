import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compositionSkipPaces } from './digest-schedule'

const now = new Date('2026-12-10T08:22:00.000Z')
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600e3)

test('no previous skip never paces', () => {
  assert.equal(compositionSkipPaces('monthly', null, now), false)
  assert.equal(compositionSkipPaces('weekly', undefined, now), false)
})

test('a monthly subscriber skipped yesterday is paced, not re-composed daily', () => {
  assert.equal(compositionSkipPaces('monthly', hoursAgo(24), now), true)
  assert.equal(compositionSkipPaces('monthly', hoursAgo(24 * 30), now), false)
})

test('a weekly subscriber skipped last Thursday is attempted again this Thursday', () => {
  // 7 days > the 6.5-day weekly interval, so the Thursday attempt proceeds:
  // pacing restores cadence without ever stamping lastDigestAt for a skip.
  assert.equal(compositionSkipPaces('weekly', hoursAgo(24 * 7), now), false)
  assert.equal(compositionSkipPaces('weekly', hoursAgo(24), now), true)
})

test('a daily subscriber is attempted on the next daily run', () => {
  assert.equal(compositionSkipPaces('daily', hoursAgo(23), now), false)
  assert.equal(compositionSkipPaces('daily', hoursAgo(21), now), true)
})

test('an unknown frequency falls back to the weekly interval', () => {
  assert.equal(compositionSkipPaces('fortnightly', hoursAgo(24), now), true)
  assert.equal(compositionSkipPaces(null, hoursAgo(24 * 7), now), false)
})
