import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildProfile,
  digestPlacementAllowed,
  hasEmailAsk,
  inDigestScope,
  rankDigest,
  scoreEvent,
  type DigestEvent,
  type RankOpts,
  type TasteSource,
} from './taste'

/**
 * B4 / R-48: a promoter follow is an explicit ask, so it must shape the
 * digest the way a venue follow and a category follow already did —
 * scope, scoring, the why line, and the ask gate.
 *
 * P1-037 (owner decision, 2026-12-10): the ask gate no longer means
 * silence. A subscriber with no taste signal at all gets a popularity-
 * ranked first issue for their city; a subscriber WITH an ask whose
 * scope matches nothing still gets the honest empty selection.
 */

const source = (extra: Partial<TasteSource> = {}): TasteSource => ({
  name: 'Alex',
  city: 'Sydney',
  preferredCategories: [],
  venueNames: [],
  saved: [],
  // The generic subscriber is an ascertained adult (Children's Code
  // P0, P0-PLAN §1.5): a missing year is child-grade now, so the
  // default carries one; pass birthYear: null explicitly for the
  // unascertained case.
  birthYear: 1990,
  ...extra,
})

const event = (extra: Partial<DigestEvent> = {}): DigestEvent => ({
  id: 'ev-1',
  title: 'Warehouse Gig',
  description: null,
  date: new Date('2026-12-05T00:00:00.000Z'),
  endDate: null,
  time: '20:00',
  venueName: 'Some Hall',
  suburb: 'Marrickville',
  city: 'Sydney',
  category: 'Business',
  subTags: [],
  isFree: false,
  isLGBTI: false,
  priceMin: 40,
  imageUrl: 'https://example.com/x.jpg',
  hasImage: true,
  ageRestriction: null,
  latitude: null,
  longitude: null,
  status: 'SCHEDULED',
  duplicateOfId: null,
  promoterId: null,
  source: 'ticketmaster',
  lastVerifiedAt: null,
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  popularity: 3,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  ...extra,
})

const opts: RankOpts = {
  from: new Date('2026-12-03T00:00:00.000Z'),
  to: new Date('2026-12-10T00:00:00.000Z'),
  savedUntil: new Date('2026-12-24T00:00:00.000Z'),
  todayKey: '2026-12-03',
  nowMin: 600,
  weekend: { from: '2026-12-05', to: '2026-12-06' },
  seen: new Set(),
  promoIds: new Set(),
}

const follower = buildProfile(source({ promoters: [{ id: 'prom-1', name: 'Good Nights Co' }] }))
const gig = event({ promoterId: 'prom-1' })
const otherGig = event({ id: 'ev-2', promoterId: 'prom-9' })

test('a followed promoter’s event is in digest scope; another promoter’s is not', () => {
  assert.equal(inDigestScope(gig, follower), true)
  assert.equal(inDigestScope(otherGig, follower), false)
  assert.equal(inDigestScope(event({ id: 'ev-3' }), follower), false)
})

test('the why line names the followed promoter', () => {
  const scored = scoreEvent(gig, follower)
  assert.ok(scored.why.includes('promoter'))
  assert.equal(scored.whyLine, 'Because you follow Good Nights Co')
})

test('a promoter-only follower still gets a digest — the follow alone is an email ask', () => {
  const picked = rankDigest([gig, otherGig], follower, opts)
  assert.equal(picked.hero?.id, 'ev-1')
  assert.deepEqual(picked.usedIds, ['ev-1'])
  assert.equal(picked.fallback, false)
})

test('control: with no taste signal at all, the same event earns the popularity first issue, not silence', () => {
  const nobody = buildProfile(source())
  assert.equal(inDigestScope(gig, nobody), false)
  const picked = rankDigest([gig], nobody, opts)
  assert.equal(picked.fallback, true)
  assert.equal(picked.hero?.id, 'ev-1')
  assert.deepEqual(picked.usedIds, ['ev-1'])
})

test('the popularity first issue leads with the most popular event and orders Hot picks by popularity', () => {
  const nobody = buildProfile(source())
  const low = event({ id: 'ev-low', title: 'Quiet Gig', popularity: 2, category: 'Music', date: new Date('2026-12-04T00:00:00.000Z') })
  const top = event({ id: 'ev-top', title: 'Big Game', popularity: 30, category: 'Sports', date: new Date('2026-12-05T00:00:00.000Z') })
  const mid = event({ id: 'ev-mid', title: 'Family Fair', popularity: 12, category: 'Family', date: new Date('2026-12-05T00:00:00.000Z') })
  const late = event({ id: 'ev-late', title: 'Yoga Morning', popularity: 8, category: 'Wellness', date: new Date('2026-12-07T00:00:00.000Z') })
  const picked = rankDigest([low, top, mid, late], nobody, opts)
  assert.equal(picked.fallback, true)
  assert.equal(picked.hero?.id, 'ev-top')
  assert.deepEqual(picked.weekend.map((e) => e.id), ['ev-mid'])
  assert.deepEqual(picked.popular.map((e) => e.id), ['ev-late', 'ev-low'])
  assert.deepEqual(picked.because, [])
  assert.deepEqual(picked.saved, [])
  assert.deepEqual(new Set(picked.usedIds), new Set(['ev-top', 'ev-mid', 'ev-late', 'ev-low']))
})

test('a subscriber with an ask that matches nothing still gets the honest empty selection', () => {
  const musicFan = buildProfile(source({ preferredCategories: ['Music'] }))
  const picked = rankDigest([gig], musicFan, opts)
  assert.equal(picked.fallback, false)
  assert.equal(picked.hero, null)
  assert.deepEqual(picked.usedIds, [])
})

test('zero signal with nothing eligible still skips: empty pool, cancelled-only and out-of-window pools', () => {
  const nobody = buildProfile(source())
  assert.equal(rankDigest([], nobody, opts).hero, null)
  const cancelled = rankDigest([event({ status: 'CANCELLED' })], nobody, opts)
  assert.equal(cancelled.hero, null)
  assert.equal(cancelled.fallback, false)
  const outside = rankDigest([event({ date: new Date('2026-12-20T00:00:00.000Z') })], nobody, opts)
  assert.equal(outside.hero, null)
  assert.equal(outside.fallback, false)
})

test('the fallback hero prefers a pictured event over a more popular unpictured one, like the personalised hero', () => {
  const nobody = buildProfile(source())
  const unpictured = event({ id: 'ev-nopic', title: 'Huge Unpictured Show', popularity: 100, hasImage: false, imageUrl: null })
  const pictured = event({ id: 'ev-pic', title: 'Small Pictured Show', popularity: 5 })
  const picked = rankDigest([unpictured, pictured], nobody, opts)
  assert.equal(picked.hero?.id, 'ev-pic')
  assert.ok(picked.usedIds.includes('ev-nopic'))
})

test('a free-only vibe answer binds the fallback: paid events never headline it', () => {
  const freeOnly = buildProfile(source({ vibe: { spend: ['Free is my favourite price'] } }))
  assert.equal(freeOnly.freeOnly, true)
  const paid = event({ id: 'ev-paid', title: 'Big Ticket Show', popularity: 50, priceMin: 100, isFree: false })
  const free = event({ id: 'ev-free', title: 'Free Market', popularity: 1, priceMin: 0, isFree: true })
  const picked = rankDigest([paid, free], freeOnly, opts)
  assert.equal(picked.fallback, true)
  assert.equal(picked.hero?.id, 'ev-free')
  assert.ok(!picked.usedIds.includes('ev-paid'))
  // And with nothing free on, the answer wins over sending at all.
  assert.equal(rankDigest([paid], freeOnly, opts).hero, null)
})

test('a capped spend answer orders the fallback in-cap first, whatever the popularity gap', () => {
  const capped = buildProfile(source({ vibe: { spend: ['Under $30'] } }))
  assert.equal(capped.maxPrice, 30)
  const pricey = event({ id: 'ev-pricey', title: 'Pricey Show', popularity: 90, priceMin: 150, date: new Date('2026-12-04T00:00:00.000Z') })
  const cheap = event({ id: 'ev-cheap', title: 'Cheap Gig', popularity: 2, priceMin: 20, date: new Date('2026-12-05T00:00:00.000Z') })
  const picked = rankDigest([pricey, cheap], capped, opts)
  assert.equal(picked.fallback, true)
  assert.equal(picked.hero?.id, 'ev-cheap')
  assert.ok(picked.usedIds.includes('ev-pricey'))
})

const adultPlacement = { id: 'ev-adult', title: 'Strictly 18+ Nightclub Night', description: null, category: 'Nightlife', subTags: [], venueName: 'The Club', promoterId: null, ageRestriction: '18+' }
const familyPlacement = { id: 'ev-family', title: 'Community Picnic', description: null, category: 'Community', subTags: [], venueName: 'The Park', promoterId: null, ageRestriction: null }

test('a minor receives no sponsored placement at all, on either selection path (Children’s Code D3)', () => {
  const minor = buildProfile(source({ birthYear: 2015 }))
  assert.equal(minor.minor, true)
  assert.equal(digestPlacementAllowed(minor, adultPlacement, true), false)
  assert.equal(digestPlacementAllowed(minor, adultPlacement, false), false)
  assert.equal(digestPlacementAllowed(minor, familyPlacement, true), false)
  assert.equal(digestPlacementAllowed(minor, familyPlacement, false), false)
})

test('a child-grade profile scores nothing from together, itinerary or viewed signals (red review M4)', () => {
  const row = { id: 'ev-signal', title: 'Signal Gig', category: 'Music', venueName: 'The Hall', suburb: 'Enmore', subTags: [] }
  const minor = buildProfile(source({ birthYear: 2015, saved: [savedAnchor], viewed: [row], together: [row], itinerary: [row] }))
  assert.equal(minor.togetherIds.size, 0)
  assert.equal(minor.itineraryIds.size, 0)
  assert.equal(minor.viewedIds.size, 0)
  assert.deepEqual(minor.anchors.map((a) => a.id), ['ev-saved'], 'anchors are the member’s own saves only')
  const scored = scoreEvent(event({ id: 'ev-signal' }), minor)
  assert.ok(!scored.why.includes('together'), 'no Together bonus for a child-grade profile')
  assert.ok(!scored.why.includes('itinerary'), 'no Itinerary bonus for a child-grade profile')
  assert.ok(!scored.why.includes('viewed'), 'no viewed bonus for a child-grade profile')
  // The same rows DO score for an adult — the gate is the age state, not the data.
  const adult = buildProfile(source({ viewed: [row], together: [row], itinerary: [row] }))
  assert.equal(adult.togetherIds.size, 1)
  assert.equal(adult.itineraryIds.size, 1)
})

test('an unascertained subscriber is child-grade: minor path, no vibe profiling, no placements', () => {
  const unknown = buildProfile(source({ birthYear: null, vibe: { spend: ['Under $30'], vibes: ['Family fun'] } }))
  assert.equal(unknown.minor, true)
  assert.equal(unknown.family, false)
  assert.equal(unknown.maxPrice, null)
  assert.equal(digestPlacementAllowed(unknown, familyPlacement, true), false)
  assert.equal(digestPlacementAllowed(unknown, familyPlacement, false), false)
})

test('a family profile never receives an adults-only placement; an adult fallback reader still can', () => {
  const family = buildProfile(source({ vibe: { vibes: ['Family fun'] } }))
  assert.equal(family.family, true)
  assert.equal(digestPlacementAllowed(family, adultPlacement, true), false)
  assert.equal(digestPlacementAllowed(family, familyPlacement, true), true)
  const adult = buildProfile(source())
  assert.equal(digestPlacementAllowed(adult, adultPlacement, true), true)
  // On the personalised path the taste scope still decides for adults.
  assert.equal(digestPlacementAllowed(adult, adultPlacement, false), false)
})

test('the fallback honours the same exclusions: promoted and already-sent events stay out of the editorial picks', () => {
  const nobody = buildProfile(source())
  const promoted = event({ id: 'ev-promo', title: 'Promoted Show', popularity: 99 })
  const seen = event({ id: 'ev-seen', title: 'Seen Show', popularity: 50 })
  const plain = event({ id: 'ev-plain', title: 'Plain Show', popularity: 5 })
  const picked = rankDigest([promoted, seen, plain], nobody, { ...opts, promoIds: new Set(['ev-promo']), seen: new Set(['ev-seen']) })
  assert.equal(picked.fallback, true)
  assert.equal(picked.hero?.id, 'ev-plain')
  assert.deepEqual(picked.usedIds, ['ev-plain'])
})

test('a nameless promoter follow is dropped rather than rendered blank', () => {
  const profile = buildProfile(source({ promoters: [{ id: 'prom-1', name: '  ' }] }))
  assert.equal(profile.promoterNames.size, 0)
  assert.equal(inDigestScope(gig, profile), false)
})

/**
 * P1-037: the zero-signal gate. hasEmailAsk is what pickEvents surfaces as
 * Picked.noScope, so a composition skip can be recorded with its true cause
 * instead of masquerading as an event shortage.
 */
const savedAnchor = { id: 'ev-saved', title: 'Saved Gig', category: 'Music', venueName: 'Enmore Theatre', suburb: 'Enmore', subTags: [] }

test('a brand-new subscriber with no signal has no email ask', () => {
  assert.equal(hasEmailAsk(buildProfile(source())), false)
})

test('preferred categories are an ask', () => {
  assert.equal(hasEmailAsk(buildProfile(source({ preferredCategories: ['Music'] }))), true)
})

test('a saved event is an ask', () => {
  assert.equal(hasEmailAsk(buildProfile(source({ saved: [savedAnchor] }))), true)
})

test('a promoter follow alone is an email ask', () => {
  assert.equal(hasEmailAsk(follower), true)
})

test('a followed venue is an ask only when its name is long enough to match', () => {
  assert.equal(hasEmailAsk(buildProfile(source({ venueNames: ['Enmore Theatre'] }))), true)
  assert.equal(hasEmailAsk(buildProfile(source({ venueNames: ['Bar'] }))), false)
})

test('rankDigest composes the popularity first issue for a no-signal subscriber when events exist', () => {
  // P1-037 content leg (owner decision, 2026-12-10): this replaces the
  // observability leg's pin of the old gate, which returned an empty
  // selection here. The gate still decides WHO gets the fallback —
  // hasEmailAsk above — but an eligible city pool now composes an issue.
  const picked = rankDigest([event()], buildProfile(source()), opts)
  assert.equal(picked.fallback, true)
  assert.equal(picked.hero?.id, 'ev-1')
  assert.deepEqual(picked.weekend, [])
})

test('rankDigest composes a hero once the subscriber has an ask', () => {
  const picked = rankDigest([event()], buildProfile(source({ preferredCategories: ['Business'] })), opts)
  assert.equal(picked.hero?.id, 'ev-1')
  assert.equal(picked.fallback, false)
})

test('the personalised hero skips a known low-quality picture when a clean pictured alternative exists', () => {
  const lowQ = event({ id: 'ev-lowq', promoterId: 'prom-1', imageLowQuality: true })
  const clean = event({ id: 'ev-clean', promoterId: 'prom-1' })
  const picked = rankDigest([lowQ, clean], follower, opts)
  assert.equal(picked.hero?.id, 'ev-clean')
})

test('a low-quality picture still headlines the personalised issue when it is the only picture', () => {
  const lowQ = event({ id: 'ev-lowq', promoterId: 'prom-1', imageLowQuality: true })
  const plain = event({ id: 'ev-plain', promoterId: 'prom-1', hasImage: false, imageUrl: null })
  const picked = rankDigest([plain, lowQ], follower, opts)
  assert.equal(picked.hero?.id, 'ev-lowq')
})

test('hero: the saved-event promotion also skips a known low-quality picture', () => {
  const lowSaved = event({ id: 'ev-saved-low', title: 'Saved Low', date: new Date('2026-12-05T00:00:00.000Z'), imageLowQuality: true })
  const cleanSaved = event({ id: 'ev-saved-clean', title: 'Saved Clean', date: new Date('2026-12-06T00:00:00.000Z') })
  const anchors = [
    { id: 'ev-saved-low', title: 'Saved Low', category: 'Music', venueName: 'Enmore Theatre', suburb: 'Enmore', subTags: [] },
    { id: 'ev-saved-clean', title: 'Saved Clean', category: 'Music', venueName: 'Enmore Theatre', suburb: 'Enmore', subTags: [] },
  ]
  const picked = rankDigest([lowSaved, cleanSaved], buildProfile(source({ saved: anchors })), opts)
  assert.equal(picked.fallback, false)
  assert.equal(picked.hero?.id, 'ev-saved-clean')
  assert.deepEqual(picked.saved.map((e) => e.id), ['ev-saved-low'])
})

test('the popularity first-issue hero skips a known low-quality picture for a clean one', () => {
  const nobody = buildProfile(source())
  const lowQ = event({ id: 'ev-lowq', title: 'Tiny Poster Show', popularity: 50, imageLowQuality: true })
  const clean = event({ id: 'ev-clean', title: 'Clean Poster Show', popularity: 10 })
  const picked = rankDigest([lowQ, clean], nobody, opts)
  assert.equal(picked.fallback, true)
  assert.equal(picked.hero?.id, 'ev-clean')
})

test('the popularity hero still uses a low-quality picture when no clean picture exists', () => {
  const nobody = buildProfile(source())
  const lowQ = event({ id: 'ev-lowq', title: 'Tiny Poster Show', popularity: 50, imageLowQuality: true })
  const plain = event({ id: 'ev-plain', title: 'Huge Unpictured Show', popularity: 90, hasImage: false, imageUrl: null })
  const picked = rankDigest([plain, lowQ], nobody, opts)
  assert.equal(picked.hero?.id, 'ev-lowq')
})
