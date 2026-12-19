import assert from 'node:assert/strict'
import test from 'node:test'
import { analyticsAllowed } from './audience-track'
import {
  AI_SEARCH_LIMIT_PER_MINUTE,
  BEACON_LIMIT_PER_MINUTE,
  LOCAL_EXTRACT_LIMIT_PER_HOUR,
  LOCAL_ADS_ITINERARY_LIMIT_PER_MINUTE,
  LOCAL_EXTRACT_LIMIT_PER_MINUTE,
  PUBLIC_WINDOW_HOUR_MS,
  PUBLIC_WINDOW_MINUTE_MS,
  SPONSORSHIP_QUOTE_LIMIT_PER_HOUR,
  SUGGESTION_LIMIT_PER_HOUR,
  publicIpFromRequest,
  publicIpKey,
  takePublicIpLimit,
} from './public-rate-limit'
import { rateLimitVerdict } from './upload-rate-limit'

const NOW = new Date(Date.UTC(2026, 11, 19, 12, 0, 0))

// The take itself is the upload limiter's durable counter (tested in
// lib/upload-rate-limit.test.ts); these tests pin how the public limits
// judge a window: the take that reaches the limit is allowed, the next
// one trips, and an expired window opens fresh however high the old
// count ran — for every threshold this module ships.
const LIMITS: [string, number, number][] = [
  ['ai-search per minute', AI_SEARCH_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS],
  ['local extract per minute', LOCAL_EXTRACT_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS],
  ['local extract per hour', LOCAL_EXTRACT_LIMIT_PER_HOUR, PUBLIC_WINDOW_HOUR_MS],
  ['beacon per minute', BEACON_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS],
  ['local-ads itinerary per minute', LOCAL_ADS_ITINERARY_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS],
  ['suggestions per hour', SUGGESTION_LIMIT_PER_HOUR, PUBLIC_WINDOW_HOUR_MS],
  ['sponsorship quote per hour', SPONSORSHIP_QUOTE_LIMIT_PER_HOUR, PUBLIC_WINDOW_HOUR_MS],
]

test('the exported limit constants equal their intended literal values', () => {
  // Pin the literals themselves: the threshold tests below feed the
  // constants in as their own expectations, so a drifted constant would
  // otherwise pass unnoticed.
  assert.equal(AI_SEARCH_LIMIT_PER_MINUTE, 30)
  assert.equal(LOCAL_EXTRACT_LIMIT_PER_MINUTE, 10)
  assert.equal(LOCAL_EXTRACT_LIMIT_PER_HOUR, 60)
  assert.equal(BEACON_LIMIT_PER_MINUTE, 120)
  assert.equal(LOCAL_ADS_ITINERARY_LIMIT_PER_MINUTE, 10)
  assert.equal(SUGGESTION_LIMIT_PER_HOUR, 10)
  assert.equal(SPONSORSHIP_QUOTE_LIMIT_PER_HOUR, 10)
})

for (const [name, limit, windowMs] of LIMITS) {
  test(`${name}: the limit trips after N calls in the window and resets when the window expires`, () => {
    const start = new Date(NOW.getTime() - 10 * 1000)
    assert.equal(rateLimitVerdict({ windowStart: start, count: 1 }, NOW, limit, windowMs).allowed, true)
    assert.equal(rateLimitVerdict({ windowStart: start, count: limit }, NOW, limit, windowMs).allowed, true)
    const tripped = rateLimitVerdict({ windowStart: start, count: limit + 1 }, NOW, limit, windowMs)
    assert.equal(tripped.allowed, false)
    assert.ok(tripped.retryAfterSec > 0)
    const expired = rateLimitVerdict({ windowStart: new Date(NOW.getTime() - windowMs), count: limit + 1000 }, NOW, limit, windowMs)
    assert.equal(expired.allowed, true)
    assert.equal(expired.count, 1)
    assert.equal(expired.retryAfterSec, 0)
  })
}

test('counter keys are namespaced per scope and never store the raw IP', () => {
  const a = publicIpKey('ai-search', '203.0.113.8')
  assert.ok(a.startsWith('public:ai-search:ip:'))
  assert.ok(!a.includes('203.0.113.8'))
  assert.notEqual(a, publicIpKey('local-extract', '203.0.113.8'))
  assert.notEqual(a, publicIpKey('ai-search', '203.0.113.9'))
  assert.equal(a, publicIpKey('ai-search', '203.0.113.8'))
})

test('the client IP comes from the platform forwarding headers in trust order', () => {
  const req = (headers: Record<string, string>) => new Request('http://localhost/api/ai-search', { method: 'POST', headers })
  assert.equal(publicIpFromRequest(req({ 'x-vercel-forwarded-for': '198.51.100.1', 'x-forwarded-for': '203.0.113.8' })), '198.51.100.1')
  assert.equal(publicIpFromRequest(req({ 'x-forwarded-for': '203.0.113.8, 10.0.0.1' })), '203.0.113.8')
  assert.equal(publicIpFromRequest(req({ 'x-real-ip': '203.0.113.9' })), '203.0.113.9')
  assert.equal(publicIpFromRequest(req({})), null)
})

test('a request with no usable client IP is not limited (nothing trustworthy to key on)', async () => {
  const req = new Request('http://localhost/api/ai-search', { method: 'POST' })
  const verdict = await takePublicIpLimit(req, 'ai-search', [{ limit: 1, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' }])
  assert.equal(verdict.allowed, true)
})

// The beacon routes share lib/audience-track's analyticsAllowed with the
// analytics beacons (the same bot/prefetch/cross-site controls the
// landing and reach beacons apply inline). These pin its verdicts on the
// header shapes the beacon routes will actually see.
const beaconReq = (headers: Record<string, string>) =>
  new Request('http://localhost/api/events/e1/signal', { method: 'POST', headers })

const HUMAN_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

test('beacon gate: a normal same-origin human call passes', () => {
  assert.equal(analyticsAllowed(beaconReq({ 'user-agent': HUMAN_UA, 'sec-fetch-site': 'same-origin' })), true)
  assert.equal(analyticsAllowed(beaconReq({ 'user-agent': HUMAN_UA, 'sec-fetch-site': 'same-site' })), true)
  // Older browsers send no sec-fetch-site at all; absence is not a rejection.
  assert.equal(analyticsAllowed(beaconReq({ 'user-agent': HUMAN_UA })), true)
})

test('beacon gate: bot and crawler user agents are rejected', () => {
  assert.equal(analyticsAllowed(beaconReq({ 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'sec-fetch-site': 'same-origin' })), false)
  assert.equal(analyticsAllowed(beaconReq({ 'user-agent': 'facebookexternalhit/1.1', 'sec-fetch-site': 'same-origin' })), false)
  assert.equal(analyticsAllowed(beaconReq({ 'user-agent': 'SomeCrawler/1.0 spider', 'sec-fetch-site': 'same-origin' })), false)
})

test('beacon gate: prefetch requests are rejected', () => {
  assert.equal(analyticsAllowed(beaconReq({ 'user-agent': HUMAN_UA, purpose: 'prefetch', 'sec-fetch-site': 'same-origin' })), false)
  assert.equal(analyticsAllowed(beaconReq({ 'user-agent': HUMAN_UA, 'sec-purpose': 'prefetch', 'sec-fetch-site': 'same-origin' })), false)
  assert.equal(analyticsAllowed(beaconReq({ 'user-agent': HUMAN_UA, 'next-router-prefetch': '1', 'sec-fetch-site': 'same-origin' })), false)
})

test('beacon gate: cross-site calls are rejected', () => {
  assert.equal(analyticsAllowed(beaconReq({ 'user-agent': HUMAN_UA, 'sec-fetch-site': 'cross-site' })), false)
})
