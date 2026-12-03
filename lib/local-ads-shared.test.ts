import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { localAdEventBookable, localAdSlotVisibility, normaliseAddress, normaliseBlurb, normaliseBusinessName, serialiseLocalAdUrl } from './local-ads-shared'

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

test('the event page carries no advertiser pitch: live recommendations only (H4)', () => {
  // H4 (Ruthless Audit v3) supersedes the PRO-21 slot pin for this
  // component: the "Put your venue here" buy button, the slot gate and
  // the purchase form are removed from consumer event pages — promoter
  // doors live on /promoters and the footer. The shared visibility
  // helper and the checkout API's own enforcement are untouched (the
  // helper's unit tests above and the point-of-sale test below stand).
  const component = read('../components/local-recommendations.tsx')
  assert.doesNotMatch(component, /Put your venue here/)
  assert.doesNotMatch(component, /localAdSlotVisibility/)
  assert.doesNotMatch(component, /local-ads\/checkout/)
  assert.match(component, /ads\.length === 0\) return null/, 'with no live recommendations the section renders nothing — no pitch in its place')
  assert.match(component, /\/promoters#local/, 'the one door left on the page points at the promoter surface')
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

test('the other purchase fields are measured the way the server measures them', () => {
  // Business name: trimmed, whitespace collapsed — the transform
  // validateLocalAd applies before its 2–60 length check.
  assert.equal(normaliseBusinessName('  Bella   Trattoria\n'), 'Bella Trattoria')
  assert.equal(normaliseBusinessName('  ' + 'x'.repeat(59) + '  x'), 'x'.repeat(59) + ' x')
  // Address: trimmed only — inner spacing is the typist's own.
  assert.equal(normaliseAddress('  12  Example St, Sydney  '), '12  Example St, Sydney')
  assert.equal(normaliseAddress('   '), '')
  // Website link: the serialised URL is what the server stores and what
  // its length limit judges — scheme assumed, host normalised, and no
  // truncation here (the limit lives in normaliseUrl, not the measure).
  assert.equal(serialiseLocalAdUrl('bellatrattoria.com.au/book'), 'https://bellatrattoria.com.au/book')
  assert.equal(serialiseLocalAdUrl('  https://Example.COM  '), 'https://example.com/')
  assert.equal(serialiseLocalAdUrl(''), null)
  assert.equal(serialiseLocalAdUrl('   '), null)
  assert.equal(serialiseLocalAdUrl('not a url'), null)
  assert.equal(serialiseLocalAdUrl('https://localhost'), null)
  assert.equal(serialiseLocalAdUrl('x'.repeat(400) + '.com'), 'https://' + 'x'.repeat(400) + '.com/')
  // An existing scheme is preserved (http stays http), scheme/host case
  // is normalised while path case is kept, and port/query/fragment ride
  // along — all of it counts toward the length the server judges.
  assert.equal(serialiseLocalAdUrl('http://Example.com/Path'), 'http://example.com/Path')
  assert.equal(serialiseLocalAdUrl('HTTP://A.B'), 'http://a.b/')
  assert.equal(serialiseLocalAdUrl('example.com:8080/x?q=1#frag'), 'https://example.com:8080/x?q=1#frag')
  // Percent-encoding can make the serialised form longer than the typed
  // text — the case where counting raw input would under-count.
  assert.equal(serialiseLocalAdUrl('example.com/café'), 'https://example.com/caf%C3%A9')
})

test('the server refuses over-limit purchase input instead of cutting it', () => {
  const server = read('./local-ads.ts')
  // validateLocalAd rejects an over-limit address and an over-limit
  // serialised URL with the same limits the form counts — parity is
  // real, not just a client-side fence. (normaliseUrl keeps its slice
  // as a backstop for the ad-edit route, which has no purchase form.)
  assert.match(server, /address\.length > LIMITS\.address/)
  assert.match(server, /urlSerialised\.length > LIMITS\.url/)
  assert.match(server, /serialised\.slice\(0, LIMITS\.url\)/)
})

test('the purchase form no longer lives on the consumer event page (H4)', () => {
  // The form this pin guarded was deleted with the pitch (H4(e)): there
  // is no form, no field and no submit on the event page to count or cap.
  // The server-side length enforcement the form mirrored is still pinned
  // by the validateLocalAd tests above, and checkout still enforces
  // sign-in and promoter role at the point of sale (test above).
  const form = read('../components/local-recommendations.tsx')
  assert.doesNotMatch(form, /<form/)
  assert.doesNotMatch(form, /maxLength=/)
  assert.doesNotMatch(form, /PromoterTermsCheck/)
  assert.doesNotMatch(form, /Activate .*go live|Pay .* and go live/)
})

test('the purchase form lives on the promoter surface instead, counters intact (B09 fix, red Attack 2)', () => {
  // The deleted form was the only UI caller of the checkout API; the fix
  // round rehomes it — restored, not rebuilt — in
  // components/local-ad-buy-form.tsx, behind an event picker, and the
  // promoter dashboard's Local recommendations tab renders that panel.
  const form = read('../components/local-ad-buy-form.tsx')
  assert.match(form, /fetch\('\/api\/local-ads\/checkout'/)
  assert.doesNotMatch(form, /maxLength=/)
  assert.match(form, /normaliseBusinessName\(form\.businessName\)\.length/)
  assert.match(form, /serialiseLocalAdUrl\(form\.url\)/)
  assert.match(form, /normaliseAddress\(form\.address\)\.length/)
  assert.match(form, /id="local-ad-name-alert"/)
  assert.match(form, /id="local-ad-url-alert"/)
  assert.match(form, /id="local-ad-address-alert"/)
  assert.match(form, /const anyOver = blurbOver \|\| nameOver \|\| nameUnder \|\| urlOver \|\| addressOver/)
  assert.match(form, /disabled=\{busy \|\| anyOver\}/)
  assert.match(form, /nameLength < 2 \|\| nameLength > LIMITS\.businessName/)
  assert.match(form, /urlSerialised !== null && urlSerialised\.length > LIMITS\.url/)
  assert.match(form, /normaliseAddress\(form\.address\)\.length > LIMITS\.address/)
  assert.match(form, /PromoterTermsCheck/)
  const tab = read('../app/promoter/local-ads-tab.tsx')
  assert.match(tab, /<LocalAdBuyPanel onDone=\{load\} \/>/)
  assert.doesNotMatch(tab, /Put your venue here/)
  const marketing = read('../app/promoters/marketing.tsx')
  assert.doesNotMatch(marketing, /Put your venue here/)
})