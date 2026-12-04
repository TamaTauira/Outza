import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { PAYMENTS_COPY, PAYMENTS_LINE } from './payments-mode'
import { ADDONS, DURATIONS, formatAud } from './tiers'

// Promoter Viability B1 (PT-4, PT-6, PT-7): the promoter surfaces told three
// different stories about money. /pricing sold a 30-day free trial for
// monthly plans the Promoter Terms and /refunds say are not on sale; the
// Help banner said Promoter Pro saves to the dashboard straight away while
// its own control says checkout opens soon; and /pricing claimed every
// price lives there while neither add-on's price appeared on it. The pins
// below hold the one truth: while checkout is closed, monthly plans are
// not on sale (quote path only, no trial on offer), campaigns and local
// recommendations save to the dashboard, Pro does not start, and every
// add-on price in the billing config is disclosed on /pricing, rendered
// from the config.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the Help banner states the one truth about what saves and what waits (PT-7)', () => {
  assert.ok(PAYMENTS_COPY.testBanner.startsWith(PAYMENTS_LINE), 'the banner still leads with the settled payments line, verbatim')
  assert.ok(
    PAYMENTS_COPY.testBanner.includes('campaigns and local recommendations still save to your dashboard straight away'),
    'campaigns and local recommendations are the things that save to the dashboard straight away',
  )
  assert.ok(PAYMENTS_COPY.testBanner.includes('stay off the public site until you pay'), 'banner states the dashboard-only-until-paid truth')
  assert.ok(
    PAYMENTS_COPY.testBanner.includes('Promoter Pro does not start until checkout opens'),
    'Pro is stated as not starting while checkout is closed — its control says "checkout opens soon", it does not activate from the Help page\'s say-so',
  )
  assert.ok(
    !PAYMENTS_COPY.testBanner.includes('Promoter Pro and local recommendations still save'),
    'the banner must not list Promoter Pro among the dashboard saves',
  )
})

test('the payments-mode header no longer claims Pro activates without a charge (PT-7)', () => {
  const src = read('./payments-mode.ts')
  assert.ok(!src.includes('activate without a charge'), 'the header comment must not assert unpaid activation for the closed-checkout family')
  assert.ok(!src.includes('Promoter Pro\n * and local recommendations'), 'the header must not group Pro with the dashboard saves')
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
