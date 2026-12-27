import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  guardShouldRevalidate,
  isAgeGateOpenPath,
  refreshAgeStateAfterDeclaration,
  sessionUserNeedsAgeGate,
} from './age-gate-shared'

const noSleep = async () => {}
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

test('the guard revalidates at most once per pathname', () => {
  const base = { pathname: '/events', revalidatedPathname: null, revalidatingPathname: null, bouncedPathname: null }
  assert.equal(guardShouldRevalidate(base), true)
  // Already done, in flight, or already bounced: never again for this pathname.
  assert.equal(guardShouldRevalidate({ ...base, revalidatedPathname: '/events' }), false)
  assert.equal(guardShouldRevalidate({ ...base, revalidatingPathname: '/events' }), false)
  assert.equal(guardShouldRevalidate({ ...base, bouncedPathname: '/events' }), false)
  // A different pathname gets its own single revalidation.
  assert.equal(guardShouldRevalidate({ ...base, pathname: '/local', revalidatedPathname: '/events' }), true)
})

test('guard: a revalidation that returns adult means no bounce', async () => {
  // The split-brain case: the visible session is stale
  // ('unascertained') but the account row already has the year, so
  // the forced revalidation — the trigger-'update' re-read — reports
  // the settled state and the guard must stand down.
  const staleUser = { ageState: 'unascertained', role: 'CONSUMER' }
  assert.equal(sessionUserNeedsAgeGate(staleUser), true)
  assert.equal(guardShouldRevalidate({ pathname: '/', revalidatedPathname: null, revalidatingPathname: null, bouncedPathname: null }), true)
  const outcome = await refreshAgeStateAfterDeclaration(async () => sessionWith('adult'), { sleep: noSleep })
  assert.equal(outcome.outcome, 'ascertained')
  // The bounce decision reads the FRESH user, never the stale one.
  const freshUser = { ageState: 'adult', role: 'CONSUMER' }
  assert.equal(sessionUserNeedsAgeGate(freshUser), false)
})

test('guard: a revalidation that still returns unascertained means the bounce stands', async () => {
  const outcome = await refreshAgeStateAfterDeclaration(async () => sessionWith('unascertained'), { sleep: noSleep })
  assert.equal(outcome.outcome, 'still-unascertained')
  const freshUser = { ageState: 'unascertained', role: 'PROMOTER' }
  assert.equal(sessionUserNeedsAgeGate(freshUser), true)
})

test('form ordering: PATCH first, then the confirmed refresh, then navigation', async () => {
  const events: string[] = []
  const patch = async () => { events.push('patch') }
  const update = async () => { events.push('update'); return sessionWith('adult') }
  const navigate = () => { events.push('navigate') }
  // The sequence components/age-gate.tsx runs on submit: the PATCH
  // must succeed before any refresh, and navigation happens only
  // once the refresh confirms a settled state.
  await patch()
  const outcome = await refreshAgeStateAfterDeclaration(update, { sleep: noSleep })
  if (outcome.outcome === 'ascertained') navigate()
  assert.deepEqual(events, ['patch', 'update', 'navigate'])
})

test('form: no navigation while the refresh cannot confirm the declaration', async () => {
  const events: string[] = []
  const update = async () => { events.push('update'); return sessionWith('unascertained') }
  const outcome = await refreshAgeStateAfterDeclaration(update, { sleep: noSleep })
  if (outcome.outcome === 'ascertained') events.push('navigate')
  assert.equal(outcome.outcome, 'still-unascertained')
  assert.equal(outcome.attempts, 3)
  assert.deepEqual(events, ['update', 'update', 'update'])
})

test('the refresh retries a racing first answer and stops once settled', async () => {
  let calls = 0
  const outcome = await refreshAgeStateAfterDeclaration(async () => {
    calls += 1
    return sessionWith(calls < 2 ? 'unascertained' : 'adult')
  }, { sleep: noSleep })
  assert.deepEqual(outcome, { outcome: 'ascertained', ageState: 'adult', attempts: 2 })
  assert.equal(calls, 2)
})

test('the refresh survives a rejected update() and still confirms a later one', async () => {
  let calls = 0
  const outcome = await refreshAgeStateAfterDeclaration(async () => {
    calls += 1
    if (calls === 1) throw new Error('network drop')
    return sessionWith('child', 'PROMOTER')
  }, { sleep: noSleep })
  assert.deepEqual(outcome, { outcome: 'ascertained', ageState: 'child', attempts: 2 })
})

test('a refresh that never yields a session reports no-session, never ascertained', async () => {
  const outcome = await refreshAgeStateAfterDeclaration(async () => null, { sleep: noSleep })
  assert.equal(outcome.outcome, 'no-session')
  assert.equal(outcome.attempts, 3)
})
