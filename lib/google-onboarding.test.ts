import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { claimFirstDeclaration, creationStampDue, firstDeclarationEffects, type FirstDeclarationDb } from './google-onboarding'

// F1 (revised per the red review): the Google sign-up onboarding
// effects were dead in the signIn callback (core runs it before the
// row exists). These pin the pure decisions behind their new homes:
// the jwt creation stamp, and — deferred from creation per red H1 —
// the promoter role and welcome at the first birth-year declaration,
// with the welcome's claim made atomic per red M1.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('creationStampDue: only a brand-new Google sign-in with an explicit verified claim stamps', () => {
  assert.equal(creationStampDue({ provider: 'google', isNewUser: true, emailVerifiedClaim: true }), true)
  assert.equal(creationStampDue({ provider: 'google', isNewUser: true, emailVerifiedClaim: false }), false, 'RT-C16: a false claim never stamps')
  assert.equal(creationStampDue({ provider: 'google', isNewUser: true, emailVerifiedClaim: undefined }), false, 'RT-C16: a missing claim never stamps')
  assert.equal(creationStampDue({ provider: 'google', isNewUser: false, emailVerifiedClaim: true }), false, 'the connect flow (isNewUser false) keeps its own trust rule')
  assert.equal(creationStampDue({ provider: 'google', isNewUser: undefined, emailVerifiedClaim: true }), false)
  assert.equal(creationStampDue({ provider: 'credentials', isNewUser: true, emailVerifiedClaim: true }), false)
  assert.equal(creationStampDue({ provider: undefined, isNewUser: true, emailVerifiedClaim: true }), false)
})

const NOW = 1_700_000_000_000
const DAY_MS = 24 * 60 * 60 * 1000

const GOOGLE_ROW = {
  birthYear: null,
  password: null,
  role: 'CONSUMER',
  createdAt: new Date(NOW - 60_000),
  email: 'person@example.com',
  name: 'Person',
} as const

const OPTS = { roleIntent: 'PROMOTER', now: NOW, mailEnabled: true } as const

test('firstDeclarationEffects: a declared account gets no effects', () => {
  assert.deepEqual(firstDeclarationEffects({ ...GOOGLE_ROW, birthYear: 1990 }, OPTS), { applyPromoterRole: false, welcomeDue: false })
})

test('firstDeclarationEffects: a credentials account gets no effects', () => {
  assert.deepEqual(firstDeclarationEffects({ ...GOOGLE_ROW, password: 'a-hash' }, OPTS), { applyPromoterRole: false, welcomeDue: false }, 'a credentials account already got its welcome at the password door and chose its role there')
})

test('firstDeclarationEffects: a fresh Google CONSUMER with PROMOTER intent applies the role', () => {
  const effects = firstDeclarationEffects({ ...GOOGLE_ROW }, OPTS)
  assert.equal(effects.applyPromoterRole, true)
  assert.equal(effects.welcomeDue, true, 'the full-true case also sends the welcome')
})

test('firstDeclarationEffects: a stale creation time blocks the role', () => {
  const effects = firstDeclarationEffects({ ...GOOGLE_ROW, createdAt: new Date(NOW - DAY_MS - 1) }, OPTS)
  assert.equal(effects.applyPromoterRole, false, 'an intent older than the cookie window must not re-role a legacy account')
})

test('firstDeclarationEffects: an absent or other intent applies no role', () => {
  for (const roleIntent of [undefined, null, 'CONSUMER', 'promoter', 'garbage', '']) {
    const effects = firstDeclarationEffects({ ...GOOGLE_ROW }, { ...OPTS, roleIntent })
    assert.equal(effects.applyPromoterRole, false, `intent ${String(roleIntent)} must not apply the role`)
  }
})

test('firstDeclarationEffects: an account already PROMOTER needs no role applied, but the welcome is still evaluated', () => {
  const effects = firstDeclarationEffects({ ...GOOGLE_ROW, role: 'PROMOTER' }, OPTS)
  assert.equal(effects.applyPromoterRole, false)
  assert.equal(effects.welcomeDue, true)
})

test('firstDeclarationEffects: a PARTNER account gets no effects', () => {
  assert.deepEqual(firstDeclarationEffects({ ...GOOGLE_ROW, role: 'PARTNER' }, OPTS), { applyPromoterRole: false, welcomeDue: false })
})

test('firstDeclarationEffects: a QA address gets no welcome', () => {
  const effects = firstDeclarationEffects({ ...GOOGLE_ROW, email: 'outza-tester+qa-one@mail.grokbot.com' }, OPTS)
  assert.equal(effects.welcomeDue, false, 'QA accounts are never audience')
})

test('firstDeclarationEffects: mail off means no welcome', () => {
  const effects = firstDeclarationEffects({ ...GOOGLE_ROW }, { ...OPTS, mailEnabled: false })
  assert.equal(effects.welcomeDue, false)
})

function fakeClaimDb(count: number) {
  const calls: Array<{ where: { id: string; birthYear: null }; data: Record<string, unknown> }> = []
  const db: FirstDeclarationDb = {
    user: {
      updateMany: async (args) => {
        calls.push(args)
        return { count }
      },
    },
  }
  return { db, calls }
}

test('claimFirstDeclaration: the write is conditioned on birthYear still being null, with the exact data', async () => {
  const { db, calls } = fakeClaimDb(1)
  const data = { birthYear: 1990, role: 'PROMOTER' }
  const won = await claimFirstDeclaration(db, 'user-1', data)
  assert.equal(won, true, 'count 1 means this caller landed the declaration')
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].where, { id: 'user-1', birthYear: null })
  assert.equal(calls[0].data, data, 'the exact data object is passed through')
})

test('claimFirstDeclaration: count 0 means the claim was lost', async () => {
  const { db, calls } = fakeClaimDb(0)
  const won = await claimFirstDeclaration(db, 'user-1', { birthYear: 1990 })
  assert.equal(won, false, 'a concurrent declaration already landed — no effects may fire')
  assert.equal(calls.length, 1)
})

test('auth.ts wires the creation stamp and carries none of the creation-time onboarding', () => {
  const auth = read('../auth.ts')
  assert.ok(auth.includes('creationStampDue'), 'auth.ts gates the jwt creation stamp on creationStampDue')
  assert.ok(!auth.includes('createUser'), 'auth.ts no longer hooks creation — the role is deferred to the age step (red H1)')
  assert.ok(!auth.includes('recordAcceptance'), 'auth.ts no longer records acceptance in the (dead) sign-in path')
  assert.ok(!auth.includes('sendWelcome'), 'auth.ts no longer sends the welcome — it fires at the age gate')
  assert.ok(!auth.includes('applyPromoterIntent'), 'auth.ts no longer applies the promoter intent at creation (red H1)')
  assert.ok(auth.includes('vp-auth-digest'), 'the deferred-digest documentation (and its pin) stays in auth.ts')
})

test('the age gate decides and claims its completion effects through the shared helpers', () => {
  const route = read('../app/api/me/route.ts')
  assert.ok(route.includes('firstDeclarationEffects'), 'PATCH /api/me decides the first-declaration effects through firstDeclarationEffects')
  assert.ok(route.includes('claimFirstDeclaration'), 'PATCH /api/me claims the first declaration through claimFirstDeclaration (red M1)')
  assert.ok(route.includes('sendWelcome'), 'PATCH /api/me sends the welcome at gate completion')
})

test('the role intent cookie lives as long as the digest cookie, and the age gate burns it', () => {
  const button = read('../components/google-button.tsx')
  assert.ok(button.includes('vp-auth-role=${intent}; Path=/; Max-Age=86400'), 'the Google button stamps vp-auth-role with Max-Age=86400 — it is read at the age step, not at creation')
  const gate = read('../components/age-gate.tsx')
  assert.ok(gate.includes("vp-auth-role=; Path=/; Max-Age=0"), 'the age gate clears vp-auth-role after a save and on account closure (red L1)')
})
