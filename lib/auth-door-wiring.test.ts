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
    ['app/v1/me/following/route.ts', 'GET door; POST is an explicit no-store 405, reads no body'],
    ['app/v1/promoters/[id]/route.ts', 'public GET door; POST is an explicit no-store 405, reads no body'],
    ['app/v1/venues/[id]/route.ts', 'public GET door; POST is an explicit no-store 405, reads no body'],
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
      assert.ok(!/readJsonBody(?:Char)?Capped/.test(route), `${rel} stays body-free (${noBodyDoors.get(rel)})`)
      continue
    }
    assert.ok(/readJsonBody(?:Char)?Capped\(req(?:\.clone\(\))?,/.test(route), `${rel} reads through a capped reader`)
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
  assert.ok(logout.indexOf('if (!raw)') < logout.indexOf('revokeAppRefreshToken(me.id, raw)'), 'no token, no success claim')
  assert.ok(logout.includes('deleted === 0'), 'a salvaged token answers ok only when a row actually burned')
  // Scalar/array bodies at the defaulting doors refuse instead of
  // minting/recording on a defaulted value.
  for (const path of ['../app/api/me/google/route.ts', '../app/api/legal/accept/route.ts']) {
    const route = read(path)
    assert.ok(route.includes('Array.isArray(capped.value)'), `${path} refuses a scalar/array body`)
  }
  // Collections/itinerary keep character semantics through the
  // char-capped reader — never a 3x byte loosening.
  for (const path of ['../app/api/me/collections/route.ts', '../app/api/me/itinerary/route.ts']) {
    const route = read(path)
    assert.ok(route.includes('readJsonBodyCharCapped(req, MAX_BODY_CHARS)'), `${path} caps by characters`)
    assert.ok(!route.includes('MAX_BODY_CHARS * 3'), `${path} has no byte-cap loosening`)
  }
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

test('the refund marker rides a real unique index, in schema and provisioning SQL alike', () => {
  // ON CONFLICT ("key") DO NOTHING is only a one-shot marker if
  // "key" is unique. Pin the uniqueness the SQL argument rests on
  // in both places it is declared, so a schema or provisioning
  // drift that dropped it fails here instead of silently turning
  // the idempotent refund back into a double refund.
  const schema = read('../prisma/schema.prisma')
  const model = schema.slice(schema.indexOf('model UploadRateLimit'), schema.indexOf('}', schema.indexOf('model UploadRateLimit')))
  assert.ok(/key\s+String\s+@id/.test(model), 'UploadRateLimit.key is the primary key in the schema')
  const sql = read('../prisma/sql/20261231_ensure_aux_tables.sql')
  assert.ok(sql.includes('CONSTRAINT "UploadRateLimit_pkey" PRIMARY KEY ("key")'), 'provisioning SQL creates the key primary key')
  const upload = read('./upload-rate-limit.ts')
  assert.ok(upload.includes('ON CONFLICT ("key") DO NOTHING'), 'the marker conflict target is that unique key')
})

test('every app/api route is enumerated: handler forms, reader forms and cap values, exact counts', () => {
  // The account-surface classification above only ever saw its own
  // surfaces, in one handler spelling, through one reader spelling.
  // This census walks ALL of app/api and pins the exact shape of
  // the whole tree: a new route, a handler spelled a new way
  // (const/destructured/re-export), a body read through a new form
  // (clone, alias, arrayBuffer), or a cap value changed or added
  // fails here and must be classified consciously, with the counts
  // updated in the same change.
  const apiRoot = fileURLToPath(new URL('../app/api/', import.meta.url))
  const routes: string[] = []
  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) walk(join(dir, entry.name), childRel)
      else if (entry.name === 'route.ts') routes.push(childRel)
    }
  }
  walk(apiRoot, '')
  assert.equal(routes.length, 190, 'route count')
  const handlerForms: Record<string, number> = {}
  const methods: Record<string, number> = {}
  const readerForms: Record<string, number> = {}
  const capArgs: Record<string, number> = {}
  const bump = (bag: Record<string, number>, key: string) => { bag[key] = (bag[key] ?? 0) + 1 }
  for (const rel of routes) {
    const src = readFileSync(join(apiRoot, rel), 'utf8')
    for (const m of src.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)) {
      bump(handlerForms, 'function'); bump(methods, m[1])
    }
    for (const m of src.matchAll(/export\s+const\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s*=/g)) {
      bump(handlerForms, 'const'); bump(methods, m[1])
    }
    for (const m of src.matchAll(/export\s+const\s*\{([^}]*)\}\s*=/g)) {
      for (const part of m[1].split(',')) {
        const name = part.trim().split(':').pop()?.trim() ?? ''
        if (['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(name)) {
          bump(handlerForms, 'destructured'); bump(methods, name)
        }
      }
    }
    for (const m of src.matchAll(/export\s*\{([^}]*)\}\s*from/g)) {
      for (const part of m[1].split(',')) {
        const name = part.trim().split(/\s+as\s+/).pop()?.trim() ?? ''
        if (['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(name)) {
          bump(handlerForms, 'reexport'); bump(methods, name)
        }
      }
    }
    for (const m of src.matchAll(/\breq\.(json|text|arrayBuffer|formData|blob|clone)\s*\(/g)) bump(readerForms, `req.${m[1]}`)
    for (const m of src.matchAll(/\brequest\.(json|text|arrayBuffer|formData|blob|clone)\s*\(/g)) bump(readerForms, `request.${m[1]}`)
    for (const m of src.matchAll(/readJsonBodyCapped\(\s*req\s*,\s*([^)]+)\)/g)) {
      bump(readerForms, 'readJsonBodyCapped'); bump(capArgs, m[1].trim())
    }
    for (const m of src.matchAll(/readJsonBodyCharCapped\(\s*req(?:\.clone\(\))?\s*,\s*([^)]+)\)/g)) {
      bump(readerForms, 'readJsonBodyCharCapped'); bump(capArgs, m[1].trim())
    }
  }
  // +21 function handlers: explicit no-store PUT/PATCH/DELETE 405s on the
  // seven follow/public doors (RED #784 Low 4); +7 OPTIONS twins
  // (RED #785 follow-forward) so the framework default never answers.
  // +171 OPTIONS (RED #786): every account/sensitive/write door in
  // app/api carries an explicit OPTIONS 405 with Allow + no-store;
  // the nine public read doors are declared in
  // lib/options-census.test.ts. +2 OPTIONS (RED #787 M5): featured
  // and local-ads go are side-effect GETs, not public reads.
  // App collections (+1 route, +6 function handlers) peeks at
  // req.clone() through the char-capped reader, then delegates
  // the untouched original to the web collections handler.
  // App itinerary (+1 route, +6 function handlers) does the
  // same clone-peek through the char-capped reader, then
  // delegates the untouched original to the web itinerary
  // handler.
  assert.deepEqual(handlerForms, { function: 474, const: 6, destructured: 2 }, 'handler forms')
  assert.deepEqual(methods, { GET: 109, POST: 136, PUT: 11, PATCH: 23, DELETE: 17, HEAD: 1, OPTIONS: 185 }, 'handler methods')
  assert.deepEqual(
    readerForms,
    { 'req.json': 70, 'req.text': 3, 'req.formData': 5, 'req.clone': 2, readJsonBodyCapped: 31, readJsonBodyCharCapped: 4 },
    'reader forms',
  )
  assert.deepEqual(capArgs, {
    FORGOT_BODY_MAX_BYTES: 2,
    LOGIN_BODY_MAX_BYTES: 2,
    REGISTER_BODY_MAX_BYTES: 2,
    RESET_BODY_MAX_BYTES: 2,
    VERIFY_BODY_MAX_BYTES: 2,
    CLOSE_BODY_MAX_BYTES: 2,
    PASSWORD_CHANGE_BODY_MAX_BYTES: 2,
    PROFILE_BODY_MAX_BYTES: 2,
    SAVED_BODY_MAX_BYTES: 2,
    APPLE_BODY_MAX_BYTES: 1,
    GOOGLE_BODY_MAX_BYTES: 1,
    LOGOUT_BODY_MAX_BYTES: 1,
    REFRESH_BODY_MAX_BYTES: 1,
    REACTION_BODY_MAX_BYTES: 1,
    BIRTH_YEAR_BODY_MAX_BYTES: 1,
    LEGAL_ACCEPT_BODY_MAX_BYTES: 1,
    FOLLOWS_BODY_MAX_BYTES: 4,
    GOOGLE_LINK_BODY_MAX_BYTES: 1,
    MAX_BODY_CHARS: 4,
    MAX_BODY_BYTES: 1,
  }, 'cap arguments at every capped door')
  // The cap constants themselves, exact values: a loosened cap is
  // a conscious change to this table, never a quiet edit.
  const body = read('./request-body.ts')
  const constants: Record<string, number> = {}
  for (const m of body.matchAll(/export const (\w+_BODY_MAX_BYTES) = ([\d_]+)(?: \* 1024)?/g)) {
    constants[m[1]] = Number(m[2].replace(/_/g, '')) * (m[0].includes('* 1024') ? 1024 : 1)
  }
  assert.deepEqual(constants, {
    REGISTER_BODY_MAX_BYTES: 16 * 1024,
    FORGOT_BODY_MAX_BYTES: 8 * 1024,
    PASSWORD_CHANGE_BODY_MAX_BYTES: 16 * 1024,
    APPLE_BODY_MAX_BYTES: 16 * 1024,
    GOOGLE_BODY_MAX_BYTES: 16 * 1024,
    LOGIN_BODY_MAX_BYTES: 16 * 1024,
    RESET_BODY_MAX_BYTES: 16 * 1024,
    VERIFY_BODY_MAX_BYTES: 8 * 1024,
    REFRESH_BODY_MAX_BYTES: 8 * 1024,
    LOGOUT_BODY_MAX_BYTES: 8 * 1024,
    GOOGLE_LINK_BODY_MAX_BYTES: 4 * 1024,
    CLOSE_BODY_MAX_BYTES: 8 * 1024,
    BIRTH_YEAR_BODY_MAX_BYTES: 4 * 1024,
    PROFILE_BODY_MAX_BYTES: 32 * 1024,
    LEGAL_ACCEPT_BODY_MAX_BYTES: 4 * 1024,
    SAVED_BODY_MAX_BYTES: 8 * 1024,
    FOLLOWS_BODY_MAX_BYTES: 8 * 1024,
    REACTION_BODY_MAX_BYTES: 4 * 1024,
  }, 'cap constant values')
  // The two char caps, exact, in their routes.
  assert.ok(read('../app/api/me/collections/route.ts').includes('const MAX_BODY_CHARS = 4_000_000'))
  assert.ok(read('../app/api/me/itinerary/route.ts').includes('const MAX_BODY_CHARS = 1_000_000'))
})
