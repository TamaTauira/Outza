import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { localAdSlotVisibility } from './local-ads-shared'

// PRO-21: the "Make a night of it / Put your venue here · $59" slot on event
// pages rendered only for promoter accounts, so a venue owner browsing on a
// plain consumer account never saw the product exists. Tama's call
// (2026-11-29): show it to everyone. These pins hold the audience matrix —
// the visibility decision takes no role input at all — and hold the line
// that relaxing the render did not relax the point of sale: the checkout
// API still refuses signed-out visitors (401) and non-promoters (403).

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('an event with no ad yet shows the section and the buy button', () => {
  // The state every audience lands in on most event pages — signed-out,
  // consumer and promoter alike. Before PRO-21 only promoters saw it.
  const v = localAdSlotVisibility({ adCount: 0, slotsLeft: 1, youHaveOne: false })
  assert.equal(v.showSection, true)
  assert.equal(v.showBuyButton, true)
})

test('a live ad keeps the section but the taken slot hides the buy button', () => {
  const v = localAdSlotVisibility({ adCount: 1, slotsLeft: 0, youHaveOne: false })
  assert.equal(v.showSection, true)
  assert.equal(v.showBuyButton, false)
})

test('the promoter who bought the slot sees the section, not the buy button', () => {
  // Promoter rendering is unchanged by PRO-21: their own ad shows with the
  // dashboard note, and they are not offered the slot a second time.
  const v = localAdSlotVisibility({ adCount: 1, slotsLeft: 0, youHaveOne: true })
  assert.equal(v.showSection, true)
  assert.equal(v.showBuyButton, false)
})

test('nothing to show and nothing to sell renders no section', () => {
  const v = localAdSlotVisibility({ adCount: 0, slotsLeft: 0, youHaveOne: false })
  assert.equal(v.showSection, false)
  assert.equal(v.showBuyButton, false)
})

test('already holding the slot hides the buy button even if a slot reads free', () => {
  const v = localAdSlotVisibility({ adCount: 0, slotsLeft: 1, youHaveOne: true })
  assert.equal(v.showBuyButton, false)
})

test('the event-page slot gates on the shared visibility helper, not on role', () => {
  const component = read('../components/local-recommendations.tsx')
  assert.match(component, /localAdSlotVisibility\(\{ adCount: ads\.length, slotsLeft, youHaveOne \}\)/)
  assert.match(component, /!slot\.showSection/)
  assert.match(component, /const canBuy = slot\.showBuyButton/)
  // The old promoter-only render gate must not come back.
  assert.doesNotMatch(component, /promoter && slotsLeft/)
  assert.doesNotMatch(component, /!promoter \|\| slotsLeft/)
})

test('the checkout API still enforces sign-in and promoter role at the point of sale', () => {
  const route = read('../app/api/local-ads/checkout/route.ts')
  assert.match(route, /if \(!me\) return unauthorized\(\)/)
  assert.match(route, /if \(!isPromoter\(me\.role\)\) return forbidden\(\)/)
})
