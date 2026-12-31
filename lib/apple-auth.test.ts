import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync } from 'node:crypto'
import jwt from 'jsonwebtoken'
import {
  APPLE_ISSUER,
  APPLE_JWKS_CACHE_MS,
  APPLE_JWKS_REFETCH_FLOOR_MS,
  APPLE_JWKS_STALE_MAX_MS,
  APPLE_JWKS_MAX_BYTES,
  APPLE_JWKS_MAX_CANDIDATES,
  appleJwksCacheable,
  parseAppleJwksBody,
  appleJwksFetchAllowed,
  appleJwksStaleFallback,
  appleJwksUsableKeys,
  appleAudiences,
  appleResolution,
  appleTokenKid,
  sanitiseAppleName,
  validateAppleClaims,
  verifyAppleIdentityToken,
  type AppleJwk,
} from './apple-auth-core'

// A throwaway RSA key standing in for Apple's signing key: the tests
// sign identity tokens with the private half and verify against the
// public JWK, exactly the shape the door runs against Apple's JWKS.
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
const jwk = publicKey.export({ format: 'jwk' }) as AppleJwk
jwk.kid = 'test-key-1'
const AUDIENCE = 'au.vibepeep.app'

const RAW_NONCE = 'test-raw-nonce'
const NONCE_CLAIM = createHash('sha256').update(RAW_NONCE).digest('hex')

function appleToken(claims: Record<string, unknown> = {}, opts: { kid?: string; expiresIn?: number; audience?: string; issuer?: string } = {}): string {
  return jwt.sign(
    { email: 'person@example.com', email_verified: true, nonce: NONCE_CLAIM, ...claims },
    privatePem,
    {
      algorithm: 'RS256',
      keyid: opts.kid ?? 'test-key-1',
      subject: 'apple-sub-123',
      issuer: opts.issuer ?? APPLE_ISSUER,
      audience: opts.audience ?? AUDIENCE,
      expiresIn: opts.expiresIn ?? 600,
    },
  )
}

test('appleAudiences parses the env list and fails closed when unset', () => {
  assert.deepEqual(appleAudiences({}), [])
  assert.deepEqual(appleAudiences({ APPLE_APP_CLIENT_IDS: '' }), [])
  assert.deepEqual(appleAudiences({ APPLE_APP_CLIENT_IDS: ' au.vibepeep.app , com.example.web ' }), ['au.vibepeep.app', 'com.example.web'])
})

test('a well-formed Apple identity token verifies and yields its claims', () => {
  const result = verifyAppleIdentityToken(appleToken(), [AUDIENCE], [jwk], RAW_NONCE)
  assert.equal(result.ok, true)
  if (result.ok) {
    assert.equal(result.claims.sub, 'apple-sub-123')
    assert.equal(result.claims.email, 'person@example.com')
    assert.equal(result.claims.emailVerified, true)
    assert.equal(result.claims.isPrivateEmail, false)
  }
  // Apple sometimes sends the boolean claims as strings.
  const relay = verifyAppleIdentityToken(
    appleToken({ email: 'abc123@privaterelay.appleid.com', email_verified: 'true', is_private_email: 'true' }),
    [AUDIENCE], [jwk], RAW_NONCE,
  )
  assert.equal(relay.ok, true)
  if (relay.ok) assert.equal(relay.claims.isPrivateEmail, true)
})

test('verification rejects wrong audience, issuer, expiry and tampering', () => {
  assert.deepEqual(verifyAppleIdentityToken(appleToken({}, { audience: 'com.someone.else' }), [AUDIENCE], [jwk], RAW_NONCE), { ok: false, reason: 'invalid' })
  assert.deepEqual(verifyAppleIdentityToken(appleToken({}, { issuer: 'https://evil.example' }), [AUDIENCE], [jwk], RAW_NONCE), { ok: false, reason: 'invalid' })
  assert.deepEqual(verifyAppleIdentityToken(appleToken({}, { expiresIn: -10 }), [AUDIENCE], [jwk], RAW_NONCE), { ok: false, reason: 'invalid' })
  const [h, , s] = appleToken().split('.')
  const forged = Buffer.from(JSON.stringify({ sub: 'victim', iss: APPLE_ISSUER, aud: AUDIENCE, exp: Math.floor(Date.now() / 1000) + 600, email: 'victim@example.com', email_verified: true })).toString('base64url')
  // A signature failure reports unknown-key so the caller refetches
  // once (floor-bounded) in case the cached key rotated away.
  assert.deepEqual(verifyAppleIdentityToken(`${h}.${forged}.${s}`, [AUDIENCE], [jwk], RAW_NONCE), { ok: false, reason: 'unknown-key' })
  // No configured audience: nothing verifies, however good the token.
  assert.deepEqual(verifyAppleIdentityToken(appleToken(), [], [jwk], RAW_NONCE), { ok: false, reason: 'invalid' })
})

test('an unknown kid asks for a JWKS refresh; junk never reaches the keys', () => {
  assert.deepEqual(verifyAppleIdentityToken(appleToken({}, { kid: 'rotated-key' }), [AUDIENCE], [jwk], RAW_NONCE), { ok: false, reason: 'unknown-key' })
  assert.equal(appleTokenKid('not-a-token'), null)
  assert.equal(appleTokenKid(''), null)
  assert.equal(appleTokenKid(appleToken()), 'test-key-1')
  // alg confusion: an HS256 token naming Apple's kid is refused at the
  // header, before any key is consulted.
  const hs = jwt.sign({ sub: 'x' }, 'shared-secret', { algorithm: 'HS256', keyid: 'test-key-1' })
  assert.equal(appleTokenKid(hs), null)
  assert.deepEqual(verifyAppleIdentityToken(hs, [AUDIENCE], [jwk], RAW_NONCE), { ok: false, reason: 'invalid' })
})

test('nonce binding: required, and the claim must be SHA-256 of the raw nonce presented', () => {
  const raw = 'raw-nonce-value'
  const hashed = createHash('sha256').update(raw).digest('hex')
  const token = appleToken({ nonce: hashed })
  assert.equal(verifyAppleIdentityToken(token, [AUDIENCE], [jwk], raw).ok, true)
  // Wrong raw value, missing raw value, and echoing the claim itself
  // (what a replay of the token could do) all fail.
  assert.equal(verifyAppleIdentityToken(token, [AUDIENCE], [jwk], 'other-nonce').ok, false)
  assert.equal(verifyAppleIdentityToken(token, [AUDIENCE], [jwk], null).ok, false)
  assert.equal(verifyAppleIdentityToken(token, [AUDIENCE], [jwk], hashed).ok, false)
  // A token carrying no nonce claim fails even with a raw nonce
  // presented, and with none presented: the app always sends a
  // nonce, so omission in either direction is a refusal.
  const noNonceClaim = appleToken({ nonce: undefined })
  assert.equal(verifyAppleIdentityToken(noNonceClaim, [AUDIENCE], [jwk], RAW_NONCE).ok, false)
  assert.equal(verifyAppleIdentityToken(noNonceClaim, [AUDIENCE], [jwk], null).ok, false)
})

test('an explicit future expiry is required, not just checked when present', () => {
  const now = Math.floor(Date.now() / 1000)
  const base = { sub: 's', email: 'a@example.com', email_verified: true, nonce: NONCE_CLAIM, iat: now }
  assert.equal(validateAppleClaims({ ...base }, RAW_NONCE, now), null)
  assert.equal(validateAppleClaims({ ...base, exp: now - 1 }, RAW_NONCE, now), null)
  assert.equal(validateAppleClaims({ ...base, exp: 'soon' }, RAW_NONCE, now), null)
  assert.notEqual(validateAppleClaims({ ...base, exp: now + 600 }, RAW_NONCE, now), null)
  // iat is required and bounded: a token with a distant exp but an
  // old, missing or future iat is not a fresh Apple sign-in.
  assert.equal(validateAppleClaims({ ...base, exp: now + 86400, iat: undefined }, RAW_NONCE, now), null)
  assert.equal(validateAppleClaims({ ...base, exp: now + 86400, iat: now - 3600 }, RAW_NONCE, now), null)
  assert.equal(validateAppleClaims({ ...base, exp: now + 600, iat: now + 3600 }, RAW_NONCE, now), null)
  assert.notEqual(validateAppleClaims({ ...base, exp: now + 600, iat: now - 60 }, RAW_NONCE, now), null)
})

test('validateAppleClaims refuses unverified email and missing subject', () => {
  const exp = Math.floor(Date.now() / 1000) + 600
  const base = { sub: 's', exp, iat: exp - 600, nonce: NONCE_CLAIM }
  assert.equal(validateAppleClaims({ ...base, email: 'a@example.com', email_verified: false }, RAW_NONCE), null)
  assert.equal(validateAppleClaims({ ...base, email: 'a@example.com' }, RAW_NONCE), null)
  assert.equal(validateAppleClaims({ exp, iat: exp - 600, nonce: NONCE_CLAIM, email: 'a@example.com', email_verified: true }, RAW_NONCE), null)
  // A malformed email claim is dropped, not fatal: a linked identity
  // signs in on its link alone; unlinked it resolves as no-email.
  const dropped = validateAppleClaims({ ...base, email: 'not-an-email', email_verified: true }, RAW_NONCE)
  assert.equal(dropped?.email, null)
  assert.equal(dropped?.emailVerified, false)
  assert.equal(validateAppleClaims({ ...base, email: 'a@b..com', email_verified: true }, RAW_NONCE)?.email, null)
  // No email at all is a valid token (Apple shares it only sometimes);
  // resolution decides what that may do.
  const noEmail = validateAppleClaims({ ...base }, RAW_NONCE)
  assert.equal(noEmail?.email, null)
  // Email is normalised the way account rows store it.
  assert.equal(validateAppleClaims({ ...base, email: '  Person@Example.COM ', email_verified: 'true' }, RAW_NONCE)?.email, 'person@example.com')
})

test('appleResolution: link signs in, email conflict never links, relay creates', () => {
  assert.equal(appleResolution({ linkedUserId: 'u1', email: 'a@example.com', emailAccountExists: true }), 'sign-in')
  assert.equal(appleResolution({ linkedUserId: null, email: 'a@example.com', emailAccountExists: true }), 'email-conflict')
  assert.equal(appleResolution({ linkedUserId: null, email: 'relay@privaterelay.appleid.com', emailAccountExists: false }), 'create')
  assert.equal(appleResolution({ linkedUserId: null, email: null, emailAccountExists: false }), 'no-email')
})

test('sanitiseAppleName trims, collapses and caps the first-auth name', () => {
  assert.equal(sanitiseAppleName('  Ada   Lovelace '), 'Ada Lovelace')
  assert.equal(sanitiseAppleName(''), null)
  assert.equal(sanitiseAppleName(undefined), null)
  assert.equal(sanitiseAppleName(42), null)
  assert.equal(sanitiseAppleName('x'.repeat(400))?.length, 300)
})

test('JWKS cache policy: fresh window, stale ceiling, attempt floor, empty set', () => {
  const keys = [jwk]
  const t0 = 1_000_000_000_000
  const fresh = { keys, fetchedAt: t0, lastAttemptAt: t0 }
  assert.equal(appleJwksUsableKeys(fresh, t0 + APPLE_JWKS_CACHE_MS - 1), keys)
  // Past the fresh window a fetch is due (floor long past)...
  assert.equal(appleJwksUsableKeys(fresh, t0 + APPLE_JWKS_CACHE_MS + 1), null)
  // ...but inside the attempt floor the stale set serves, up to its ceiling.
  const attempted = { keys, fetchedAt: t0, lastAttemptAt: t0 + APPLE_JWKS_CACHE_MS }
  assert.equal(appleJwksUsableKeys(attempted, t0 + APPLE_JWKS_CACHE_MS + 1000), keys)
  assert.equal(appleJwksFetchAllowed(attempted, t0 + APPLE_JWKS_CACHE_MS + 1000), false)
  assert.equal(appleJwksFetchAllowed(attempted, t0 + APPLE_JWKS_CACHE_MS + APPLE_JWKS_REFETCH_FLOOR_MS), true)
  // The stale fallback dies at its hard ceiling, however recent the attempt.
  assert.equal(appleJwksStaleFallback(fresh, t0 + APPLE_JWKS_STALE_MAX_MS), keys)
  assert.equal(appleJwksStaleFallback(fresh, t0 + APPLE_JWKS_STALE_MAX_MS + 1), null)
  const ancient = { keys, fetchedAt: t0, lastAttemptAt: t0 + APPLE_JWKS_STALE_MAX_MS }
  assert.equal(appleJwksUsableKeys(ancient, t0 + APPLE_JWKS_STALE_MAX_MS + 1000), null)
  // An empty set is never cacheable and never usable.
  assert.equal(appleJwksCacheable([]), false)
  assert.equal(appleJwksCacheable(keys), true)
  assert.equal(appleJwksUsableKeys({ keys: [], fetchedAt: t0, lastAttemptAt: t0 }, t0), null)
  assert.equal(appleJwksStaleFallback({ keys: null, fetchedAt: 0, lastAttemptAt: 0 }, t0), null)
})

test('Apple email and private-relay claim must agree', () => {
  const now = Math.floor(Date.now() / 1000)
  const base = { sub: 'apple-sub', exp: now + 600, iat: now, nonce: NONCE_CLAIM }
  const relay = validateAppleClaims(
    { ...base, email: 'abc@privaterelay.appleid.com', email_verified: true, is_private_email: true },
    RAW_NONCE, now,
  )
  assert.equal(relay?.isPrivateEmail, true)
  // Relay address without the claim, claim on a real address, and
  // claim with no address are all inconsistent tokens.
  assert.equal(validateAppleClaims(
    { ...base, email: 'abc@privaterelay.appleid.com', email_verified: true }, RAW_NONCE, now), null)
  assert.equal(validateAppleClaims(
    { ...base, email: 'person@example.com', email_verified: true, is_private_email: true }, RAW_NONCE, now), null)
  assert.equal(validateAppleClaims(
    { ...base, is_private_email: true }, RAW_NONCE, now), null)
  const real = validateAppleClaims(
    { ...base, email: 'person@example.com', email_verified: true }, RAW_NONCE, now)
  assert.equal(real?.isPrivateEmail, false)
})

test('JWKS cacheability requires a usable RSA signing key', () => {
  assert.equal(appleJwksCacheable([{ kid: 'k', kty: 'EC', x: 'a', y: 'b' }]), false)
  assert.equal(appleJwksCacheable([{ kid: 'k', kty: 'RSA' }]), false)
  assert.equal(appleJwksCacheable([{ ...jwk, use: 'enc' }]), false)
  assert.equal(appleJwksCacheable([{ ...jwk, alg: 'RS384' }]), false)
  assert.equal(appleJwksCacheable([{ kid: 'k', kty: 'EC' }, jwk]), true)
  const t0 = 1_000_000_000_000
  const unusable = { keys: [{ kid: 'k', kty: 'EC' }], fetchedAt: t0, lastAttemptAt: t0 }
  assert.equal(appleJwksUsableKeys(unusable, t0), null)
  assert.equal(appleJwksStaleFallback(unusable, t0), null)
})

test('JWKS usability requires a parseable, strong RSA key with honest key_ops', () => {
  const weak = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ format: 'jwk' }) as AppleJwk
  weak.kid = 'weak-key'
  assert.equal(appleJwksCacheable([weak]), false, 'a 1024-bit modulus is not a signing key this door trusts')
  assert.equal(appleJwksCacheable([{ ...jwk, n: 'not!base64url' }]), false, 'unparseable modulus')
  assert.equal(appleJwksCacheable([{ ...jwk, n: `${jwk.n}=` }]), false, 'padded modulus is not canonical')
  assert.equal(appleJwksCacheable([{ ...jwk, e: 'AQ' }]), false, 'e=1')
  assert.equal(appleJwksCacheable([{ ...jwk, e: 'Ag' }]), false, 'even e')
  assert.equal(appleJwksCacheable([{ ...jwk, e: Buffer.alloc(16, 0xff).toString('base64url') }]), false, 'absurd exponent size')
  assert.equal(appleJwksCacheable([{ ...jwk, key_ops: 'verify' }]), false, 'key_ops must be an array')
  assert.equal(appleJwksCacheable([{ ...jwk, key_ops: ['sign'] }]), false)
  assert.equal(appleJwksCacheable([{ ...jwk, key_ops: ['verify', 'encrypt'] }]), false)
  assert.equal(appleJwksCacheable([{ ...jwk, key_ops: [42] }]), false)
  assert.equal(appleJwksCacheable([{ ...jwk, key_ops: ['verify'] }]), true)
  assert.equal(appleJwksCacheable([jwk]), true)
})

test('duplicate kids are all tried, and a signature failure asks for a refetch', () => {
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' }) as AppleJwk
  other.kid = 'test-key-1'
  // The wrong key leads the set under the same kid; the real key
  // behind it must still verify the token.
  const result = verifyAppleIdentityToken(appleToken(), [AUDIENCE], [other, jwk], RAW_NONCE)
  assert.equal(result.ok, true)
  // Neither candidate verifies: unknown-key, so the caller
  // refetches once instead of refusing on a possibly stale set.
  assert.deepEqual(
    verifyAppleIdentityToken(appleToken(), [AUDIENCE], [other], RAW_NONCE),
    { ok: false, reason: 'unknown-key' },
  )
})

test('duplicate-kid candidates are deduplicated and capped, never tried in part', () => {
  const others = Array.from({ length: APPLE_JWKS_MAX_CANDIDATES }, () => {
    const k = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' }) as AppleJwk
    k.kid = 'test-key-1'
    return k
  })
  // The real key padded past the candidate cap by distinct fakes:
  // the set is malformed and refuses whole, rather than verifying
  // against a prefix the padding chose.
  assert.deepEqual(
    verifyAppleIdentityToken(appleToken(), [AUDIENCE], [...others, jwk], RAW_NONCE),
    { ok: false, reason: 'invalid' },
  )
  // The same key spelled repeatedly is one candidate, not padding.
  const repeated = Array.from({ length: 20 }, () => ({ ...jwk }))
  assert.equal(verifyAppleIdentityToken(appleToken(), [AUDIENCE], repeated, RAW_NONCE).ok, true)
})

test('the signature verdict is cryptographic: expiry is invalid, a wrong key is unknown-key', () => {
  // A token the real key authenticates but that is expired: the
  // signature is fine and the token is wrong — invalid, no refetch.
  assert.deepEqual(
    verifyAppleIdentityToken(appleToken({}, { expiresIn: -60 }), [AUDIENCE], [jwk], RAW_NONCE),
    { ok: false, reason: 'invalid' },
  )
  // A token signed by another key under the same kid never
  // authenticates: unknown-key, for one floor-bounded refetch.
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' }) as AppleJwk
  other.kid = 'test-key-1'
  assert.deepEqual(
    verifyAppleIdentityToken(appleToken(), [AUDIENCE], [other], RAW_NONCE),
    { ok: false, reason: 'unknown-key' },
  )
})

test('a fetched JWKS body is size- and count-bounded before it is trusted', () => {
  assert.equal(parseAppleJwksBody(JSON.stringify({ keys: [jwk] }))?.length, 1)
  assert.equal(parseAppleJwksBody('not json'), null)
  assert.equal(parseAppleJwksBody(JSON.stringify({ keys: 'nope' })), null)
  assert.equal(parseAppleJwksBody(JSON.stringify({ keys: Array.from({ length: 33 }, () => jwk) })), null, 'key count capped')
  assert.equal(parseAppleJwksBody('x'.repeat(APPLE_JWKS_MAX_BYTES + 1)), null, 'body size capped')
  assert.deepEqual(parseAppleJwksBody(JSON.stringify({ keys: [{ kid: 'k', kty: 'EC' }] })), [], 'unusable keys filtered')
})
