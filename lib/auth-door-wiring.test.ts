import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// Wiring pins for the PR #778 red follow-up: the decisions are
// unit-pinned in their own modules; these assert the doors actually
// call them, in the order the security argument needs. Source-shape
// assertions, the google-link.test.ts pattern — a refactor that
// drops a call fails here instead of silently reopening the hole.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('changePassword reserves both counters before bcrypt and refunds only on success', () => {
  const flow = read('./account-flow.ts')
  const change = flow.slice(flow.indexOf('export async function changePassword'))
  const reserve = change.indexOf('reservePasswordChangeAttempt(user.id, ip)')
  const compare = change.indexOf('bcrypt.compare(input.current, row.password)')
  assert.ok(reserve > -1 && compare > -1 && reserve < compare, 'reservation precedes the compare')
  assert.ok(change.includes('await reservation.refund()'), 'success refunds the reservation')
  assert.ok(
    change.indexOf('await reservation.refund()') > compare,
    'refund only after the compare verdict',
  )
  // The check-then-record shape that parallel guesses walked around
  // is gone from the flow, and a counter error is an honest 503.
  assert.ok(!change.includes('checkPasswordChangeThrottle'), 'no peek-then-record')
  assert.ok(!change.includes('recordPasswordChangeFailure'), 'no record-after-failure')
  assert.ok(change.includes('status: 503'), 'counter error fails closed, honestly')
  // confirm: explicit null is a mismatch at the core, not a skip.
  assert.ok(change.includes('input.confirm !== undefined && input.confirm !== input.next'))
})

test('the reservation takes account then IP atomically and fails closed', () => {
  const limit = read('./login-rate-limit.ts')
  const upload = read('./upload-rate-limit.ts')
  const reserve = limit.slice(limit.indexOf('export async function reservePasswordChangeAttempt'))
  const accountTake = reserve.indexOf('takeRateLimit(accountKey')
  const ipTake = reserve.indexOf('takeRateLimit(ipKey')
  assert.ok(accountTake > -1 && ipTake > accountTake, 'account take precedes IP take')
  assert.ok(reserve.includes('refundWithRetry(accountKey, account.windowStart)'), 'IP refusal refunds the account take')
  assert.ok(limit.includes('async function refundWithRetry'), 'refunds retry a transient store error')
  assert.ok(limit.includes('attempt <= 3'), 'refund retry is bounded')
  // The retry is idempotent: one refund id per logical refund,
  // minted before the loop, and the decrement rides a one-shot
  // marker — an ambiguous store error cannot refund twice.
  const refundFn = limit.slice(limit.indexOf('async function refundWithRetry'))
  assert.ok(
    refundFn.indexOf('const refundId = randomUUID()') < refundFn.indexOf('for (let attempt'),
    'refund id minted once, before the retry loop',
  )
  assert.ok(refundFn.includes('refundRateLimit(key, windowStart, refundId)'), 'every attempt reuses the id')
  assert.ok(upload.includes('ON CONFLICT ("key") DO NOTHING'), 'marker insert is one-shot')
  assert.ok(upload.includes('EXISTS (SELECT 1 FROM marker)'), 'only the marker winner decrements')
  assert.ok(reserve.includes('unavailable: true'), 'counter error is unavailable, never allowed')
  assert.ok(!limit.includes('export async function checkPasswordChangeThrottle'), 'peek judge removed')
  assert.ok(!limit.includes('export async function recordPasswordChangeFailure'), 'record-after removed')
  assert.ok(upload.includes('export async function refundRateLimit'), 'exact-window refund exists')
  assert.ok(upload.includes('"windowStart" = ${windowStart}'), 'refund only inside its own window')
})

test('every account-surface door is discovered and reads its body through the capped reader', () => {
  // Discovery, not a hardcoded door list: walk the account
  // surfaces and classify every route found. A new authenticated
  // door that buffers its body unbounded — or a mutating door
  // nobody classified — fails here instead of slipping past a
  // list that only ever asserted itself.
  const apiRoot = fileURLToPath(new URL('../app/api/', import.meta.url))
  const surfaces = ['auth', 'app/v1', 'me', 'legal']
  const discovered: string[] = []
  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(dir, entry.name), childRel)
      else if (entry.name === 'route.ts') discovered.push(childRel)
    }
  }
  for (const surface of surfaces) walk(join(apiRoot, surface), surface)
  discovered.push('signup/route.ts')
  // Walk sanity: the enumeration really reached the known doors
  // (a broken walk must fail, not vacuously pass).
  for (const critical of [
    'auth/login/route.ts',
    'app/v1/auth/logout/route.ts',
    'app/v1/me/close/route.ts',
    'app/v1/me/birth-year/route.ts',
    'app/v1/me/profile/route.ts',
    'me/route.ts',
    'me/close/route.ts',
    'me/google/route.ts',
    'legal/accept/route.ts',
    'signup/route.ts',
  ]) {
    assert.ok(discovered.includes(critical), `discovery reached ${critical}`)
  }
  assert.ok(discovered.length >= 41, `discovery enumerated the surfaces (${discovered.length} routes)`)
  // Mutating doors that deliberately read no body at all. Any
  // other mutating route must go through the capped reader; a
  // new no-body door is added here with its reason, consciously.
  const noBodyDoors = new Map([
    ['auth/[...nextauth]/route.ts', 'Auth.js core owns the body'],
    ['me/google/clear/route.ts', 'burns a cookie, reads no body'],
    ['me/profile-gate/route.ts', 'dismissal write, reads no body'],
    ['me/verify-banner/route.ts', 'dismissal write, reads no body'],
    ['me/digest-preview/route.ts', 'preview send, reads no body'],
    ['me/watchlist-preview/route.ts', 'preview send, reads no body'],
    ['app/v1/me/verify-email/route.ts', 'resend, reads no body'],
  ])
  for (const rel of discovered) {
    const route = readFileSync(join(apiRoot, rel), 'utf8')
    assert.ok(
      !/(?:await|=|return)\s+(?:req|request)\.(?:json|text|arrayBuffer|formData)\s*\(/.test(route),
      `${rel} never buffers an unbounded body`,
    )
    const mutating = /export async function (?:POST|PUT|PATCH|DELETE)\b/.test(route)
    if (!mutating) continue
    if (noBodyDoors.has(rel)) {
      assert.ok(!route.includes('readJsonBodyCapped'), `${rel} stays body-free (${noBodyDoors.get(rel)})`)
      continue
    }
    assert.ok(route.includes('readJsonBodyCapped(req,'), `${rel} reads through the capped reader`)
    assert.ok(route.includes("from '@/lib/request-body'"), `${rel} caps come from lib/request-body`)
  }
  // Apple/Google: the attempt cap is taken before the body is read,
  // so an oversized flood still spends attempt allowance.
  for (const path of ['../app/api/app/v1/auth/apple/route.ts', '../app/api/app/v1/auth/google/route.ts']) {
    const route = read(path)
    const attempt = route.indexOf('Attempt(loginRequestIp(req))')
    const body = route.indexOf('readJsonBodyCapped(req,')
    assert.ok(attempt > -1 && body > attempt, `${path} takes its attempt cap first`)
  }
  // Password doors authenticate before reading the body.
  const webPassword = read('../app/api/me/password/route.ts')
  assert.ok(webPassword.indexOf('getSessionUser()') < webPassword.indexOf('readJsonBodyCapped(req,'))
  const appPassword = read('../app/api/app/v1/me/password/route.ts')
  assert.ok(appPassword.indexOf('authenticateAppRequest(req)') < appPassword.indexOf('readJsonBodyCapped(req,'))
  // Adjacent authenticated doors refuse an oversized body honestly
  // (413) instead of falling through as an empty-body success:
  // a profile no-op, a defaulted legal acceptance, a close that
  // never read its confirmation.
  for (const path of [
    '../app/api/me/close/route.ts',
    '../app/api/app/v1/me/close/route.ts',
    '../app/api/app/v1/me/birth-year/route.ts',
    '../app/api/app/v1/me/profile/route.ts',
    '../app/api/me/route.ts',
    '../app/api/legal/accept/route.ts',
    '../app/api/me/google/route.ts',
  ]) {
    const route = read(path)
    assert.ok(route.includes('capped.tooLarge'), `${path} judges the oversize verdict`)
    assert.ok(route.includes('413'), `${path} refuses oversized honestly`)
  }
  // Logout revokes a token parseable inside the bound and refuses
  // honestly otherwise — never { ok: true } over a live token.
  const logout = read('../app/api/app/v1/auth/logout/route.ts')
  assert.ok(logout.includes("salvageJsonStringField(capped.prefix, 'refreshToken'"), 'logout salvages within the bound')
  assert.ok(logout.includes('revokeAppRefreshToken(me.id, raw)'), 'logout revokes what it parsed')
  assert.ok(logout.indexOf('if (!raw)') < logout.indexOf('await revokeAppRefreshToken'), 'no token, no success claim')
})

test('forgot doors take both caps on every path, including schema refusal', () => {
  const flow = read('./account-flow.ts')
  const door = flow.slice(flow.indexOf('export async function forgotPasswordDoor'))
  assert.ok(door.includes("takeAuthAttempt(forgotIpKey(ip ?? 'unknown')"), 'IP cap always taken')
  assert.ok(door.includes('takeAuthAttempt(forgotEmailKey(email)'), 'email cap always taken')
  assert.ok(!door.includes("normalised.includes('@')"), 'no spelling-based cap skip')
  for (const path of ['../app/api/auth/forgot-password/route.ts', '../app/api/app/v1/auth/forgot-password/route.ts']) {
    const route = read(path)
    assert.ok(route.includes('forgotPasswordDoor('), `${path} goes through the shared door`)
    assert.ok(route.includes('parsedBody.ok,'), `${path} passes schema verdict as the issue flag`)
    assert.ok(!route.includes('if (!parsedBody.ok) return'), `${path} has no cap-free schema exit`)
  }
})

test('provider stamps reach the payload only when the DB write landed', () => {
  const google = read('../app/api/app/v1/auth/google/route.ts')
  assert.ok(google.includes('user = { ...user, emailVerified: stamped }'))
  assert.ok(google.includes('reread?.emailVerified'), 'zero-row stamp rereads the concurrent verify')
  const apple = read('./app-auth-account.ts')
  assert.ok(apple.includes('if (written && written.count === 1)'), 'apple stamp gated on the write')
  assert.ok(apple.includes('reread?.emailVerified'), 'apple zero-row stamp rereads')
})

test('a mail failure burns the token but retains its hourly-cap slot', () => {
  const flow = read('./account-flow.ts')
  const issue = flow.slice(flow.indexOf('export async function issueAuthLink'), flow.indexOf('export async function requestPasswordReset'))
  assert.ok(issue.includes('data: { usedAt: new Date() }'), 'token burned on mail failure')
  assert.ok(issue.includes('attempt <= 3'), 'the burn is retried, bounded')
  assert.ok(issue.includes('usedAt: null'), 'burn retry is a no-op once landed')
  assert.ok(!issue.includes('authToken.delete'), 'row retained so the attempt keeps counting')
})

test('connect-Google revalidates sessionVersion before core can link', () => {
  const auth = read('../auth.ts')
  assert.ok(auth.includes('owner.sessionVersion !== intent.sessionVersion'), 'intent path revalidates')
  assert.ok(auth.includes('row.sessionVersion !== session.sessionVersion'), 'stale-session path revalidates')
  assert.ok(auth.includes('google=expired'), 'stale connect refused inside settings')
  const link = read('./google-link.ts')
  assert.ok(link.includes('sessionVersion: session.sessionVersion'), 'resolver carries the minted version')
})

test('no-intent sever fails closed and the link is sessionVersion-guarded atomically', () => {
  const auth = read('../auth.ts')
  assert.ok(auth.includes('hasSessionCookie(pairs)'), 'cookie presence is judged, not just decodability')
  assert.ok(auth.includes('!session || row === undefined || row === null'), 'undecodable, lookup error and vanished row all refuse')
  assert.ok(auth.includes('armGoogleLinkGuard({ userId: intent.userId'), 'intent path arms the guard')
  assert.ok(auth.includes('armGoogleLinkGuard({ userId: session.userId'), 'no-intent path arms the guard')
  assert.ok(auth.includes('runWithGoogleLinkGuardStore(() => nextAuth.handlers.POST(req))'), 'handlers run inside the guard store')
  assert.ok(auth.includes('where: { id: guard.userId, sessionVersion: guard.sessionVersion }'), 'link re-checks sessionVersion in its transaction')
  assert.ok(auth.includes('locked.count !== 1'), 'zero-row lock refuses the link')
  const adapter = read('./auth-adapter.ts')
  assert.ok(adapter.includes('AsyncLocalStorage'), 'guard rides an async-local store')
  assert.ok(adapter.includes('account.userId !== guard.userId'), 'guarded link only onto the validated account')
  const link = read('./google-link.ts')
  assert.ok(link.includes('export function hasSessionCookie'), 'presence helper exists')
})

test('forgot issuance stops on a counter error, same generic answer', () => {
  const flow = read('./account-flow.ts')
  const door = flow.slice(flow.indexOf('export async function forgotPasswordDoor'))
  assert.ok(door.includes('ipAttempt.unavailable'), 'IP counter error stops issuance')
  assert.ok(door.includes('emailAttempt.unavailable'), 'email counter error stops issuance')
  const limit = read('./login-rate-limit.ts')
  assert.ok(limit.includes('unavailable: true'), 'counter error is visible in the verdict')
})
