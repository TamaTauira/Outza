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

test('N15d: the entry line renders only from the structured isFree flag', () => {
  // The structured free flag — the only surviving source.
  assert.equal(eventEntryLine({ isFree: true }), 'Free entry')
  assert.equal(eventEntryLine({ isFree: true, description: 'A lovely evening of jazz.' }), 'Free entry', 'the flag renders regardless of description text')
  assert.equal(eventEntryLine({ isFree: true, description: 'Bookings essential.' }), 'Free entry', 'a free event whose description mentions booking still renders only the structured line')
  assert.equal(eventEntryLine({ isFree: true, description: 'Students must book in advance.' }), 'Free entry', 'a subgroup booking duty in the description never overrides the structured line')
  // Nothing stated by the flag → nothing rendered, whatever the
  // description says. The wording-based claims were CUT before merge
  // (the coordinator's pre-committed decision, applied at delta red
  // round 5 — RED5.md): five review rounds each found the description
  // parser rendering a scoped claim as the unqualified general claim
  // in a new syntactic position, so no description wording renders
  // a line at all.
  assert.equal(eventEntryLine({}), null)
  assert.equal(eventEntryLine({ isFree: false }), null)
  assert.equal(eventEntryLine({ description: null, isFree: null }), null)
  assert.equal(eventEntryLine({ isFree: false, description: 'A lovely evening of jazz.' }), null)
  assert.equal(eventEntryLine({ description: 'Book your team in for trivia night fun.' }), null)
  // Booking claims in every position the five rounds fenced — and
  // the two positions round 5 could not fence — now render nothing.
  assert.equal(eventEntryLine({ description: 'Bookings essential.' }), null, 'a bare booking claim in the description renders nothing after the cut')
  assert.equal(eventEntryLine({ description: 'Bookings essential for this performance.' }), null, 'an event-scoped booking claim renders nothing after the cut')
  assert.equal(eventEntryLine({ description: 'You must book tickets in advance.' }), null, 'a universal-subject must-book claim renders nothing after the cut')
  assert.equal(eventEntryLine({ description: 'Tickets must be booked in advance.' }), null, 'the tickets-must-be-booked form renders nothing after the cut')
  assert.equal(eventEntryLine({ description: 'Group bookings required for tables of eight.' }), null, 'a group-only qualification renders nothing')
  assert.equal(eventEntryLine({ description: 'Bookings essential for groups of 10 or more. Everyone else can just turn up.' }), null, 'a group-scoped claim with a turn-up contrast renders nothing')
  assert.equal(eventEntryLine({ description: 'Students must book in advance.' }), null, 'a subgroup-subject must-book claim renders nothing')
  assert.equal(eventEntryLine({ description: "Students' bookings are essential." }), null, 'a possessive subgroup-subject claim (red round 5) renders nothing')
  assert.equal(eventEntryLine({ description: 'Students: you must book in advance.' }), null, 'a vocative subgroup addressee (red round 5) renders nothing')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for general admission. Students\' bookings are essential.' }), null, 'the round-5 worst form renders nothing at all')
  // Walk-in claims likewise render nothing without the flag.
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome on the night.' }), null, 'a walk-in statement in the description renders nothing after the cut')
  assert.equal(eventEntryLine({ description: 'No bookings required — just come along.' }), null, 'a no-booking statement in the description renders nothing after the cut')
  assert.equal(eventEntryLine({ description: 'Walk-ins welcome for general admission, students must book in advance.' }), null, 'a general walk-in statement with a scoped booking duty renders nothing after the cut')
  // The page wires it into the details card's structured facts only.
  assert.ok(detail.includes('eventEntryLine({ isFree: event?.isFree, description: event?.description })'))
  assert.match(detail, /entryLine \? <EventDetailRow icon=\{entryIcon\}>\{entryLine\}<\/EventDetailRow> : null/)
})
