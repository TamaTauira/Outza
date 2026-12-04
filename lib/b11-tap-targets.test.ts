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
  ['../app/login/page.tsx', ['vp-hit-link text-primary font-medium hover:underline">Create an account', 'vp-hit-link mt-[-6px]', 'vp-hit-link text-primary font-medium hover:underline">See packages & pricing']],
  ['../app/signup/page.tsx', ['vp-hit-link underline hover:text-foreground">terms', 'vp-hit-link text-primary font-medium hover:underline">Sign in', 'vp-hit-link text-primary font-medium hover:underline">Create a promoter account']],
  ['../app/forgot-password/page.tsx', ['vp-hit-link text-primary font-medium hover:underline">Back to sign in']],
  ['../app/reset-password/page.tsx', ['vp-hit-link text-primary font-medium hover:underline">Ask for a new link']],
  ['../app/events/[id]/_components/event-detail-client.tsx', ['vp-hit-link text-primary underline">Back to events', 'mb-[-2px]', 'vp-hit-link font-medium underline underline-offset-2']],
  ['../app/events/[id]/_components/event-extras.tsx', ['vp-hit-link items-center gap-1 text-primary hover:underline']],
  ['../components/event-details.tsx', ['vp-hit-link ml-1.5 whitespace-nowrap']],
  ['../components/listing-trust-actions.tsx', ['vp-hit-link items-center gap-1 text-xs']],
  ['../components/listing-sources.tsx', ['vp-hit-link underline underline-offset-2 hover:text-foreground']],
  ['../components/signup-collection-notice.tsx', ['vp-hit-link underline hover:text-foreground">Privacy Policy']],
  ['../app/local/[slug]/local-detail-client.tsx', ['vp-hit-link items-center gap-2', 'mb-[10px]']],
  ['../app/venues/[id]/page.tsx', ['vp-hit-link text-sm underline">Request access or report a dispute']],
  ['../app/organisers/[id]/page.tsx', ['vp-hit-link mt-[-2px]']],
  ['../app/account/account-client.tsx', ['vp-hit-link underline">your organiser page', 'vp-hit-link text-primary underline">Saved']],
]

test('every covered inline-link surface carries .vp-hit-link', () => {
  for (const [rel, needles] of COVERED) {
    const text = read(rel)
    for (const needle of needles) {
      assert.ok(text.includes(needle), `${rel} must carry the hit-area expansion (${needle})`)
    }
  }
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
