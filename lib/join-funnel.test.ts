import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// B2 (join funnel) pins. The audits found the funnel built backwards: a
// signed-out Save tap discarded the save and offered the wrong door, the
// join form interrogated before it sold, and login made returners classify
// themselves. These pins hold the corrected shape in source, the same way
// lib/site-header.test.ts pins the header's mount gates.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('a signed-out save is kept on this device, never discarded for a sign-in toast', () => {
  const ts = read('./saved.ts')
  assert.ok(!ts.includes('Sign in to save events'), 'the save-discarding toast must not return')
  assert.ok(ts.includes('guestStorageKey()'), 'signed-out saves must use the guest bucket')
  assert.ok(ts.includes('guestSavesToLand(guest.filter((g) => !isPastEvent(g)), server)'), 'guest saves must land in the account at sign-in')
  assert.ok(ts.includes('joinAskDue(nextGuest.filter((s) => !isPastEvent(s)).length, joinAskAsked())'), 'the join ask must fire at the second live device save')
})

test('the mobile header carries a labelled Join free pill', () => {
  const tsx = read('../components/site-header.tsx')
  assert.ok(tsx.includes('>Join free</Link>'), 'the signed-out header action must read Join free at every width')
  assert.ok(!tsx.includes('<span className="hidden sm:inline">Sign Up</span>'), 'the icon-only sign-up circle must not return')
})

test('join asks for the minimum up front; only the birth year moved to the form (Children’s Code P0)', () => {
  const page = read('../app/signup/page.tsx')
  // P0-PLAN §1.1 supersedes the B2 deferral for the year only: age
  // ascertainment happens at the door, so the form carries the year
  // field (ProfileFields in year-only mode). The postcode still waits
  // for the post-join step.
  assert.ok(page.includes('ProfileFields'), 'the sign-up form must ask the year of birth up front (P0 §1.1)')
  assert.ok(page.includes('hidePostcode'), 'the sign-up form must stay year-only — the postcode still waits')
  assert.ok(!page.includes('role="radiogroup"'), 'the persona quiz must not precede the fields')
  // Ascertainment lives in lib/account-signup, shared by the web
  // sign-up door and the native-app register door; pin the refusal
  // there and pin both doors to the shared implementation.
  const signup = read('./account-signup.ts')
  assert.ok(
    signup.includes("if (body.birthYear == null || body.birthYear === '')"),
    'the sign-up API must refuse an account without a birth year (ascertainment at the door)',
  )
  assert.ok(read('../app/api/signup/route.ts').includes('registerAccount('), 'the web sign-up door delegates to the shared registration')
  assert.ok(read('../app/api/app/v1/auth/register/route.ts').includes('registerAccount('), 'the app register door delegates to the shared registration')
  const gate = read('../components/profile-gate.tsx')
  assert.ok(gate.includes('Skip for now'), 'the post-join step must be skippable')
  // Ruthless Audit v4, C2(a) supersedes the bounded-skip design: a
  // skip is recorded on the account and the step never returns (the
  // bounded, session-only skip was the recurrence defect). The year
  // stays collectable — and editable — in the account's About you.
  assert.ok(gate.includes('/api/me/profile-gate'), 'a skip must persist on the account, not per session')
  assert.ok(gate.includes('Make it yours'), 'the post-join step leads with the payoff, not a block')
})

test('login is one door: no persona radio, role resolved after sign-in', () => {
  const page = read('../app/login/page.tsx')
  assert.ok(!page.includes('role="radiogroup"'), 'login must not make returners classify themselves')
  assert.ok(!page.includes('Back for more?'), 'the login headline must not go back to the old copy')
  assert.ok(page.includes("role === 'PARTNER'"), 'partner routing resolves from the account role')
  assert.ok(page.includes("role === 'PROMOTER' || role === 'ADMIN'"), 'promoter routing resolves from the account role')
})

test('the verify-email banner waits for a first save and can be dismissed', () => {
  const tsx = read('../components/verify-email-banner.tsx')
  assert.ok(tsx.includes('allSaved.length === 0'), 'the consumer banner must not appear before the first save — and the gate reads the full save list (allSaved), so it does not disappear when that save’s event passes (v9 N1)')
  assert.ok(tsx.includes('vp-verify-banner-dismissed:'), 'the consumer banner must carry a persistent dismiss')
})
