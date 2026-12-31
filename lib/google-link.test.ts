import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { encode } from 'next-auth/jwt'
import { NextResponse } from 'next/server'
import { GOOGLE_LINK_COOKIE, cookieClearOptions, googleLinkIntent, hasSessionCookie, linkIntentOutcome, resolveGoogleLinkIntent, sessionCookieNames, verifyGoogleLinkIntent } from './google-link'

// Google account linking (owner decision 2026-12-14): the dangerous
// email-match linking is off, and joining Google to an account is a
// deliberate act from settings, bound by this signed intent.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const NOW = new Date('2026-12-14T00:00:00Z')

test('a minted intent verifies for the account and settings page it names', () => {
  const token = googleLinkIntent('user-123', '/account', NOW)
  assert.deepEqual(verifyGoogleLinkIntent(token, NOW), { userId: 'user-123', returnTo: '/account' })
  const promoter = googleLinkIntent('user-9', '/promoter/settings', NOW)
  assert.deepEqual(verifyGoogleLinkIntent(promoter, NOW), { userId: 'user-9', returnTo: '/promoter/settings' })
})

test('a tampered or expired intent does not verify', () => {
  const token = googleLinkIntent('user-123', '/account', NOW)
  const [userId, code, exp, sig] = token.split('.')
  assert.equal(verifyGoogleLinkIntent([userId, code, exp, 'x'.repeat(sig.length)].join('.'), NOW), null, 'a forged signature fails')
  assert.equal(verifyGoogleLinkIntent(['user-999', code, exp, sig].join('.'), NOW), null, 'the account is inside the signature')
  assert.equal(verifyGoogleLinkIntent([userId, 'p', exp, sig].join('.'), NOW), null, 'the return page is inside the signature')
  assert.equal(verifyGoogleLinkIntent([userId, code, String(Number(exp) + 3600), sig].join('.'), NOW), null, 'the expiry is inside the signature')
  const elevenMinutesOn = new Date(NOW.getTime() + 11 * 60_000)
  assert.equal(verifyGoogleLinkIntent(token, elevenMinutesOn), null, 'intents expire after ten minutes')
  assert.equal(verifyGoogleLinkIntent('not-a-token', NOW), null, 'missing fields fail closed')
  assert.equal(verifyGoogleLinkIntent('', NOW), null)
  assert.equal(verifyGoogleLinkIntent(undefined, NOW), null)
  assert.equal(verifyGoogleLinkIntent(null, NOW), null)
})

test('the connect outcome never re-links an identity owned by another account', () => {
  assert.equal(linkIntentOutcome('me', null), 'link', 'an unlinked identity may be linked')
  assert.equal(linkIntentOutcome('me', 'me'), 'connected', 'already mine is a no-op success')
  assert.equal(linkIntentOutcome('me', 'someone-else'), 'inuse', 'owned by another account: refuse')
})

test('the dangerous email-match linking stays off in the auth config', () => {
  const auth = read('../auth.ts')
  assert.ok(!auth.includes('allowDangerousEmailAccountLinking: true'), 'auth.ts must not re-enable dangerous linking')
})

test('the login door maps the not-linked error to the collision message', () => {
  const login = read('../app/login/page.tsx')
  assert.ok(login.includes('OAuthAccountNotLinked'), 'the login page handles the OAuthAccountNotLinked error')
  assert.ok(login.includes('connect Google'), 'the message points at connecting Google in settings afterwards')
})

// The resolver is the callback's only door to an intent: the token
// must verify AND the request's session JWT must decode to the same
// account. These mint real Auth.js session JWTs with next-auth/jwt.
const RESOLVER_SECRET = 'resolver-test-secret'

async function sessionPairs(userId: string, base = 'authjs.session-token') {
  const token = await encode({ token: { id: userId, sub: userId }, secret: RESOLVER_SECRET, salt: base })
  return [{ name: base, value: token }]
}

test('the resolver honours an intent only for the session that owns it', async () => {
  const intent = googleLinkIntent('user-123', '/account', NOW)
  const cookies = [{ name: GOOGLE_LINK_COOKIE, value: intent }, ...(await sessionPairs('user-123'))]
  assert.deepEqual(await resolveGoogleLinkIntent(cookies, RESOLVER_SECRET, NOW), { userId: 'user-123', returnTo: '/account', sessionVersion: 0 })
})

test('the resolver ignores an intent when the session belongs to someone else', async () => {
  const intent = googleLinkIntent('user-123', '/account', NOW)
  const cookies = [{ name: GOOGLE_LINK_COOKIE, value: intent }, ...(await sessionPairs('user-999'))]
  assert.equal(await resolveGoogleLinkIntent(cookies, RESOLVER_SECRET, NOW), null, 'a borrowed or leftover intent never arbitrates')
})

test('the resolver ignores an intent with no decodable session behind it', async () => {
  const intent = googleLinkIntent('user-123', '/account', NOW)
  const intentOnly = [{ name: GOOGLE_LINK_COOKIE, value: intent }]
  assert.equal(await resolveGoogleLinkIntent(intentOnly, RESOLVER_SECRET, NOW), null, 'no session cookie at all')
  const junk = [...intentOnly, { name: 'authjs.session-token', value: 'not-a-jwt' }]
  assert.equal(await resolveGoogleLinkIntent(junk, RESOLVER_SECRET, NOW), null, 'a junk cookie with the right name is not a session')
  const wrongSecret = [{ name: GOOGLE_LINK_COOKIE, value: intent }, ...(await sessionPairs('user-123'))]
  assert.equal(await resolveGoogleLinkIntent(wrongSecret, 'a-different-secret', NOW), null, 'a session minted under another secret does not decode')
})

test('the resolver reads a chunked session cookie', async () => {
  const intent = googleLinkIntent('user-123', '/promoter/settings', NOW)
  const [pair] = await sessionPairs('user-123', '__Secure-authjs.session-token')
  const half = Math.ceil(pair.value.length / 2)
  const cookies = [
    { name: GOOGLE_LINK_COOKIE, value: intent },
    { name: `${pair.name}.1`, value: pair.value.slice(half) },
    { name: `${pair.name}.0`, value: pair.value.slice(0, half) },
  ]
  assert.deepEqual(await resolveGoogleLinkIntent(cookies, RESOLVER_SECRET, NOW), { userId: 'user-123', returnTo: '/promoter/settings', sessionVersion: 0 })
})

test('a password reset severs the account’s Google link in the same transaction', () => {
  const flow = read('./account-flow.ts')
  const reset = flow.slice(flow.indexOf('export async function resetPassword'))
  // Google and Apple alike: a planted provider identity must not
  // survive the account reclaim, whichever provider planted it.
  assert.ok(reset.includes("prisma.account.deleteMany({ where: { userId: row.userId, provider: { in: ['google', 'apple'] } } })"), 'resetPassword deletes the Google (and Apple) Account rows')
})

test('the resolver carries the sessionVersion the session was minted under', async () => {
  // The connect arbitration revalidates this against the row: a
  // session minted before a password change/reset (which bumps
  // sessionVersion and severs provider links) must not re-link.
  const intent = googleLinkIntent('user-123', '/account', NOW)
  const token = await encode({ token: { id: 'user-123', sub: 'user-123', sv: 7 }, secret: RESOLVER_SECRET, salt: 'authjs.session-token' })
  const cookies = [{ name: GOOGLE_LINK_COOKIE, value: intent }, { name: 'authjs.session-token', value: token }]
  assert.deepEqual(await resolveGoogleLinkIntent(cookies, RESOLVER_SECRET, NOW), {
    userId: 'user-123', returnTo: '/account', sessionVersion: 7,
  })
  const auth = read('../auth.ts')
  assert.ok(auth.includes('owner.sessionVersion !== intent.sessionVersion'), 'connect revalidates sessionVersion')
  assert.ok(auth.includes('row.sessionVersion !== session.sessionVersion'), 'stale session without intent is refused too')
})

test('hasSessionCookie sees whole and chunked session cookies, not cleared ones', () => {
  assert.equal(hasSessionCookie([]), false)
  assert.equal(hasSessionCookie([{ name: 'other', value: 'x' }]), false)
  assert.equal(hasSessionCookie([{ name: 'authjs.session-token', value: '' }]), false)
  assert.equal(hasSessionCookie([{ name: 'authjs.session-token', value: 'abc' }]), true)
  assert.equal(hasSessionCookie([{ name: '__Secure-authjs.session-token.0', value: 'abc' }]), true)
  assert.deepEqual(
    sessionCookieNames([
      { name: 'authjs.session-token.0', value: 'a' },
      { name: 'authjs.session-token.1', value: 'b' },
      { name: 'other', value: 'x' },
    ]),
    ['authjs.session-token.0', 'authjs.session-token.1'],
  )
})

test('a refused __Secure session cookie clears with the attributes the browser demands', () => {
  // Without Secure the browser drops the clear of a __Secure-
  // cookie, the refused cookie survives, and Google sign-in loops
  // into the same fail-closed refusal forever.
  for (const production of [true, false]) {
    assert.deepEqual(cookieClearOptions('__Secure-authjs.session-token', production), {
      path: '/',
      maxAge: 0,
      httpOnly: true,
      sameSite: 'lax',
      secure: true,
    })
    assert.equal(cookieClearOptions('__Secure-authjs.session-token.0', production).secure, true, 'chunks too')
    assert.equal(cookieClearOptions('__Host-authjs.session-token', production).secure, true)
  }
  assert.equal(cookieClearOptions('authjs.session-token', true).secure, true, 'production clears secure')
  assert.equal(cookieClearOptions('authjs.session-token', false).secure, false, 'local http dev still clears')
  assert.equal(cookieClearOptions(GOOGLE_LINK_COOKIE, true).secure, true)
  // And auth.ts actually clears through the helper — no bare clear
  // of a session cookie remains to be dropped by the browser.
  const auth = read('../auth.ts')
  assert.ok(auth.includes('cookieClearOptions(name, secureCookies)'), 'refused session clear carries attributes')
  assert.ok(!auth.includes("store.set(name, '', { path: '/', maxAge: 0 })"), 'no bare session clear')
})

test('the clear serialises as a real Set-Cookie header with the attributes in order', () => {
  // The options object is pinned above; this pins what the browser
  // actually receives — name, empty value, then Path, Max-Age,
  // Secure, HttpOnly, SameSite — so a framework serialisation
  // change that dropped or reordered an attribute fails here.
  const res = NextResponse.json({ ok: true })
  res.cookies.set('__Secure-authjs.session-token', '', cookieClearOptions('__Secure-authjs.session-token', false))
  res.cookies.set('__Secure-authjs.session-token.0', '', cookieClearOptions('__Secure-authjs.session-token.0', false))
  const headers = res.headers.getSetCookie()
  assert.deepEqual(headers, [
    '__Secure-authjs.session-token=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=lax',
    '__Secure-authjs.session-token.0=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=lax',
  ])
  // A non-prefixed local clear carries no Secure it cannot honour.
  const local = NextResponse.json({ ok: true })
  local.cookies.set('authjs.session-token', '', cookieClearOptions('authjs.session-token', false))
  assert.deepEqual(local.headers.getSetCookie(), [
    'authjs.session-token=; Path=/; Max-Age=0; HttpOnly; SameSite=lax',
  ])
})
