import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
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
  const reserve = limit.slice(limit.indexOf('export async function reservePasswordChangeAttempt'))
  const accountTake = reserve.indexOf('takeRateLimit(accountKey')
  const ipTake = reserve.indexOf('takeRateLimit(ipKey')
  assert.ok(accountTake > -1 && ipTake > accountTake, 'account take precedes IP take')
  assert.ok(reserve.includes('refundRateLimit(accountKey, account.windowStart)'), 'IP refusal refunds the account take')
  assert.ok(reserve.includes('unavailable: true'), 'counter error is unavailable, never allowed')
  assert.ok(!limit.includes('export async function checkPasswordChangeThrottle'), 'peek judge removed')
  assert.ok(!limit.includes('export async function recordPasswordChangeFailure'), 'record-after removed')
  const upload = read('./upload-rate-limit.ts')
  assert.ok(upload.includes('export async function refundRateLimit'), 'exact-window refund exists')
  assert.ok(upload.includes('"windowStart" = ${windowStart}'), 'refund only inside its own window')
})

test('every named account door reads its body through the capped reader before parsing', () => {
  const doors: [string, string][] = [
    ['../app/api/auth/forgot-password/route.ts', 'FORGOT_BODY_MAX_BYTES'],
    ['../app/api/app/v1/auth/forgot-password/route.ts', 'FORGOT_BODY_MAX_BYTES'],
    ['../app/api/me/password/route.ts', 'PASSWORD_CHANGE_BODY_MAX_BYTES'],
    ['../app/api/app/v1/me/password/route.ts', 'PASSWORD_CHANGE_BODY_MAX_BYTES'],
    ['../app/api/app/v1/auth/apple/route.ts', 'APPLE_BODY_MAX_BYTES'],
    ['../app/api/app/v1/auth/google/route.ts', 'GOOGLE_BODY_MAX_BYTES'],
    ['../app/api/signup/route.ts', 'REGISTER_BODY_MAX_BYTES'],
    ['../app/api/app/v1/auth/register/route.ts', 'REGISTER_BODY_MAX_BYTES'],
  ]
  for (const [path, cap] of doors) {
    const route = read(path)
    assert.ok(route.includes(`readJsonBodyCapped(req, ${cap})`), `${path} uses ${cap}`)
    assert.ok(!route.includes('req.json()'), `${path} never buffers an unbounded body`)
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
  assert.ok(google.includes('if (written && written.count === 1) user = { ...user, emailVerified: stamped }'))
  const apple = read('./app-auth-account.ts')
  assert.ok(apple.includes('if (written && written.count === 1)'), 'apple stamp gated on the write')
})

test('a mail failure burns the token but retains its hourly-cap slot', () => {
  const flow = read('./account-flow.ts')
  const issue = flow.slice(flow.indexOf('export async function issueAuthLink'), flow.indexOf('export async function requestPasswordReset'))
  assert.ok(issue.includes('data: { usedAt: new Date() }'), 'token burned on mail failure')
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
