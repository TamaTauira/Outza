import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import crypto from 'node:crypto'
import {
  UNSUBSCRIBE_LINK_TTL_SECONDS,
  mintUnsubscribeParams,
  verifyUnsubscribeToken,
} from './unsubscribe-token'

// F-16 partial: new unsubscribe links carry signed iat/exp (12-month
// expiry); legacy links without them verify indefinitely. The sign /
// verify doubles mirror lib/newsletter/links (HMAC, truncated,
// timing-safe compare) without importing the email stack.

const SECRET = 'test-secret'
const sign = (...parts: string[]) =>
  crypto.createHmac('sha256', SECRET).update(parts.join('|')).digest('base64url').slice(0, 22)
const verify = (sig: string | null | undefined, ...parts: string[]) => {
  if (!sig) return false
  const a = Buffer.from(sign(...parts))
  const b = Buffer.from(sig)
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

const NOW = 1_800_000_000
const PURPOSES = ['unsub', 'report-unsub', 'venue-report-unsub']

test('minted links carry iat/exp 12 months apart and verify', () => {
  for (const purpose of PURPOSES) {
    const p = mintUnsubscribeParams(sign, 'user1', purpose, NOW)
    assert.equal(p.u, 'user1')
    assert.equal(Number(p.iat), NOW)
    assert.equal(Number(p.exp) - Number(p.iat), UNSUBSCRIBE_LINK_TTL_SECONDS)
    assert.equal(UNSUBSCRIBE_LINK_TTL_SECONDS, 365 * 24 * 60 * 60)
    assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', purpose, p.iat, p.exp, NOW), true)
    // Still valid just before expiry, dead at/after it.
    assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', purpose, p.iat, p.exp, Number(p.exp) - 1), true)
    assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', purpose, p.iat, p.exp, Number(p.exp)), false)
    assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', purpose, p.iat, p.exp, Number(p.exp) + 86400), false)
  }
})

test('legacy links (no iat/exp) verify indefinitely — no old email breaks', () => {
  for (const purpose of PURPOSES) {
    const k = sign('user1', purpose)
    assert.equal(verifyUnsubscribeToken(verify, k, 'user1', purpose, '', '', NOW), true)
    assert.equal(verifyUnsubscribeToken(verify, k, 'user1', purpose, undefined, undefined, NOW + 10 * UNSUBSCRIBE_LINK_TTL_SECONDS), true)
    assert.equal(verifyUnsubscribeToken(verify, k, 'user1', purpose, null, null, NOW), true)
  }
})

test('tampering fails: stripped, partial, extended or swapped fields', () => {
  const p = mintUnsubscribeParams(sign, 'user1', 'unsub', NOW)
  // Stripping both fields from a new link: signature no longer matches legacy.
  assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', 'unsub', '', '', NOW), false)
  // Partial fields never fall back to legacy.
  assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', 'unsub', p.iat, '', NOW), false)
  assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', 'unsub', '', p.exp, NOW), false)
  // Extending exp breaks the signature.
  assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', 'unsub', p.iat, String(Number(p.exp) + 86400), NOW), false)
  // Wrong user / wrong purpose / garbage values.
  assert.equal(verifyUnsubscribeToken(verify, p.k, 'user2', 'unsub', p.iat, p.exp, NOW), false)
  assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', 'report-unsub', p.iat, p.exp, NOW), false)
  assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', 'unsub', 'soon', p.exp, NOW), false)
  assert.equal(verifyUnsubscribeToken(verify, p.k, 'user1', 'unsub', p.iat, '-1', NOW), false)
  assert.equal(verifyUnsubscribeToken(verify, '', 'user1', 'unsub', p.iat, p.exp, NOW), false)
  assert.equal(verifyUnsubscribeToken(verify, null, 'user1', 'unsub', '', '', NOW), false)
})

test('future iat beyond skew and over-long lifetimes are rejected even if signed', () => {
  const future = mintUnsubscribeParams(sign, 'user1', 'unsub', NOW + 3600)
  assert.equal(verifyUnsubscribeToken(verify, future.k, 'user1', 'unsub', future.iat, future.exp, NOW), false)
  const iat = String(NOW)
  const exp = String(NOW + UNSUBSCRIBE_LINK_TTL_SECONDS + 86400)
  const k = sign('user1', 'unsub', iat, exp)
  assert.equal(verifyUnsubscribeToken(verify, k, 'user1', 'unsub', iat, exp, NOW), false)
})

test('wiring: all three variants mint and verify through the expiring token', () => {
  const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
  const links = read('./links.ts')
  assert.match(links, /mintUnsubscribeParams\(sign/, 'links mints expiring params')
  assert.match(links, /verifyUnsubscribeToken\(verify/, 'links dual-verifies')
  assert.match(links, /unsubscribeParams\(userId, 'unsub'\)/, 'newsletter links mint expiring')
  assert.ok(!links.includes("sign(userId, 'unsub')"), 'no legacy newsletter mint remains')

  const promoter = read('../promoter-report.ts')
  assert.equal(promoter.match(/unsubscribeParams\(userId, 'report-unsub'\)/g)?.length, 2, 'both promoter links mint expiring')
  assert.ok(!promoter.includes("sign(userId, 'report-unsub')"), 'no legacy promoter mint remains')

  const venue = read('../venue-monthly.ts')
  assert.equal(venue.match(/unsubscribeParams\(userId, 'venue-report-unsub'\)/g)?.length, 2, 'both venue links mint expiring')
  assert.ok(!venue.includes("sign(userId, 'venue-report-unsub')"), 'no legacy venue mint remains')

  for (const rel of [
    '../../app/api/nl/unsubscribe/route.ts',
    '../../app/api/promoter/report/unsubscribe/route.ts',
    '../../app/api/venues/report/unsubscribe/route.ts',
    '../../app/unsubscribe/page.tsx',
    '../../app/unsubscribe/report/page.tsx',
    '../../app/unsubscribe/venue/page.tsx',
  ]) {
    assert.match(read(rel), /verifyUnsubscribe\(/, `${rel} dual-verifies`)
  }
  // The page clients must forward iat/exp or new page links would fail.
  for (const rel of [
    '../../app/unsubscribe/unsubscribe-client.tsx',
    '../../app/unsubscribe/report/report-client.tsx',
    '../../app/unsubscribe/venue/client.tsx',
  ]) {
    assert.match(read(rel), /iat, exp/, `${rel} forwards iat/exp`)
  }
})
