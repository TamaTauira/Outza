import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { PRO_PLAN } from './tiers'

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
