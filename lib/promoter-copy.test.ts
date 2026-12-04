import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { PAYMENTS_COPY, PAYMENTS_LINE, campaignConfirmLabel } from './payments-mode'
import { endCampaignConfirmParts, endCampaignMessage } from './promotion-end'

// Ruthless Audit v3, finding C5: the production promoter dashboard labelled
// its paid tier "Go Pro (test mode, no charge)" and test-state framing kept
// surfacing on promoter surfaces (activation strings, an invoice banner, a
// billing badge, a refund error). The wordings below must never render on a
// promoter surface again. This lint scans promoter surface SOURCE so the
// class cannot regress: the whole app/promoter and app/promoters trees
// (dashboard, invoice, help, settings, marketing), the promoter components,
// and the shared copy modules those surfaces render from — including the
// purchase-notification email module (lib/promotion-email.ts), whose
// headings are product copy even though the recipient is the site owner.
// Server internals that legitimately filter test/QA accounts out of public
// data (lib/public-promoter.ts, lib/promoter-report.ts) are not rendered
// copy and are out of scope. The app/promoter/layout-sample route is also
// out of scope: it is an internal visual-fixture page (its own header says
// nothing on it can be bought), not a surface a promoter transacts on.

const here = fileURLToPath(new URL('.', import.meta.url))
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'layout-sample') continue // internal visual fixture, see header
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.(ts|tsx)$/.test(name)) out.push(full)
  }
  return out
}

const SURFACE_FILES: Array<[string, string]> = [
  ...walk(join(here, '../app/promoter')).map((f): [string, string] => [f, readFileSync(f, 'utf8')]),
  ...walk(join(here, '../app/promoters')).map((f): [string, string] => [f, readFileSync(f, 'utf8')]),
  ['../components/promoter-shell.tsx', read('../components/promoter-shell.tsx')],
  ['../components/promoter-terms-check.tsx', read('../components/promoter-terms-check.tsx')],
  ['../components/promoter-sales-header.tsx', read('../components/promoter-sales-header.tsx')],
  ['./payments-mode.ts', read('./payments-mode.ts')],
  ['./promotion-end.ts', read('./promotion-end.ts')],
  ['./promotion-email.ts', read('./promotion-email.ts')],
  ['./tiers.ts', read('./tiers.ts')],
  ['./sponsorship.ts', read('./sponsorship.ts')],
  ['./digital-service.ts', read('./digital-service.ts')],
]

// Patterns target rendered wording, not code: internal identifiers and
// values (paymentMode === 'test', the testBanner key, an sk_test_ key
// prefix, RegExp .test() calls) are implementation, not copy, and are not
// matched by any pattern below.
const BANNED: Array<[string, RegExp]> = [
  ['test mode (any separator)', /test[\s-]?mode/i],
  ['a bare "test" JSX label', />\s*test\s*</i],
  ['a "test ·" pill prefix', /\btest\s*·/i],
  ['QA', /\bQA\b/],
  ['fixture', /fixture/i],
  ['lorem', /lorem/i],
]

test('no banned test-state wording anywhere in promoter surface source', () => {
  assert.ok(SURFACE_FILES.length >= 30, `surface scan should cover the promoter trees (saw ${SURFACE_FILES.length} files)`)
  for (const [rel, src] of SURFACE_FILES) {
    for (const [label, pattern] of BANNED) {
      assert.ok(!pattern.test(src), `${rel} must not contain ${label}`)
    }
  }
})

test('the payments line is the settled wording, verbatim', () => {
  assert.equal(
    PAYMENTS_LINE,
    "Checkout isn't open yet — we're finishing our payments setup, so nothing is charged today.",
  )
})

test('closed-checkout copy strings carry no banned wording', () => {
  const strings = [
    ...Object.values(PAYMENTS_COPY),
    campaignConfirmLabel('$29', false),
    campaignConfirmLabel('$29', true),
    endCampaignMessage(['test']),
    endCampaignMessage(['card']),
    endCampaignConfirmParts('Boost', true).description,
    endCampaignConfirmParts('Boost', false).description,
  ]
  for (const s of strings) {
    for (const [label, pattern] of BANNED) {
      assert.ok(!pattern.test(s), `rendered string must not contain ${label}: ${s}`)
    }
  }
})

test('the Pro card CTA for closed checkout is the approved label', () => {
  const client = read('../app/promoter/promoter-client.tsx')
  assert.ok(
    client.includes("'Go Pro (no charge)'"),
    'promoter-client.tsx must carry the exact closed-checkout CTA — Pro turns on straight away in test mode, with no charge (proven by the checkout route calling activateProPass), so the label states that truth',
  )
  assert.ok(
    !client.includes('checkout opens soon'),
    'promoter-client.tsx must not claim Pro waits for checkout — the test-mode checkout route activates it',
  )
  assert.ok(
    !/test[\s-]?mode/i.test(client),
    'promoter-client.tsx must not carry test-mode copy in any branch',
  )
})

// Ruthless Audit v4, findings H5 + N7 + N9: the dashboard contradicted
// itself about the free tier (Events said views are on every listing while
// Results locked them — the reach data layer gates views and ticket clicks
// behind a promotion or Promoter Pro, so the gated wording is the truth),
// step 02 promised campaigns "go live straight away" while checkout is
// closed, and the shell labelled the Results tab "Analytics". The strings
// below pin the one entitlement wording across every surface that states
// it, so the surfaces cannot silently diverge again.
test('the free-tier entitlement is stated the same way everywhere it appears', () => {
  const client = read('../app/promoter/promoter-client.tsx')
  const marketing = read('../app/promoters/marketing.tsx')
  const preview = read('../app/promoters/dashboard-preview.tsx')
  const reachLoad = read('../lib/organiser-reach-load.ts')
  const gated = 'views and ticket clicks open with a promotion or Promoter Pro'
  assert.ok(client.includes(`Saves and reactions are on every listing; ${gated}.`), 'Events tab states the gated entitlement')
  assert.ok(marketing.includes(`Saves and reactions stay on the free account; ${gated}.`), 'Pro band states the gated entitlement')
  assert.ok(preview.includes('See saves and reactions on a free account'), 'dashboard preview states the gated entitlement')
  assert.ok(
    reachLoad.includes('stay locked until that event is promoted or Promoter Pro is on'),
    'the reach data layer lock note states the same entitlement',
  )
  for (const [rel, src] of [['promoter-client', client], ['marketing', marketing], ['dashboard-preview', preview]] as const) {
    assert.ok(!src.includes('Views, saves and ticket clicks are on every listing'), `${rel} must not claim views are on every listing`)
    assert.ok(!src.includes('Views, saves and ticket clicks stay on the free account'), `${rel} must not claim views stay on the free account`)
    assert.ok(!src.includes('See views, saves and ticket clicks on a free account'), `${rel} must not promise views on a free account`)
  }
})

test('the shell labels the insights tab Results, matching its page title', () => {
  const shell = read('../components/promoter-shell.tsx')
  assert.ok(!shell.includes("label: 'Analytics'"), 'no promoter nav item is labelled Analytics')
  assert.ok((shell.match(/label: 'Results'/g) ?? []).length >= 2, 'desktop and mobile navs both say Results')
  const panel = read('../app/promoter/insights-panel.tsx')
  assert.ok(panel.includes('>Results</h2>'), 'the page the tab opens is titled Results')
})

test('closed-checkout step 02 says campaigns wait in the dashboard, off the public site, until paid', () => {
  const marketing = read('../app/promoters/marketing.tsx')
  assert.ok(marketing.includes('confirm it in the dashboard — campaigns wait there, off the public site, until you pay.'))
  assert.ok(!marketing.includes('confirm it in the dashboard. It goes live straight away.'))
  assert.ok(!marketing.includes('campaigns switch on when checkout opens'), 'nothing converts at checkout-open — the pre-decision wording must not return')
})

// Fix round 2 (red review of PR #641): the first pin was string-exact on a
// few surfaces only — a new-phrasing free-views claim, a claim moved to
// /pricing, the FAQ or email copy, or a revert of the dashboard's display
// gating all survived it. The pins below widen the net: the entitlement is
// checked as a claim pattern (not just three exact sentences) across every
// surface that states it, the display gating itself is pinned, and the
// three campaign-activation claims (step 02, the FAQ, the payments-mode
// copy) are pinned as one set behind the one payments flag, so no surface
// can be reworded on its own without this suite going red.
test('no surface states or implies views are free, in any phrasing', () => {
  const surfaces: Array<[string, string]> = [
    ['promoter-client', read('../app/promoter/promoter-client.tsx')],
    ['marketing', read('../app/promoters/marketing.tsx')],
    ['dashboard-preview', read('../app/promoters/dashboard-preview.tsx')],
    ['faq-section', read('../app/promoters/faq-section.tsx')],
    ['pricing page', read('../app/pricing/page.tsx')],
    ['promotion-email', read('../lib/promotion-email.ts')],
  ]
  const freeViewsClaim = [
    /views[^.;\n]{0,80}free account/i,
    /free account[^.;\n]{0,80}views/i,
    /views[^.;\n]{0,40}(are|stay|is) on every listing/i,
    /see views[^.;\n]{0,40}free/i,
  ]
  for (const [rel, src] of surfaces) {
    for (const pattern of freeViewsClaim) {
      assert.ok(!pattern.test(src), `${rel} must not claim views are free (${pattern})`)
    }
  }
})

test('the dashboard display gating for views and ticket clicks is present', () => {
  const client = read('../app/promoter/promoter-client.tsx')
  // Reverting the display gate while keeping the one pinned copy line must
  // fail here: the Events cells and the KPI sums are gated on unlockedFor.
  assert.ok(client.includes('unlockedFor(ev, pro) ?'), 'Events table cells are gated on unlockedFor')
  assert.ok(client.includes("value={anyUnlocked ? stats.views.toLocaleString('en-AU') : 'Locked'}"), 'Overview views KPI reads Locked when nothing is unlocked')
  assert.ok(client.includes('partialUnlock'), 'partial KPI sums are labelled as unlocked-only in their definitions')
})

test('the FAQ campaign-start answer sits behind the same cardsLive gate as step 02', () => {
  const faq = read('../app/promoters/faq-section.tsx')
  assert.ok(faq.includes('cardsLive'), 'the FAQ takes the cardsLive flag')
  assert.ok(faq.includes('Straight away, as soon as payment is confirmed.'), 'live FAQ answer: starts on payment confirmation')
  assert.ok(faq.includes('In your dashboard, as soon as you confirm it — it stays off the public site until you pay.'), 'closed FAQ answer is the gated branch, not an unconditional claim')
  const page = read('../app/promoters/page.tsx')
  assert.ok(page.includes('<FaqSection cardsLive={cardsLive} />'), '/promoters passes the same flag to the FAQ as to HowItWorks')
  assert.ok(page.includes('<HowItWorks cardsLive={cardsLive} />'), '/promoters passes the same flag to step 02')
})

test('the activation claims are pinned as one set behind the one payments flag', () => {
  // The three places that say when a campaign starts — step 02, the FAQ
  // and PAYMENTS_COPY — are pinned together with the flag logic that gates
  // them. Any one of them changing without the others (and without this
  // pin being deliberately updated) fails the suite. The claims all state
  // the owner-decided truth (N7, 2026-12-04, dashboard-only until paid):
  // while checkout is closed, a confirmed campaign or recommendation
  // saves to the promoter's dashboard straight away and stays off the
  // public site until it is paid for — nothing is charged (the settled
  // line leads the banner and every activation confirmation ends
  // "no card was charged"), nothing converts automatically when checkout
  // opens, and the live branches of step 02 and the FAQ both key the
  // public start to payment confirmation.
  const marketing = read('../app/promoters/marketing.tsx')
  const faq = read('../app/promoters/faq-section.tsx')
  assert.ok(marketing.includes("step.n === '02' && !cardsLive"), 'step 02 closed wording is flag-gated')
  assert.ok(faq.includes('cardsLive\n        ?') || faq.includes('cardsLive ?'), 'FAQ campaign-start answer is flag-gated')
  assert.ok(PAYMENTS_COPY.testBanner.startsWith(PAYMENTS_LINE), 'the banner leads with the settled payments line')
  for (const s of [PAYMENTS_COPY.campaignActivated, PAYMENTS_COPY.proActivated, PAYMENTS_COPY.localActivated]) {
    assert.ok(s.endsWith('no card was charged.'), `activation confirmation states the no-charge truth: ${s}`)
  }
  assert.ok(PAYMENTS_COPY.testBanner.includes('still save to your dashboard straight away'), 'banner save claim is pinned verbatim as part of the set')
  assert.ok(PAYMENTS_COPY.testBanner.includes('stay off the public site until you pay'), 'banner states the dashboard-only-until-paid truth')
  assert.ok(!PAYMENTS_COPY.testBanner.includes('activate straight away'), 'the banner must not claim straight-away activation — placements stay off the public site until paid')
  for (const s of [PAYMENTS_COPY.campaignActivated, PAYMENTS_COPY.localActivated]) {
    assert.ok(s.includes('in your dashboard') && s.includes('goes public when you pay'), `placement confirmation states the dashboard-only-until-paid truth: ${s}`)
  }
  assert.ok(marketing.includes('It starts as soon as payment is confirmed.'), 'live step 02 keys the start to payment confirmation')
  assert.ok(faq.includes('as soon as payment is confirmed'), 'live FAQ keys the start to payment confirmation — the live branches agree')
})

// Delta red (RED3) on the N7 resolution: the pinned PAYMENTS_COPY strings
// are not the only confirmations a promoter sees. The Local recommendation
// buy form hardcoded its own success toast (which never consumed the
// pinned localActivated at all), the campaign builder declared a freshly
// confirmed test-mode campaign "live" on the same screen as the corrected
// toast, and the recommendations table labelled unpaid ACTIVE ads
// "Live until …". The (b) truth — dashboard-only until paid — is pinned
// at those render sites too, so the class cannot regress outside
// PAYMENTS_COPY.
test('the confirm flows render the pinned dashboard-only-until-paid truth', () => {
  const buyForm = read('../components/local-ad-buy-form.tsx')
  assert.ok(buyForm.includes('PAYMENTS_COPY.localActivated'), 'the local-ad buy form confirms with the pinned localActivated copy')
  assert.ok(!buyForm.includes('recommendation is on'), 'the buy form must not announce an unpaid recommendation as on')
  const builder = read('../app/promoter/campaign-builder.tsx')
  assert.ok(builder.includes("stripeEnabled ? 'That campaign is live."), 'the placed-campaign message is gated on payments being live')
  assert.ok(builder.includes('That campaign is in your dashboard — it goes public when you pay.'), 'the closed-checkout placed message states the (b) truth')
  const tab = read('../app/promoter/local-ads-tab.tsx')
  assert.ok(tab.includes("a.paymentMode !== 'test'"), 'the recommendations table excludes unpaid ads from Live')
  assert.ok(tab.includes('In your dashboard — not public yet'), 'the recommendations table marks unpaid ads as not public yet')
})
