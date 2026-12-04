import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import { gateLocalDismissKey, isGateLocallyDismissed, markGateLocallyDismissed, profileGateNeeded, shouldShowProfileGate } from './profile-gate-logic'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// Ruthless Audit v4, C2 (regression of v3 C6): with a fresh production
// account, the "Make it yours" step still ambushed the post-sign-up
// home landing as a full-screen modal, swallowed a home card's Save
// tap while it was up, and "Skip for now" — kept only in
// sessionStorage — did not survive the return visit. The v4 rules in
// lib/profile-gate-logic.ts are the fix: the step lives inline on the
// account page only, and a skip is recorded on the account.

test('profile gate is needed only for a consumer with no birth year', () => {
  assert.equal(profileGateNeeded({ role: 'CONSUMER', birthYear: null }), true)
  assert.equal(profileGateNeeded({ role: 'CONSUMER', birthYear: undefined }), true)
  // Completing the step ends the need permanently: the need is
  // derived from the account, so a saved birth year can never
  // re-trigger the card.
  assert.equal(profileGateNeeded({ role: 'CONSUMER', birthYear: 1990 }), false)
  assert.equal(profileGateNeeded({ role: 'PROMOTER', birthYear: null }), false)
  assert.equal(profileGateNeeded({ role: 'ADMIN', birthYear: null }), false)
  assert.equal(profileGateNeeded(null), false)
  assert.equal(profileGateNeeded(undefined), false)
})

test('a server-side skip hides the gate for good; the local record is only a fallback', () => {
  const base = { needed: true, serverDismissed: false, localDismissed: false }
  assert.equal(shouldShowProfileGate(base), true)
  // Once skipped on the account, the card never renders again for
  // that account — this is the v4 C2(a) requirement the session-only
  // v3 dismissal failed.
  assert.equal(shouldShowProfileGate({ ...base, serverDismissed: true }), false)
  assert.equal(shouldShowProfileGate({ ...base, localDismissed: true }), false)
  assert.equal(shouldShowProfileGate({ ...base, needed: false }), false)
})

test('the device-local fallback record round-trips and survives storage failure', () => {
  const store = new Map<string, string>()
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
  }
  assert.equal(isGateLocallyDismissed('c2-user-a', storage), false)
  markGateLocallyDismissed('c2-user-a', storage)
  assert.equal(store.get(gateLocalDismissKey('c2-user-a')), '1')
  assert.equal(isGateLocallyDismissed('c2-user-a', storage), true)
  const broken = {
    getItem: (): string | null => { throw new Error('blocked') },
    setItem: () => { throw new Error('blocked') },
  }
  markGateLocallyDismissed('c2-user-b', broken)
  assert.equal(isGateLocallyDismissed('c2-user-b', broken), false)
})

// The swallowed-tap state must be impossible, not unlikely: the step
// is a plain inline card on the account page. There is no dialog, no
// overlay and no global mount, so no layer exists that could pause a
// page or eat a tap aimed at Save, Plan or a card.
test('profile gate is an inline account card — no dialog, no overlay, no global mount', () => {
  const gate = read('../components/profile-gate.tsx')
  assert.doesNotMatch(gate, /DialogPrimitive/)
  assert.doesNotMatch(gate, /fixed inset-0/)
  assert.doesNotMatch(gate, /z-\[100\]/)
  assert.match(gate, /aria-label="Make it yours"/)
  const providers = read('../components/providers.tsx')
  assert.doesNotMatch(providers, /ProfileGate/)
  const account = read('../app/account/account-client.tsx')
  assert.match(account, /<ProfileGate user=\{me\}/)
})

test('skip persists on the account through the dedicated route', () => {
  const gate = read('../components/profile-gate.tsx')
  assert.match(gate, /fetch\('\/api\/me\/profile-gate', \{ method: 'POST' \}\)/)
  assert.match(gate, /readJson<\{ dismissed\?: boolean \}>\('\/api\/me\/profile-gate'\)/)
  const route = read('../app/api/me/profile-gate/route.ts')
  // The write targets the session user's own record only, and the
  // route is fail-safe until the additive column is live: it answers
  // persisted:false instead of ever 500ing over the missing column.
  assert.match(route, /profileGateDismissedAt: new Date\(\)/)
  assert.match(route, /where: \{ id: me\.id \}/)
  assert.match(route, /persisted: false/)
  const schema = read('../prisma/schema.prisma')
  assert.match(schema, /profileGateDismissedAt DateTime\?/)
})

test('completion still saves through /api/me, so the fields stay editable in Account', () => {
  const gate = read('../components/profile-gate.tsx')
  assert.match(gate, /fetch\('\/api\/me', \{ method: 'PATCH'/)
  assert.match(gate, /Skip for now/)
  assert.match(gate, /Save and Continue/)
})
