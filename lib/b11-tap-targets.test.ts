import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// B11 (Ruthless Audit v4 N5) regression pin — the text-link layer residual
// of v3 H10: chips and primary controls were already 44px, but inline text
// links in forms and details cards still measured 16–20px tall on
// production (login "Create an account" 130×17, event "Back to events"
// 121×20, "Directions" 73×17, "Report incorrect details" 163×16, the
// signup digest checkbox input 20×20).
//
// The fix is one shared utility, .vp-hit-link in app/globals.css: the
// link's border box grows by 14px of padding above and below while equal
// negative margins keep its margin box — and therefore the surrounding
// layout — at exactly its previous height. These pins hold (a) the
// utility's geometry, (b) its presence on every covered surface, and
// (c) the two checkbox restructures, where the 44×44 hit area is the
// box's <label> element itself (the native input keeps its visual size;
// Chromium does not expand a native checkbox's rect with padding).
//
// Fix round (red review of PR #643): every wrapping flex row that carries
// a covered link must keep a row gap of at least 14px (gap-y-3.5), so a
// grown hit box stays inside the row's own gap budget and can never cover
// a wrapped neighbour's visible glyphs (the login promoter row proved
// the theft at gap-y-1: a tap on "See packages & pricing" activated
// "Create a promoter account"). The gap needles below pin that.
//
// Explicit exclusion (fix round): the pricing page's legal link row
// (app/pricing/page.tsx — "Promoter packages and add-ons · Promoter &
// Advertising Terms · Refunds") is NOT covered. It is a single inline
// sentence-style row of three mutually adjacent links, the pricing
// page's analogue of the footer legal rows; growing any of the three
// would put its hit box over its immediate neighbours on the same line
// and over wrapped lines at phone width, and the row cannot be made
// wrap-safe without restructuring it into a stacked list — a visual
// change outside this batch. The exclusion is pinned by the last test.
//
// Explicit exclusion (account prose, owner-approved 2026-12-10): the three
// in-prose links in app/account/account-client.tsx — "your organiser page"
// (Promoter profile paragraph), "Saved" (Following card lede) and "refunds
// page" (Close account lede) — are NOT covered either. They sit inside
// flowing sentences, where the utility's padded inline-flex box inflates
// the line box on engines that do not fully compensate its negative
// margins (iOS WebKit), fragmenting the paragraph — the defect the owner
// reported and approved fixing in PR #695 (refunds) and its follow-up
// (organiser page, Saved). globals.css states the design rule directly:
// text links in prose are left alone. The exclusion is pinned by the
// final test, which asserts the three links stay free of the utility.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the .vp-hit-link utility expands the hit box without moving layout', () => {
  const css = read('../app/globals.css')
  const rule = css.match(/\.vp-hit-link\s*\{([^}]*)\}/)
  assert.ok(rule, 'app/globals.css must define .vp-hit-link')
  const body = rule[1]
  assert.ok(/display:\s*inline-flex/.test(body), '.vp-hit-link must be inline-flex so the padding counts in its rect')
  assert.ok(/padding-block:\s*14px/.test(body), '.vp-hit-link must carry 14px block padding (16px line + 28px = 44px floor)')
  assert.ok(/margin-block:\s*-14px/.test(body), '.vp-hit-link must cancel its padding with -14px margins so layout does not shift')
})

const COVERED: Array<[string, string[]]> = [
  ['../app/login/page.tsx', [
    'vp-hit-link text-primary font-medium hover:underline">Create an account',
    'vp-hit-link mt-[-6px]',
    'vp-hit-link text-primary font-medium hover:underline">See packages & pricing',
    'vp-hit-link text-primary font-medium hover:underline">Create a promoter account',
    'gap-x-4 gap-y-3.5',
  ]],
  ['../app/signup/page.tsx', [
    'vp-hit-link underline hover:text-foreground">terms',
    'vp-hit-link underline hover:text-foreground">disclaimer',
    'vp-hit-link underline hover:text-foreground">privacy policy',
    'vp-hit-link text-primary font-medium hover:underline">Sign in',
    'vp-hit-link text-primary font-medium hover:underline">Join as an event-goer',
    'vp-hit-link text-primary font-medium hover:underline">Create a promoter account',
  ]],
  ['../components/promoter-terms-check.tsx', ['vp-hit-link underline underline-offset-2']],
  ['../app/forgot-password/page.tsx', ['vp-hit-link text-primary font-medium hover:underline">Back to sign in']],
  ['../app/reset-password/page.tsx', ['vp-hit-link text-primary font-medium hover:underline">Ask for a new link']],
  ['../app/events/[id]/_components/event-detail-client.tsx', [
    'vp-hit-link text-primary underline">Back to events',
    'mb-[-2px]',
    'vp-hit-link font-medium underline underline-offset-2',
    'vp-hit-link text-sm text-muted-foreground underline underline-offset-2">Manage this event',
    'vp-hit-link font-medium text-foreground underline underline-offset-2',
  ]],
  ['../app/events/[id]/_components/event-extras.tsx', [
    'vp-hit-link items-center gap-1 text-primary hover:underline',
    'gap-x-2 gap-y-3.5',
  ]],
  ['../components/event-details.tsx', ['vp-hit-link ml-1.5 whitespace-nowrap']],
  ['../components/listing-trust-actions.tsx', [
    'vp-hit-link items-center gap-1 text-xs',
    'vp-hit-link items-center gap-1.5 text-primary hover:underline',
    'vp-hit-link items-center gap-1.5 text-muted-foreground hover:text-foreground',
    'gap-x-5 gap-y-3.5',
  ]],
  ['../components/listing-sources.tsx', ['vp-hit-link underline underline-offset-2 hover:text-foreground']],
  ['../components/signup-collection-notice.tsx', ['vp-hit-link underline hover:text-foreground">Privacy Policy']],
  ['../app/local/[slug]/local-detail-client.tsx', [
    'vp-hit-link items-center gap-2',
    'mb-[10px]',
    'vp-hit-link text-sm text-primary underline break-all',
  ]],
  ['../app/venues/[id]/page.tsx', ['vp-hit-link text-sm underline">Request access or report a dispute']],
  ['../app/organisers/[id]/page.tsx', ['vp-hit-link mt-[-2px]']],
  ['../app/itinerary/page.tsx', [
    'vp-hit-link items-center gap-1 text-primary hover:underline',
    'gap-x-4 gap-y-3.5',
  ]],
  ['../app/together/[token]/plan-client.tsx', [
    'vp-hit-link text-primary underline">Directions',
    'vp-hit-link mt-[2px] text-primary underline">Start another',
    'gap-x-3 gap-y-3.5',
  ]],
  ['../app/local/verify/verify-client.tsx', [
    'vp-hit-link font-semibold text-primary underline">Edit this listing',
    'vp-hit-link font-semibold text-primary underline">Back to Local',
  ]],
  ['../app/local/manage/[token]/page.tsx', [
    'vp-hit-link text-muted-foreground">Local',
  ]],
  ['../app/events/[id]/manage/manage-client.tsx', [
    'vp-hit-link text-sm text-muted-foreground underline">Back to the listing',
    'vp-hit-link text-sm underline">Promote Event',
  ]],
  ['../app/local/community-submit-form.tsx', [
    'vp-hit-link text-sm font-semibold text-primary underline">Edit, postpone or cancel',
    'vp-hit-link underline">disclaimer',
  ]],
  ['../app/local/local-submit-form.tsx', ['vp-hit-link underline']],
]

test('every covered inline-link surface carries .vp-hit-link', () => {
  for (const [rel, needles] of COVERED) {
    const text = read(rel)
    for (const needle of needles) {
      assert.ok(text.includes(needle), `${rel} must carry the hit-area expansion (${needle})`)
    }
  }
})

test('the trust-actions row keeps both Manage variants covered', () => {
  const trust = read('../components/listing-trust-actions.tsx')
  const manage = trust.split('vp-hit-link items-center gap-1.5 text-muted-foreground hover:text-foreground').length - 1
  assert.ok(manage >= 2, 'both "Manage this event" variants (signed-in anchor and signed-out link) must carry .vp-hit-link')
  assert.ok(trust.includes('vp-hit-link items-center gap-1.5 text-primary hover:underline'), '"You manage this listing" must carry .vp-hit-link')
})

test('the login Forgot password link reaches 44px without growing its footprint', () => {
  const login = read('../app/login/page.tsx')
  assert.ok(
    login.includes('inline-block min-h-11 py-1.5 -mb-1 leading-7'),
    'Forgot password keeps its 40px layout footprint: min-h-11 lifts the rect to 44px and -mb-1 hands the 4px back',
  )
})

test('the signup digest checkbox hit area is its 44×44 label', () => {
  const signup = read('../app/signup/page.tsx')
  assert.ok(signup.includes('<label htmlFor="signup-digest" className="-m-3.5 grid h-11 w-11'), 'the digest box label must be the 44×44 hit target')
  assert.ok(signup.includes('<input id="signup-digest" type="checkbox"'), 'the digest input must carry the id its labels point at')
  assert.ok(signup.includes('<label htmlFor="signup-digest" className="cursor-pointer">Email me the weekly digest'), 'the digest words must stay a label for the same input')
})

test('the promoter terms checkbox hit area is its 44×44 label', () => {
  const terms = read('../components/promoter-terms-check.tsx')
  assert.ok(terms.includes('<label htmlFor={id} className="-m-3.5 grid h-11 w-11'), 'the terms box label must be the 44×44 hit target')
  assert.ok(terms.includes('<label htmlFor={id} className="cursor-pointer">'), 'the terms words must stay a label for the same input')
})

test('the pricing page legal link row stays explicitly excluded', () => {
  const pricing = read('../app/pricing/page.tsx')
  assert.ok(!pricing.includes('vp-hit-link'), 'pricing link row is excluded from B11 coverage (see header rationale); covering it needs a wrap-safe restructure, not the utility')
})

test('the account page prose links stay explicitly excluded', () => {
  const account = read('../app/account/account-client.tsx')
  assert.ok(!account.includes('vp-hit-link underline">your organiser page'), 'the organiser-page link sits in flowing prose and must not carry .vp-hit-link (see header rationale)')
  assert.ok(!account.includes('vp-hit-link text-primary underline">Saved'), 'the Saved link sits in the Following lede prose and must not carry .vp-hit-link (see header rationale)')
  assert.ok(!account.includes('vp-hit-link underline">refunds page'), 'the refunds-page link sits in the Close account lede prose and must not carry .vp-hit-link (see header rationale)')
  assert.ok(account.includes('className="underline">your organiser page'), 'the organiser-page link stays a plain prose link')
  assert.ok(account.includes('className="text-primary underline">Saved'), 'the Saved link stays a plain prose link in its primary colour')
  assert.ok(account.includes('className="underline">refunds page'), 'the refunds-page link stays a plain prose link')
})
