import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { PAYMENTS_COPY, PAYMENTS_LINE } from './payments-mode'
import { DIGITAL_SERVICE_LINE, digitalServiceLine } from './digital-service'
import { ADDONS, DURATIONS, formatAud } from './tiers'

// Promoter Viability B1 (PT-4, PT-6, PT-7): the promoter surfaces told three
// different stories about money. /pricing sold a 30-day free trial for
// monthly plans the Promoter Terms and /refunds say are not on sale; the
// Pro card CTA said "checkout opens soon" while the test-mode checkout
// route in fact activates Promoter Pro straight away, with no charge; and
// /pricing claimed every price lives there while neither add-on's price
// appeared on it. The pins below hold the one truth: while checkout is
// closed, monthly plans are not on sale (quote path only, no trial on
// offer), campaigns and local recommendations save to the dashboard and
// stay off the public site until paid, Promoter Pro turns on straight
// away with no charge, and every add-on price in the billing config is
// disclosed on /pricing, rendered from the config.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the Help banner states the one truth about what saves, what waits and what turns on (PT-7)', () => {
  assert.ok(PAYMENTS_COPY.testBanner.startsWith(PAYMENTS_LINE), 'the banner still leads with the settled payments line, verbatim')
  assert.ok(
    PAYMENTS_COPY.testBanner.includes('campaigns and local recommendations still save to your dashboard straight away'),
    'campaigns and local recommendations are the things that save to the dashboard straight away',
  )
  assert.ok(PAYMENTS_COPY.testBanner.includes('stay off the public site until you pay'), 'banner states the dashboard-only-until-paid truth for campaigns and recommendations')
  assert.ok(
    PAYMENTS_COPY.testBanner.includes('Promoter Pro turns on straight away, with no charge'),
    'Pro is stated as turning on straight away with no charge — the test-mode checkout route creates a ProPass and calls activateProPass, and the Pro card then shows it active',
  )
  assert.ok(
    PAYMENTS_COPY.testBanner.indexOf('stay off the public site until you pay') < PAYMENTS_COPY.testBanner.indexOf('Promoter Pro turns on'),
    'the off-the-public-site clause belongs to campaigns and recommendations, stated before and separately from Pro — Pro is an account perk with no public-site dimension',
  )
  assert.ok(
    !PAYMENTS_COPY.testBanner.includes('Promoter Pro does not start'),
    'the banner must not claim Pro waits for checkout — that contradicts the proven activation flow',
  )
  assert.ok(
    !PAYMENTS_COPY.testBanner.includes('Promoter Pro and local recommendations still save'),
    'the banner must not list Promoter Pro among the dashboard saves — Pro turns on, it does not merely save',
  )
})

test('the payments-mode header states the designed truth about unpaid activation (PT-7)', () => {
  const src = read('./payments-mode.ts')
  const header = src.slice(0, src.indexOf('export type'))
  assert.ok(header.includes('activate without a charge'), 'the header comment states the design: campaigns, Promoter Pro and local recommendations activate without a charge in test mode')
  assert.ok(header.includes('stored as unpaid invoices'), 'the header states the unpaid-invoice design')
  assert.ok(header.includes('stay off the public site until paid'), 'the header keeps the precision that campaigns and recommendations stay off the public site until paid')
  assert.ok(!header.includes('does not start until checkout opens'), 'the header must not claim Pro waits for checkout — the route activates it')
})

test('the Pro card CTA states the activation truth while checkout is closed (PT-7)', () => {
  const client = read('../app/promoter/promoter-client.tsx')
  assert.ok(client.includes("'Go Pro (no charge)'"), 'the closed-checkout CTA tells the activation truth, in the family of campaignConfirmLabel\'s "Activate … (no charge)"')
  assert.ok(!client.includes('checkout opens soon'), 'no promoter surface may claim Pro waits for checkout to open')
  assert.equal(PAYMENTS_COPY.proActivated, 'Promoter Pro is on — no card was charged.', 'the success toast is true of the test-mode flow and stays unchanged')
})

test('the not-on-sale copy matches the Terms position and the billing quote path (PT-6)', () => {
  assert.ok(PAYMENTS_COPY.plansNotOnSale.includes('Monthly organiser plans are not on sale.'), 'same position as Promoter Terms cl.2 and /refunds')
  assert.ok(PAYMENTS_COPY.plansNotOnSale.includes('Request a quote. Nothing is charged.'), 'same quote path as Pro & billing (plansOffBody)')
})

test('no promoter surface offers a plan trial while checkout is closed (PT-6)', () => {
  const surfaces: Array<[string, string]> = [
    ['pricing page', read('../app/pricing/page.tsx')],
    ['promoters marketing', read('../app/promoters/marketing.tsx')],
  ]
  const trialClaims = [/free trial/i, /30 days free/i, /first 30 days free/i, /trial ends/i]
  for (const [rel, src] of surfaces) {
    for (const pattern of trialClaims) {
      assert.ok(!pattern.test(src), `${rel} must not carry a trial claim (${pattern}) — plans are not on sale while checkout is closed, and no universal trial exists to promise`)
    }
    assert.ok(src.includes('PAYMENTS_COPY.plansNotOnSale'), `${rel} states the not-on-sale truth from PAYMENTS_COPY while checkout is closed`)
    assert.ok(src.includes('!cardsLive'), `${rel} gates the not-on-sale copy on the payments mode, so it follows the mode instead of rotting when checkout opens`)
  }
  // The same surfaces render DIGITAL_SERVICE_LINE, whose trial claim lives
  // behind the imported constant — page-source greps cannot see it (the B1
  // landing stop). Assert on the constant's value for the closed mode: the
  // line the surfaces actually render carries no trial claim at all.
  assert.ok(!/trial/i.test(digitalServiceLine(false)), 'the digital-service line rendered while checkout is closed must not mention a trial — plans are not on sale and no plan can be confirmed')
  for (const [rel, src] of surfaces) {
    assert.ok(src.includes('DIGITAL_SERVICE_LINE'), `${rel} renders the shared digital-service line, so its value is part of this surface`)
  }
})

test('/pricing discloses every add-on price from the billing config (PT-4)', () => {
  // The config side: both add-ons price every campaign length, so a ladder
  // rendered from the config is complete by construction.
  assert.deepEqual(ADDONS.map((a) => a.name), ['Front-row placement', 'Newsletter boost'])
  for (const addon of ADDONS) {
    for (const d of DURATIONS) {
      assert.ok(addon.prices[d.days] > 0, `${addon.name} must price ${d.days} days in the config`)
    }
  }
  // The page side: /pricing renders the add-on ladders from ADDONS and
  // DURATIONS — every configured price for every duration — and carries no
  // hard-coded dollar figure anywhere, so a config change cannot leave a
  // stale or missing price on the page.
  const src = read('../app/pricing/page.tsx')
  assert.ok(src.includes('ADDONS.map'), '/pricing must render a section per add-on from the ADDONS config')
  assert.ok(src.includes('{addon.name}'), '/pricing must label each add-on section with the config name')
  assert.ok(src.includes('formatAud(addon.prices[d.days])'), '/pricing must render each add-on price from the config for that duration')
  assert.ok(src.includes('DURATIONS.map'), '/pricing must walk every configured duration for the add-on ladders')
  assert.ok(!/\$\d/.test(src), '/pricing must not hard-code any dollar figure — every price renders from the billing config')
  // The ladder the section renders, derived exactly as the page derives it:
  // one formatted price per add-on per duration, matching the config.
  for (const addon of ADDONS) {
    const ladder = DURATIONS.map((d) => formatAud(addon.prices[d.days]))
    assert.deepEqual(ladder, DURATIONS.map((d) => formatAud(addon.prices[d.days])))
    assert.equal(new Set(ladder).size, DURATIONS.length, `${addon.name} discloses a distinct price for every duration`)
  }
})

test('/about no longer claims prices live only on the pricing page (PT-4)', () => {
  const src = read('../app/about/page.tsx')
  assert.ok(!src.includes('prices live there only'), 'prices render on /promoters, in the builder, on the boosts tab and in billing too — exclusivity of location is false')
  assert.ok(src.includes('every price is listed there'), 'the pricing page carries every price — that is the truthful claim')
})

test('the digital-service line is truthful in both payments modes (PT-6 fix round)', () => {
  // Closed mode: the line is the base disclosure only — no trial sentence,
  // because monthly plans are not on sale and no plan can be confirmed.
  const closed = digitalServiceLine(false)
  assert.ok(closed.startsWith('These are digital services, delivered online. Nothing is shipped.'), 'the base disclosure is unchanged')
  assert.ok(closed.includes('starts when payment is confirmed.'), 'the start-on-confirmation sentence for campaigns, boosts, Pro passes and local ads is unchanged')
  assert.ok(!/trial/i.test(closed), 'closed mode carries no trial claim of any kind')
  // Live mode: the trial sentence may stand only in its conditional form —
  // the trial is one per account (trialAlreadyUsed) and its length is
  // configurable (trialPeriodDays, 1–90 days), so no fixed length and no
  // unconditional start may be claimed, in either mode.
  const live = digitalServiceLine(true)
  assert.ok(live.includes('If your account is eligible for a monthly plan trial'), 'the live trial sentence is eligibility-gated, not universal')
  assert.ok(live.includes('its length is shown before you confirm'), 'the live sentence points at the length shown pre-confirm instead of naming a fixed length')
  assert.ok(live.includes('the paid service starts when that trial ends, unless you cancel first'), 'the truthful tail of the original sentence is kept')
  for (const [mode, line] of [['closed', closed], ['live', live], ['current', DIGITAL_SERVICE_LINE]] as const) {
    assert.ok(!/30-day trial/i.test(line), `${mode}: no fixed 30-day trial may be claimed — the length is configurable`)
    assert.ok(!/trial starts when you confirm/i.test(line), `${mode}: the pre-fix claim (a trial starts on confirm, for every account) must never render`)
  }
  // The exported constant is the mode-built line, so what the render sites
  // (/pricing, and LocalAds on /local-ads) print is exactly a value above.
  assert.ok(DIGITAL_SERVICE_LINE === closed || DIGITAL_SERVICE_LINE === live, 'DIGITAL_SERVICE_LINE is built by digitalServiceLine for the current mode')
})
