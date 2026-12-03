import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { eventEntryLine } from './event-entry'

const mapView = readFileSync(new URL('../components/map-view.tsx', import.meta.url), 'utf8')
const browse = readFileSync(new URL('../app/local/local-browse.tsx', import.meta.url), 'utf8')
const turnstile = readFileSync(new URL('../components/featured-turnstile.tsx', import.meta.url), 'utf8')
const home = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')
const detail = readFileSync(new URL('../app/events/[id]/_components/event-detail-client.tsx', import.meta.url), 'utf8')

// Audit v3 N15 (batch B25) — the minor bundle, one pin per item.

test('N15a: the map carries the one-time cluster hint chip, persisted the verify-banner way', () => {
  assert.ok(mapView.includes('Tap a number to zoom into that area'), 'the hint copy is the audit wording, verbatim')
  assert.ok(mapView.includes("const CLUSTER_HINT_KEY = 'vp-map-cluster-hint-seen'"), 'a vp- localStorage key, like vp-verify-banner-dismissed')
  assert.match(mapView, /localStorage\.getItem\(CLUSTER_HINT_KEY\) === '1'/)
  assert.match(mapView, /localStorage\.setItem\(CLUSTER_HINT_KEY, '1'\)/, 'written when shown, so it can only ever show once per device')
  assert.match(mapView, /setClusterHint\(false\)/, 'and it can be dismissed')
  // The settled map behaviour is untouched: count and zoom stay in-map.
  assert.ok(mapView.includes('vp-map-count'), 'the in-map count chip is untouched')
  assert.ok(mapView.includes('aria-label="Map zoom"'), 'the in-map zoom controls are untouched')
})

test('N15b: Local hero button reads "List something" with zero listings, "Your listings" with any', () => {
  assert.match(browse, /hasListings \? 'Your listings' : 'List something'/)
  assert.match(browse, /onClick=\{onMine\}/, 'same button, same destination — label only')
  assert.ok(!browse.includes('>Your listings</button>'), 'the unconditional old label is gone')
})

test('N15c: the Spotlight house tile is a plain signpost, not a card-styled scroll link', () => {
  assert.ok(!turnstile.includes('href="#line-up"'), 'no element links to #line-up anymore')
  assert.ok(!turnstile.includes('Browse the board'), 'the pseudo-CTA line is gone')
  assert.ok(turnstile.includes('Keep scrolling'), 'it reads as the scroll cue it is')
  assert.ok(turnstile.includes('HOUSE AD'), 'the owner-ratified house-ad label stays')
  assert.ok(home.includes('id="line-up"'), 'the anchor target itself is untouched')
})

test('N15d: the entry line renders only from source data that states the claim', () => {
  // Explicit source wording in the captured description.
  assert.equal(eventEntryLine({ description: 'Bookings essential for this performance.' }), 'Bookings essential')
  assert.equal(eventEntryLine({ description: 'Please note: bookings required.' }), 'Bookings essential')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome on the night.' }), 'Walk-ins welcome')
  assert.equal(eventEntryLine({ description: 'No bookings required — just come along.' }), 'Walk-ins welcome')
  assert.equal(eventEntryLine({ description: 'Bookings not required.' }), 'Walk-ins welcome')
  // The structured free flag.
  assert.equal(eventEntryLine({ isFree: true }), 'Free entry')
  assert.equal(eventEntryLine({ isFree: true, description: 'Bookings essential.' }), 'Bookings essential', 'a free event that must be booked states the booking rule')
  // Nothing stated → nothing rendered. A ticket link, a price or a
  // bare mention of booking never become a claim.
  assert.equal(eventEntryLine({}), null)
  assert.equal(eventEntryLine({ isFree: false, description: 'A lovely evening of jazz.' }), null)
  assert.equal(eventEntryLine({ description: 'Book your team in for trivia night fun.' }), null)
  assert.equal(eventEntryLine({ description: 'Group bookings required for tables of eight.' }), null, 'a group-only qualification does not support the general claim')
  assert.equal(eventEntryLine({ description: null, isFree: null }), null)
  // The page wires it into the details card's structured facts only.
  assert.ok(detail.includes('eventEntryLine({ isFree: event?.isFree, description: event?.description })'))
  assert.match(detail, /entryLine \? <EventDetailRow icon=\{entryIcon\}>\{entryLine\}<\/EventDetailRow> : null/)
})
