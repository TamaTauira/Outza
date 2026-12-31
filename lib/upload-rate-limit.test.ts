import assert from 'node:assert/strict'
import test from 'node:test'
import { rateLimitVerdict, rateLimitPeekVerdict, UPLOAD_WINDOW_DAY_MS, UPLOAD_WINDOW_HOUR_MS } from './upload-rate-limit'

const NOW = new Date(Date.UTC(2026, 10, 30, 12, 0, 0))
const HOUR = UPLOAD_WINDOW_HOUR_MS
const LIMIT = 60

test('takes under the limit are allowed, with no retry delay', () => {
  const v = rateLimitVerdict({ windowStart: NOW, count: 1 }, NOW, LIMIT, HOUR)
  assert.equal(v.allowed, true)
  assert.equal(v.retryAfterSec, 0)
  assert.equal(v.count, 1)
})

test('the take that reaches the limit is allowed; the next one trips', () => {
  const start = new Date(NOW.getTime() - 10 * 60 * 1000)
  assert.equal(rateLimitVerdict({ windowStart: start, count: LIMIT }, NOW, LIMIT, HOUR).allowed, true)
  const tripped = rateLimitVerdict({ windowStart: start, count: LIMIT + 1 }, NOW, LIMIT, HOUR)
  assert.equal(tripped.allowed, false)
  // 50 minutes remain in the window the take landed in.
  assert.equal(tripped.retryAfterSec, 50 * 60)
})

test('retry-after is the time left in the window, rounded up to whole seconds', () => {
  const start = new Date(NOW.getTime() - (HOUR - 1500))
  const v = rateLimitVerdict({ windowStart: start, count: LIMIT + 1 }, NOW, LIMIT, HOUR)
  assert.equal(v.allowed, false)
  assert.equal(v.retryAfterSec, 2)
})

test('a take in an expired window opens a fresh one and is allowed, however high the old count', () => {
  const start = new Date(NOW.getTime() - HOUR)
  const v = rateLimitVerdict({ windowStart: start, count: 9999 }, NOW, LIMIT, HOUR)
  assert.equal(v.allowed, true)
  assert.equal(v.count, 1)
  assert.equal(v.retryAfterSec, 0)
})

test('a take one millisecond before expiry is still judged by the old window', () => {
  const start = new Date(NOW.getTime() - HOUR + 1)
  const v = rateLimitVerdict({ windowStart: start, count: LIMIT + 1 }, NOW, LIMIT, HOUR)
  assert.equal(v.allowed, false)
  assert.equal(v.retryAfterSec, 1)
})

test('windows are independent: an exhausted hour says nothing about the day window', () => {
  const start = new Date(NOW.getTime() - 10 * 60 * 1000)
  assert.equal(rateLimitVerdict({ windowStart: start, count: 61 }, NOW, 60, UPLOAD_WINDOW_HOUR_MS).allowed, false)
  assert.equal(rateLimitVerdict({ windowStart: start, count: 61 }, NOW, 300, UPLOAD_WINDOW_DAY_MS).allowed, true)
})

test('peek: no row reads as zero, with no retry delay', () => {
  const v = rateLimitPeekVerdict(null, NOW, HOUR)
  assert.equal(v.count, 0)
  assert.equal(v.retryAfterSec, 0)
})

test('peek: a live window reports its count and the time left in it', () => {
  const start = new Date(NOW.getTime() - 10 * 60 * 1000)
  const v = rateLimitPeekVerdict({ windowStart: start, count: 5 }, NOW, HOUR)
  assert.equal(v.count, 5)
  assert.equal(v.retryAfterSec, 50 * 60)
})

test('peek: an expired window reads as zero however high the old count', () => {
  const start = new Date(NOW.getTime() - HOUR)
  const v = rateLimitPeekVerdict({ windowStart: start, count: 9999 }, NOW, HOUR)
  assert.equal(v.count, 0)
  assert.equal(v.retryAfterSec, 0)
})

test('peek: one millisecond before expiry still reports the old window', () => {
  const start = new Date(NOW.getTime() - HOUR + 1)
  const v = rateLimitPeekVerdict({ windowStart: start, count: 7 }, NOW, HOUR)
  assert.equal(v.count, 7)
  assert.equal(v.retryAfterSec, 1)
})

test('the verdict carries the window it was taken from, for exact-window refunds', () => {
  const start = new Date(NOW.getTime() - 10 * 60 * 1000)
  assert.equal(rateLimitVerdict({ windowStart: start, count: 1 }, NOW, LIMIT, HOUR).windowStart, start)
})
