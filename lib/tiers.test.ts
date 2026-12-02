import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PRO_PLAN, TIERS } from './tiers'

// Promoter Pro is a one-off pass, not a subscription: Pro & billing in the
// promoter dashboard is the canonical surface for its name and price, and
// lib/tiers' PRO_PLAN is the single definition every other surface reads.
// These pins keep the definition, its consumers and its activation in
// agreement — the pass length used to live twice (PRO_PLAN.days for
// display, a hard-coded 30 in activateProPass), so the two could drift
// apart silently, and this repo's build does not type-check the drift.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('Promoter Pro keeps its canonical Pro & billing values', () => {
  assert.equal(PRO_PLAN.name, 'Promoter Pro')
  assert.equal(PRO_PLAN.priceCents, 2900)
  assert.equal(PRO_PLAN.days, 30)
  assert.equal(PRO_PLAN.discountPct, 15)
})

const PRO_PLAN_CONSUMERS = [
  '../app/pricing/page.tsx',
  '../app/promoters/marketing.tsx',
  '../app/promoters/faq-section.tsx',
  '../app/promoter/promoter-client.tsx',
  '../app/promoter/campaign-builder.tsx',
  '../app/api/promotions/checkout/route.ts',
  '../lib/promotion-email.ts',
  '../lib/promotions.ts',
]

test('every PRO_PLAN field a consumer reads actually exists', () => {
  const known = new Set(Object.keys(PRO_PLAN))
  for (const rel of PRO_PLAN_CONSUMERS) {
    const src = read(rel)
    for (const m of src.matchAll(/PRO_PLAN\.([a-zA-Z]+)/g)) {
      assert.ok(known.has(m[1]), `${rel} reads PRO_PLAN.${m[1]}, which lib/tiers does not define`)
    }
  }
})

test('Pro pass activation takes its length from PRO_PLAN, not a second hard-coded 30', () => {
  const src = read('../lib/promotions.ts')
  const start = src.indexOf('export async function activateProPass')
  assert.ok(start >= 0, 'lib/promotions must keep activateProPass')
  const body = src.slice(start, src.indexOf('\n}', start))
  assert.match(body, /PRO_PLAN\.days/)
  assert.doesNotMatch(body, /30 \* 86400000/)
})

test('tier headline packages keep their canonical Pro & billing values', () => {
  const byName = new Map(TIERS.map((t) => [t.name, t]))
  // The canonical packages (lib/tiers, priced as on Pro & billing and
  // /pricing): Boost $19 for 7 days, Spotlight $49 for 14, Headliner
  // $99 for 30. A surface quoting any other figure for a package —
  // e.g. the 7-day price of a longer package — misstates the price.
  assert.equal(byName.get('Boost')?.headlineDays, 7)
  assert.equal(byName.get('Boost')?.prices[byName.get('Boost')!.headlineDays], 1900)
  assert.equal(byName.get('Spotlight')?.headlineDays, 14)
  assert.equal(byName.get('Spotlight')?.prices[byName.get('Spotlight')!.headlineDays], 4900)
  assert.equal(byName.get('Headliner')?.headlineDays, 30)
  assert.equal(byName.get('Headliner')?.prices[byName.get('Headliner')!.headlineDays], 9900)
})

test('the promoter sign-in panel quotes the headline package, not the 7-day price', () => {
  // R-41: the login page's promotion panel quoted prices[7] for every
  // tier — Spotlight "from $29" and Headliner "from $49" — while
  // /pricing and Pro & billing quote the headline packages ($49/$99).
  const src = read('../app/login/page.tsx')
  assert.ok(!src.includes('prices[7]'), 'app/login must not quote the 7-day tier price as the package price')
  assert.ok(src.includes('prices[t.headlineDays]'), 'app/login must quote each tier headline package from lib/tiers')
})
