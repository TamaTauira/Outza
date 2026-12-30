import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import jwt from 'jsonwebtoken'
import {
  ACCESS_TOKEN_TTL_SECONDS,
  APP_TOKEN_AUDIENCE,
  APP_TOKEN_ISSUER,
  appTokenSecret,
  asBody,
  appUserPayload,
  refreshRowDecision,
  refreshTokensToBurn,
  signAccessToken,
  verifyAccessToken,
} from './app-auth-core'

const SECRET = 'test-secret-for-app-auth'
const user = { id: 'user-1', sessionVersion: 3, role: 'CONSUMER' }

test('appTokenSecret prefers AUTH_SECRET, falls back, fails closed', () => {
  assert.equal(appTokenSecret({ AUTH_SECRET: ' a ', NEXTAUTH_SECRET: 'b' }), 'a')
  assert.equal(appTokenSecret({ NEXTAUTH_SECRET: ' b ' }), 'b')
  assert.equal(appTokenSecret({ AUTH_SECRET: '   ' }), null)
  assert.equal(appTokenSecret({}), null)
})

test('access token round-trips its identity claims', () => {
  const token = signAccessToken(user, SECRET)
  const claims = verifyAccessToken(token, SECRET)
  assert.deepEqual(claims, { userId: 'user-1', sessionVersion: 3 })
  const decoded = jwt.decode(token, { complete: true })
  assert.equal(decoded?.header.alg, 'HS256')
  const payload = decoded?.payload as jwt.JwtPayload
  assert.equal(payload.iss, APP_TOKEN_ISSUER)
  assert.equal(payload.aud, APP_TOKEN_AUDIENCE)
  assert.equal(payload.role, 'CONSUMER')
  assert.equal((payload.exp ?? 0) - (payload.iat ?? 0), ACCESS_TOKEN_TTL_SECONDS)
})

test('access token verification rejects tampering and foreign tokens', () => {
  const token = signAccessToken(user, SECRET)
  const [h, p, s] = token.split('.')
  const forgedPayload = Buffer.from(JSON.stringify({ sub: 'user-2', sv: 0, iss: APP_TOKEN_ISSUER, aud: APP_TOKEN_AUDIENCE, exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url')
  assert.equal(verifyAccessToken(`${h}.${forgedPayload}.${s}`, SECRET), null)
  assert.equal(verifyAccessToken(token, 'a-different-secret'), null)
  assert.equal(verifyAccessToken('not-a-token', SECRET), null)
  assert.equal(verifyAccessToken('', SECRET), null)
  // Wrong audience / issuer, even correctly signed with the same secret.
  const wrongAud = jwt.sign({ sv: 3 }, SECRET, { algorithm: 'HS256', subject: 'user-1', issuer: APP_TOKEN_ISSUER, audience: 'someone-else', expiresIn: 600 })
  assert.equal(verifyAccessToken(wrongAud, SECRET), null)
  const wrongIss = jwt.sign({ sv: 3 }, SECRET, { algorithm: 'HS256', subject: 'user-1', issuer: 'someone-else', audience: APP_TOKEN_AUDIENCE, expiresIn: 600 })
  assert.equal(verifyAccessToken(wrongIss, SECRET), null)
  // Expired.
  const expired = jwt.sign({ sv: 3 }, SECRET, { algorithm: 'HS256', subject: 'user-1', issuer: APP_TOKEN_ISSUER, audience: APP_TOKEN_AUDIENCE, expiresIn: -10 })
  assert.equal(verifyAccessToken(expired, SECRET), null)
  // Missing or malformed sv claim.
  const noSv = jwt.sign({}, SECRET, { algorithm: 'HS256', subject: 'user-1', issuer: APP_TOKEN_ISSUER, audience: APP_TOKEN_AUDIENCE, expiresIn: 600 })
  assert.equal(verifyAccessToken(noSv, SECRET), null)
  const strSv = jwt.sign({ sv: '3' }, SECRET, { algorithm: 'HS256', subject: 'user-1', issuer: APP_TOKEN_ISSUER, audience: APP_TOKEN_AUDIENCE, expiresIn: 600 })
  assert.equal(verifyAccessToken(strSv, SECRET), null)
  const negSv = jwt.sign({ sv: -1 }, SECRET, { algorithm: 'HS256', subject: 'user-1', issuer: APP_TOKEN_ISSUER, audience: APP_TOKEN_AUDIENCE, expiresIn: 600 })
  assert.equal(verifyAccessToken(negSv, SECRET), null)
  const floatSv = jwt.sign({ sv: 1.5 }, SECRET, { algorithm: 'HS256', subject: 'user-1', issuer: APP_TOKEN_ISSUER, audience: APP_TOKEN_AUDIENCE, expiresIn: 600 })
  assert.equal(verifyAccessToken(floatSv, SECRET), null)
})

test('refreshRowDecision: live reuse is theft; a dead token is just dead', () => {
  const now = Date.now()
  assert.equal(refreshRowDecision(null, now), 'missing')
  assert.equal(refreshRowDecision({ usedAt: new Date(now - 1000), expiresAt: new Date(now + 1000) }, now), 'reused')
  // Used AND expired: no burn — every successor has rotated on, so
  // there is nothing left for a burn to protect.
  assert.equal(refreshRowDecision({ usedAt: new Date(now - 1000), expiresAt: new Date(now - 500) }, now), 'expired')
  assert.equal(refreshRowDecision({ usedAt: null, expiresAt: new Date(now - 1) }, now), 'expired')
  assert.equal(refreshRowDecision({ usedAt: null, expiresAt: new Date(now + 60_000) }, now), 'ok')
})

test('access token verification rejects algorithm confusion', () => {
  const payload = Buffer.from(JSON.stringify({ sub: 'user-1', sv: 3, iss: APP_TOKEN_ISSUER, aud: APP_TOKEN_AUDIENCE, exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url')
  // alg=none with an empty signature.
  const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')
  assert.equal(verifyAccessToken(`${noneHeader}.${payload}.`, SECRET), null)
  // alg=RS256 label with an HMAC signature (the classic confusion:
  // would verify if the verifier honoured the header's algorithm and
  // treated the secret as an RSA public key).
  const rsHeader = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
  const sig = createHmac('sha256', SECRET).update(`${rsHeader}.${payload}`).digest('base64url')
  assert.equal(verifyAccessToken(`${rsHeader}.${payload}.${sig}`, SECRET), null)
})

test('asBody normalises non-object JSON bodies', () => {
  assert.deepEqual(asBody(null), {})
  assert.deepEqual(asBody(undefined), {})
  assert.deepEqual(asBody('x'), {})
  assert.deepEqual(asBody(42), {})
  assert.deepEqual(asBody({ email: 'a@b.c' }), { email: 'a@b.c' })
})

test('refreshTokensToBurn keeps the post-mint count within the cap, oldest first', () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `t${i}`, createdAt: new Date(1_700_000_000_000 + i * 1000) }))
  assert.deepEqual(refreshTokensToBurn(rows(0)), [])
  assert.deepEqual(refreshTokensToBurn(rows(9)), [])
  assert.deepEqual(refreshTokensToBurn(rows(10)), ['t0'])
  assert.deepEqual(refreshTokensToBurn(rows(13)), ['t0', 't1', 't2', 't3'])
  // Input order does not matter; age does.
  const shuffled = [rows(12)[7], rows(12)[0], rows(12)[3]]
  assert.deepEqual(refreshTokensToBurn(shuffled, 3), ['t0'])
})

test('appUserPayload surfaces verification and age state from the row', () => {
  const base = {
    id: 'u1', email: 'a@example.com', name: 'A', image: null, role: 'CONSUMER',
    orgName: null, homeCity: 'Sydney',
  }
  const unascertained = appUserPayload({ ...base, birthYear: null, emailVerified: null })
  assert.equal(unascertained.ageState, 'unascertained')
  assert.equal(unascertained.emailVerified, false)
  const adult = appUserPayload({ ...base, birthYear: 1990, emailVerified: new Date() })
  assert.equal(adult.ageState, 'adult')
  assert.equal(adult.emailVerified, true)
  const child = appUserPayload({ ...base, birthYear: new Date().getFullYear() - 16, emailVerified: null })
  assert.equal(child.ageState, 'child')
})
