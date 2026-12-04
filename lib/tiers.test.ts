import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { DURATIONS, formatAud, popupTierChip, productName, PRO_PLAN, TIERS, tierAltDays } from './tiers'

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

test('map popup tier chip: known tiers keep their name and colour class', () => {
  assert.deepEqual(popupTierChip('SILVER'), { name: 'Boost', className: 'se-silver' })
  assert.deepEqual(popupTierChip('BRONZE'), { name: 'Spotlight', className: 'se-bronze' })
  assert.deepEqual(popupTierChip('GOLD'), { name: 'Headliner', className: 'se-gold' })
})

test('map popup tier chip: short boosts and unrecognised keys read Sponsored, never the raw key', () => {
  // The short boosts have no tier definition; an unrecognised key is
  // the same case to a reader. Both take the sponsored fallback in
  // the neutral silver — the raw inventory key must never print.
  assert.deepEqual(popupTierChip('EVENING'), { name: 'Sponsored', className: 'se-silver' })
  assert.deepEqual(popupTierChip('DAY_PASS'), { name: 'Sponsored', className: 'se-silver' })
  assert.deepEqual(popupTierChip('PLATINUM'), { name: 'Sponsored', className: 'se-silver' })
  assert.deepEqual(popupTierChip(''), { name: 'Sponsored', className: 'se-silver' })
})

test('productName: known tiers and add-ons keep their canonical display names', () => {
  assert.equal(productName('SILVER'), 'Boost')
  assert.equal(productName('BRONZE'), 'Spotlight')
  assert.equal(productName('GOLD'), 'Headliner')
  assert.equal(productName('FRONTROW'), 'Front-row placement')
  assert.equal(productName('SPOTLIGHT'), 'Newsletter boost')
})

test('productName: short boosts and unrecognised keys read Sponsored, never the raw key', () => {
  // productName renders on the promoter dashboard, invoices, promotion
  // emails and the admin list. A key with no product definition — the
  // EVENING / DAY_PASS short boosts or anything unrecognised — takes
  // the same Sponsored fallback as the public map popup chip; the raw
  // inventory key must never print.
  assert.equal(productName('EVENING'), 'Sponsored')
  assert.equal(productName('DAY_PASS'), 'Sponsored')
  assert.equal(productName('PLATINUM'), 'Sponsored')
  assert.equal(productName(''), 'Sponsored')
  const src = read('./tiers.ts')
  const start = src.indexOf('export const productName')
  assert.ok(start >= 0, 'lib/tiers must keep productName')
  const body = src.slice(start, src.indexOf('\n', start))
  assert.doesNotMatch(body, /\?\? key/, 'productName must not fall back to printing the raw key')
})

test('the map popup takes its chip from popupTierChip, with no raw-key fallback left', () => {
  const src = read('../components/map-view.tsx')
  const start = src.indexOf('function popupHtml')
  assert.ok(start >= 0, 'map-view must keep popupHtml')
  const body = src.slice(start, src.indexOf('\n}', start))
  assert.match(body, /popupTierChip\(tier\)/, 'popupHtml must resolve its chip through popupTierChip')
  assert.match(body, /const tierName = chip\?\.name \?\? ''/, 'the printed chip text must come from the resolved chip, not the key')
  assert.doesNotMatch(body, /: tier[),}]/, 'popupHtml must not fall back to printing the raw tier key')
})

test('every tier ladder names every price in the billing config (audit v6 N1)', () => {
  // A tier's rendered ladder is its headline length plus tierAltDays.
  // Together they must cover each length DURATIONS prices exactly once:
  // a config price the ladder omits is a price /pricing hides — exactly
  // how Headliner's $69 / 14 days went missing from the summary rows
  // while the campaign builder sold it.
  for (const t of TIERS) {
    const ladder = [t.headlineDays, ...tierAltDays(t)]
    assert.deepEqual([...ladder].sort((a, b) => a - b), DURATIONS.map((d) => d.days), `${t.name} ladder must name every configured length`)
    for (const d of ladder) assert.ok(t.prices[d] > 0, `${t.name} ladder names ${d} days, which the config does not price`)
  }
})

test('Headliner ladder discloses the 7- and 14-day prices the builder sells (audit v6 N1)', () => {
  const headliner = TIERS.find((t) => t.name === 'Headliner')!
  assert.deepEqual(tierAltDays(headliner), [7, 14])
  assert.equal(formatAud(headliner.prices[7]), '$49')
  assert.equal(formatAud(headliner.prices[14]), '$69')
})

test('/pricing summary rows take their ladder from tierAltDays, not a page-local list', () => {
  const src = read('../app/pricing/page.tsx')
  assert.ok(src.includes('tierAltDays(t)'), '/pricing must render its "(also …)" ladder from lib/tiers tierAltDays')
  assert.ok(!src.includes('ROW_ALT_DAYS'), '/pricing must not keep a page-local ladder list — its empty Headliner entry hid the $69 tier (audit v6 N1)')
})
