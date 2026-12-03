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

test('join asks for the minimum up front; the profile fields wait for the post-join step', () => {
  const page = read('../app/signup/page.tsx')
  assert.ok(!page.includes('ProfileFields'), 'the sign-up form must not ask year of birth or postcode')
  assert.ok(!page.includes('role="radiogroup"'), 'the persona quiz must not precede the fields')
  const route = read('../app/api/signup/route.ts')
  assert.ok(
    route.includes("if (body.birthYear != null && body.birthYear !== '')"),
    'the sign-up API must accept an account without a birth year (validated when given)',
  )
  const gate = read('../components/profile-gate.tsx')
  assert.ok(gate.includes('Skip for now'), 'the post-join step must be skippable')
  assert.ok(gate.includes('vp-profile-step-skips:'), 'skips must be bounded, so the year is still collected')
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
  // FB2: the first-save gate now lives in the shared decision
  // (lib/verify-banner.ts, unit-tested there: savedCount 0 hides the
  // banner); this pin holds the wiring, not the old inline expression.
  assert.ok(tsx.includes('consumerVerifyBannerVisible'), 'the consumer banner must use the shared visibility decision')
  assert.ok(tsx.includes('savedCount: saved.length'), 'the consumer banner must not appear before the first save')
  assert.ok(tsx.includes('vp-verify-banner-dismissed:'), 'the consumer banner must carry a persistent dismiss')
  assert.ok(tsx.includes('/api/me/verify-banner'), 'the dismissal must persist on the account, not only on this device')
})
