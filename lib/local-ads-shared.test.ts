import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { localAdEventBookable, localAdSlotVisibility, normaliseBlurb } from './local-ads-shared'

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

// Ended events and the $59 slot: since PRO-21 the buy CTA renders for
// every audience, but checkout validation refuses an event that has
// finished or isn't going ahead with a 409. The public feed applies the
// same bookability test (localAdEventBookable — the one definition both
// enforcers call) and reports slotsLeft: 0 for such an event, so its page
// keeps showing any live recommendations but offers no purchase.

const NOW = new Date('2026-11-29T12:00:00Z')
const DAY = 24 * 3600e3

test('an upcoming event that is going ahead is bookable', () => {
  assert.equal(localAdEventBookable({ date: new Date(NOW.getTime() + 7 * DAY), endDate: null, status: 'SCHEDULED' }, NOW), true)
  assert.equal(localAdEventBookable({ date: new Date(NOW.getTime() + 7 * DAY), endDate: null, status: 'RESCHEDULED' }, NOW), true)
})

test('an event past its final day and the grace day is not bookable', () => {
  assert.equal(localAdEventBookable({ date: new Date(NOW.getTime() - 3 * DAY), endDate: null, status: 'SCHEDULED' }, NOW), false)
})

test('an event inside its grace day is still bookable', () => {
  // Started 12 hours ago with no endDate: the window closes at the end of
  // the event's final day plus a day of grace, so it can still be sold.
  assert.equal(localAdEventBookable({ date: new Date(NOW.getTime() - 12 * 3600e3), endDate: null, status: 'SCHEDULED' }, NOW), true)
})

test('the final day is the endDate when one is set', () => {
  assert.equal(localAdEventBookable({ date: new Date(NOW.getTime() - 5 * DAY), endDate: new Date(NOW.getTime() + 2 * DAY), status: 'SCHEDULED' }, NOW), true)
  assert.equal(localAdEventBookable({ date: new Date(NOW.getTime() + 2 * DAY), endDate: new Date(NOW.getTime() - 3 * DAY), status: 'SCHEDULED' }, NOW), false)
})

test('an event that is not going ahead is not bookable, even in the future', () => {
  assert.equal(localAdEventBookable({ date: new Date(NOW.getTime() + 7 * DAY), endDate: null, status: 'CANCELLED' }, NOW), false)
  assert.equal(localAdEventBookable({ date: new Date(NOW.getTime() + 7 * DAY), endDate: null, status: 'POSTPONED' }, NOW), false)
})

test('checkout validation and the slot feed share the one bookability test', () => {
  const lib = read('../lib/local-ads.ts')
  assert.match(lib, /if \(!localAdEventBookable\(event\)\)/)
  // The old inline copy of the test must not come back — two copies drift.
  assert.doesNotMatch(lib, /BOOKABLE\.includes/)
  assert.doesNotMatch(lib, /endsAt <= new Date\(\)/)
  const feed = read('../app/api/local-ads/route.ts')
  assert.match(feed, /localAdEventBookable\(event\)/)
  assert.match(feed, /slotsLeft: bookable \? Math\.max\(0, MAX_ADS_PER_EVENT - ads\.length\) : 0/)
  // Live recommendations return whatever the bookability answer is — only
  // the slot count is gated, never the ads themselves.
  assert.match(feed, /ads: ads\.map\(/)
})

test('normaliseBlurb measures a description the way the server does (PRO-22)', () => {
  assert.equal(normaliseBlurb('  Pre-show  set\n\nmenu  '), 'Pre-show set menu')
  assert.equal(normaliseBlurb(''), '')
  assert.equal(normaliseBlurb('   '), '')
  assert.equal(normaliseBlurb('x'.repeat(161)).length, 161)
  assert.equal(normaliseBlurb('  ' + 'x'.repeat(159) + '  ').length, 159)
})
