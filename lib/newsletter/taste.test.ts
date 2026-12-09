import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildProfile,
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
 * scope, scoring, the why line, and the "send nothing" gate.
 */

const source = (extra: Partial<TasteSource> = {}): TasteSource => ({
  name: 'Alex',
  city: 'Sydney',
  preferredCategories: [],
  venueNames: [],
  saved: [],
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
})

test('control: with no follows at all, the same event earns no digest', () => {
  const nobody = buildProfile(source())
  assert.equal(inDigestScope(gig, nobody), false)
  const picked = rankDigest([gig], nobody, opts)
  assert.equal(picked.hero, null)
  assert.deepEqual(picked.usedIds, [])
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

test('rankDigest composes nothing for a no-signal subscriber even when events exist', () => {
  const picked = rankDigest([event()], buildProfile(source()), opts)
  assert.equal(picked.hero, null)
  assert.deepEqual(picked.weekend, [])
})

test('rankDigest composes a hero once the subscriber has an ask', () => {
  const picked = rankDigest([event()], buildProfile(source({ preferredCategories: ['Business'] })), opts)
  assert.equal(picked.hero?.id, 'ev-1')
})
