import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import {
  GUARD_MAX_USERLESS_REVALIDATIONS,
  guardShouldRevalidate,
  isAgeGateOpenPath,
  refreshAgeStateAfterDeclaration,
  sessionUserNeedsAgeGate,
} from './age-gate-shared'

const noSleep = async () => {}
// Wraps an update stub and records the argument of every call. H1
// shipped because the old stubs accepted any call shape: in
// next-auth 5.0.0-beta.32 a bare update() (argument undefined) is a
// plain GET refetch that the JWT cache answers, while only a
// data-carrying update({...}) POSTs with trigger 'update' and
// re-reads the account row. These tests pin the defined-argument
// property on every attempt.
const recordingUpdate = (impl: (call: number) => Promise<{ user: { ageState: string; role: string } } | null>) => {
  const args: unknown[] = []
  const update = async (data?: unknown) => {
    args.push(data)
    return impl(args.length)
  }
  return { update, args }
}
const assertAllCallsCarriedData = (args: unknown[]) => {
  assert.ok(args.length > 0, 'update was called at least once')
  for (const arg of args) assert.notEqual(arg, undefined, 'every update() call must carry a defined argument (update({})), never a bare update()')
}
// Mirrors OPEN_PATHS in components/age-gate.tsx: the legal pages, the
// auth doors and the age step itself stay open to a gated account.
const OPEN_PATHS = ['/age-check', '/login', '/signup', '/terms', '/privacy', '/disclaimer', '/legal', '/refunds', '/unsubscribe', '/digest/confirm', '/verify-email']
const sessionWith = (ageState: string, role = 'CONSUMER') => ({ user: { ageState, role } })

test('only an unascertained consumer or promoter needs the gate', () => {
  assert.equal(sessionUserNeedsAgeGate({ ageState: 'unascertained', role: 'CONSUMER' }), true)
  assert.equal(sessionUserNeedsAgeGate({ ageState: 'unascertained', role: 'PROMOTER' }), true)
  // Settled states are never gated, for either role.
  assert.equal(sessionUserNeedsAgeGate({ ageState: 'adult', role: 'CONSUMER' }), false)
  assert.equal(sessionUserNeedsAgeGate({ ageState: 'adult', role: 'PROMOTER' }), false)
  assert.equal(sessionUserNeedsAgeGate({ ageState: 'child', role: 'CONSUMER' }), false)
  // Operator-side roles and anonymous visitors are never gated.
  assert.equal(sessionUserNeedsAgeGate({ ageState: 'unascertained', role: 'ADMIN' }), false)
  assert.equal(sessionUserNeedsAgeGate({ ageState: 'unascertained', role: 'PARTNER' }), false)
  assert.equal(sessionUserNeedsAgeGate(null), false)
  assert.equal(sessionUserNeedsAgeGate(undefined), false)
  assert.equal(sessionUserNeedsAgeGate({}), false)
})

test('the legal pages, the auth doors and the age step itself stay open', () => {
  for (const p of ['/age-check', '/login', '/signup', '/terms', '/privacy', '/legal', '/refunds', '/unsubscribe', '/digest/confirm', '/verify-email']) {
    assert.equal(isAgeGateOpenPath(p, OPEN_PATHS), true, p)
  }
  assert.equal(isAgeGateOpenPath('/terms/promoters', OPEN_PATHS), true)
  assert.equal(isAgeGateOpenPath('/', OPEN_PATHS), false)
  assert.equal(isAgeGateOpenPath('/events', OPEN_PATHS), false)
  assert.equal(isAgeGateOpenPath('/account', OPEN_PATHS), false)
})

test('the guard revalidates at most once per pathname per episode', () => {
  const base = { pathname: '/events', revalidatedPathname: null, revalidatingPathname: null, bouncedPathname: null }
  assert.equal(guardShouldRevalidate(base), true)
  // Already done, in flight, or already bounced: never again for this pathname.
  assert.equal(guardShouldRevalidate({ ...base, revalidatedPathname: '/events' }), false)
  assert.equal(guardShouldRevalidate({ ...base, revalidatingPathname: '/events' }), false)
  assert.equal(guardShouldRevalidate({ ...base, bouncedPathname: '/events' }), false)
  // A different pathname gets its own single revalidation.
  assert.equal(guardShouldRevalidate({ ...base, pathname: '/local', revalidatedPathname: '/events' }), true)
})

test('the guard stops revalidating after the user-less bound for a pathname (N1)', () => {
  const base = { pathname: '/events', revalidatedPathname: null, revalidatingPathname: null, bouncedPathname: null }
  // Below the bound, a user-less answer may still be retried by a
  // later effect run (the M1 design); at the bound, the retries
  // stop for this episode, so a persistently user-less session
  // cannot churn session POSTs from a gated page.
  for (let n = 0; n < GUARD_MAX_USERLESS_REVALIDATIONS; n += 1) {
    assert.equal(guardShouldRevalidate({ ...base, userlessAttempts: n }), true, `attempts ${n}`)
  }
  assert.equal(guardShouldRevalidate({ ...base, userlessAttempts: GUARD_MAX_USERLESS_REVALIDATIONS }), false)
  assert.equal(guardShouldRevalidate({ ...base, userlessAttempts: GUARD_MAX_USERLESS_REVALIDATIONS + 5 }), false)
  // The count is per pathname: another page starts from zero.
  assert.equal(guardShouldRevalidate({ ...base, pathname: '/local', userlessAttempts: 0 }), true)
  // The older blocks still dominate at any count.
  assert.equal(guardShouldRevalidate({ ...base, revalidatedPathname: '/events', userlessAttempts: 0 }), false)
  assert.equal(guardShouldRevalidate({ ...base, bouncedPathname: '/events', userlessAttempts: 0 }), false)
  // An omitted count is the pre-N1 behaviour (no bound applied).
  assert.equal(guardShouldRevalidate(base), true)
})

test('guard: a revalidation that returns adult means no bounce', async () => {
  // The split-brain case: the visible session is stale
  // ('unascertained') but the account row already has the year, so
  // the forced revalidation — the trigger-'update' re-read — reports
  // the settled state and the guard must stand down.
  const staleUser = { ageState: 'unascertained', role: 'CONSUMER' }
  assert.equal(sessionUserNeedsAgeGate(staleUser), true)
  assert.equal(guardShouldRevalidate({ pathname: '/', revalidatedPathname: null, revalidatingPathname: null, bouncedPathname: null }), true)
  const rec = recordingUpdate(async () => sessionWith('adult'))
  const outcome = await refreshAgeStateAfterDeclaration(rec.update, { sleep: noSleep })
  assert.equal(outcome.outcome, 'ascertained')
  assertAllCallsCarriedData(rec.args)
  // The bounce decision reads the FRESH user, never the stale one.
  const freshUser = { ageState: 'adult', role: 'CONSUMER' }
  assert.equal(sessionUserNeedsAgeGate(freshUser), false)
})

test('guard: a revalidation that still returns unascertained means the bounce stands', async () => {
  const rec = recordingUpdate(async () => sessionWith('unascertained'))
  const outcome = await refreshAgeStateAfterDeclaration(rec.update, { sleep: noSleep })
  assert.equal(outcome.outcome, 'still-unascertained')
  assertAllCallsCarriedData(rec.args)
  const freshUser = { ageState: 'unascertained', role: 'PROMOTER' }
  assert.equal(sessionUserNeedsAgeGate(freshUser), true)
})

test('form ordering: PATCH first, then the confirmed refresh, then navigation', async () => {
  const events: string[] = []
  const patch = async () => { events.push('patch') }
  const rec = recordingUpdate(async () => { events.push('update'); return sessionWith('adult') })
  const update = rec.update
  const navigate = () => { events.push('navigate') }
  // The sequence components/age-gate.tsx runs on submit: the PATCH
  // must succeed before any refresh, and navigation happens only
  // once the refresh confirms a settled state.
  await patch()
  const outcome = await refreshAgeStateAfterDeclaration(update, { sleep: noSleep })
  if (outcome.outcome === 'ascertained') navigate()
  assert.deepEqual(events, ['patch', 'update', 'navigate'])
  assertAllCallsCarriedData(rec.args)
})

test('form: no navigation while the refresh cannot confirm the declaration', async () => {
  const events: string[] = []
  const rec = recordingUpdate(async () => { events.push('update'); return sessionWith('unascertained') })
  const outcome = await refreshAgeStateAfterDeclaration(rec.update, { sleep: noSleep })
  assertAllCallsCarriedData(rec.args)
  if (outcome.outcome === 'ascertained') events.push('navigate')
  assert.equal(outcome.outcome, 'still-unascertained')
  assert.equal(outcome.attempts, 3)
  assert.deepEqual(events, ['update', 'update', 'update'])
})

test('the refresh retries a racing first answer and stops once settled', async () => {
  const rec = recordingUpdate(async (call) => sessionWith(call < 2 ? 'unascertained' : 'adult'))
  const outcome = await refreshAgeStateAfterDeclaration(rec.update, { sleep: noSleep })
  assert.deepEqual(outcome, { outcome: 'ascertained', ageState: 'adult', attempts: 2 })
  assert.equal(rec.args.length, 2)
  assertAllCallsCarriedData(rec.args)
})

test('the refresh survives a rejected update() and still confirms a later one', async () => {
  const rec = recordingUpdate(async (call) => {
    if (call === 1) throw new Error('network drop')
    return sessionWith('child', 'PROMOTER')
  })
  const outcome = await refreshAgeStateAfterDeclaration(rec.update, { sleep: noSleep })
  assert.deepEqual(outcome, { outcome: 'ascertained', ageState: 'child', attempts: 2 })
  assertAllCallsCarriedData(rec.args)
})

test('a refresh whose every attempt rejects reports unreachable, not no-session', async () => {
  // A network drop or a CSRF refusal on every attempt proves
  // nothing about the session: the outcome must not be the one the
  // form answers with "your sign-in has ended" (PR #765 Low).
  const rec = recordingUpdate(async () => { throw new Error('network drop') })
  const outcome = await refreshAgeStateAfterDeclaration(rec.update, { sleep: noSleep })
  assert.equal(outcome.outcome, 'unreachable')
  assert.equal(outcome.attempts, 3)
  assertAllCallsCarriedData(rec.args)
})

test('a resolved-but-user-less refresh still reports no-session even if later attempts reject', async () => {
  // The session endpoint ANSWERED once and there was no session:
  // that is the genuine no-session case, and later rejections do
  // not downgrade it to unreachable.
  const rec = recordingUpdate(async (call) => {
    if (call === 1) return null
    throw new Error('network drop')
  })
  const outcome = await refreshAgeStateAfterDeclaration(rec.update, { sleep: noSleep })
  assert.equal(outcome.outcome, 'no-session')
  assert.equal(outcome.attempts, 3)
  assertAllCallsCarriedData(rec.args)
})

test('a refresh that never yields a session reports no-session, never ascertained', async () => {
  const rec = recordingUpdate(async () => null)
  const outcome = await refreshAgeStateAfterDeclaration(rec.update, { sleep: noSleep })
  assert.equal(outcome.outcome, 'no-session')
  assert.equal(outcome.attempts, 3)
  assertAllCallsCarriedData(rec.args)
})

test('every refresh attempt calls update with a defined argument, never bare (H1)', async () => {
  // The exact regression: refreshAgeStateAfterDeclaration used to
  // invoke the injected update with NO argument, which in next-auth
  // is the cached GET path — the stale token came straight back and
  // the declaration could never be confirmed. Pin the argument on
  // every attempt, including retries and the rejection path.
  const rec = recordingUpdate(async (call) => {
    if (call === 1) throw new Error('network drop')
    return sessionWith('unascertained')
  })
  const outcome = await refreshAgeStateAfterDeclaration(rec.update, { sleep: noSleep })
  assert.equal(outcome.attempts, 3)
  assert.equal(rec.args.length, 3)
  assertAllCallsCarriedData(rec.args)
})

test('only the settled states the server issues (adult, child) count as ascertained (L2)', async () => {
  // The ascertainment check is a whitelist, not "anything that is
  // not 'unascertained'": an unexpected string must never earn the
  // navigation.
  for (const bogus of ['pending', 'ADULT', 'verified', '']) {
    const outcome = await refreshAgeStateAfterDeclaration(async () => sessionWith(bogus), { sleep: noSleep })
    assert.equal(outcome.outcome, 'still-unascertained', `state ${JSON.stringify(bogus)} must not ascertain`)
  }
  for (const settled of ['adult', 'child']) {
    const outcome = await refreshAgeStateAfterDeclaration(async () => sessionWith(settled), { sleep: noSleep })
    assert.equal(outcome.outcome, 'ascertained', `state ${settled} must ascertain`)
  }
})

// The guard's call site (components/age-gate.tsx) previously had no
// unit coverage: the pure functions were pinned, but nothing checked
// the component actually wires them — that the revalidation goes
// through update({}) (never a bare update(), the H1 regression),
// that the user-less count reaches guardShouldRevalidate (N1), and
// that the form branches on 'no-session' explicitly, so an
// 'unreachable' refresh lands on the retry copy rather than the
// sign-in-ended copy. These pins read the component source; they
// fail if the wiring is removed or reshaped.
test('guard call site: the component wires the shared decisions as designed', () => {
  const source = readFileSync(new URL('../components/age-gate.tsx', import.meta.url), 'utf8')
  assert.match(source, /guardShouldRevalidate\(\{[^}]*userlessAttempts: userlessRevalidations\.current\?\.pathname === pathname \? userlessRevalidations\.current\.count : 0/, 'the guard call passes the live per-pathname count, not a constant')
  assert.match(source, /userlessRevalidations\.current = \{ pathname: target, count: \(prev\?\.pathname === target \? prev\.count : 0\) \+ 1 \}/, 'a user-less answer increments the count by one for its own pathname')
  assert.match(source, /pathname === '\/age-check'\) \{[^}]*userlessRevalidations\.current = null/, 'arriving at /age-check resets the count with the other guard refs')
  assert.match(source, /await update\(\{\}\)/, 'the guard revalidates through update({})')
  assert.doesNotMatch(source, /await update\(\s*\)/, 'no bare await update() call in the component')
  assert.match(source, /refresh\.outcome === 'no-session'/, "the form branches on 'no-session' explicitly")
  assert.match(source, /refreshAgeStateAfterDeclaration\(update\)/, 'the form refresh goes through the shared helper')
})
