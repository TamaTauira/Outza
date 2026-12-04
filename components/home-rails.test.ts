import assert from 'node:assert/strict'
import { test } from 'node:test'
import { excludeOutliersFromLead, hasStatedEnd, homeRailOrder, isFoldInEvent, leadWithStatedEnd, mixRail, priceOutlierThreshold, railPriceAmount, railWithExclusions, regionRailLabel } from './home-rails'

const row = (id: string, sponsored = false) => ({
  id, title: id, date: '2026-11-12', time: '19:00', venueName: 'Hall', category: 'Music', isFree: false, price: null, sponsored,
})

test('sponsored cards lead a rail and ids are not repeated', () => {
  const mixed = mixRail([row('s1', true), row('a')], [row('a'), row('b'), row('c'), row('d'), row('e')], 5)
  assert.deepEqual(mixed.map((ev) => ev.id), ['s1', 'a', 'b', 'c', 'd'])
  assert.equal(mixed[0].sponsored, true)
})

test('exclusions hold while the rail still reaches four cards', () => {
  const organic = [row('a'), row('b'), row('c'), row('d'), row('e'), row('f')]
  const mixed = railWithExclusions([], organic, new Set(['a', 'b']))
  assert.deepEqual(mixed.map((ev) => ev.id), ['c', 'd', 'e', 'f'])
})

test('exclusions never kill a rail that reaches four without them', () => {
  const organic = [row('a'), row('b'), row('c'), row('d')]
  const mixed = railWithExclusions([], organic, new Set(['a', 'b', 'c']))
  assert.deepEqual(mixed.map((ev) => ev.id), ['a', 'b', 'c', 'd'])
})

test('a rail short either way falls back to the fuller mix for id claiming', () => {
  const organic = [row('a'), row('b'), row('c')]
  const mixed = railWithExclusions([], organic, new Set(['a']))
  assert.deepEqual(mixed.map((ev) => ev.id), ['a', 'b', 'c'])
})

test('the fold-in rail name comes from the board coverage label (H13)', () => {
  assert.equal(regionRailLabel('Sydney'), 'Tonight across the NSW Coast')
  assert.equal(regionRailLabel('Melbourne'), null)
  assert.equal(regionRailLabel(''), null)
})

test('fold-in membership reuses the board area groups (H13)', () => {
  // Filed under the region member city outright.
  assert.equal(isFoldInEvent({ city: 'Newcastle', suburb: 'Callaghan' }, 'Sydney'), true)
  // Sydney-filed but physically in the Illawarra, by suburb and by pin.
  assert.equal(isFoldInEvent({ city: 'Sydney', suburb: 'Wollongong' }, 'Sydney'), true)
  assert.equal(isFoldInEvent({ city: 'Sydney', suburb: 'Callaghan', latitude: -32.892, longitude: 151.704 }, 'Sydney'), true)
  // Metro Sydney stays metro, and a board with no area groups has no fold-in.
  assert.equal(isFoldInEvent({ city: 'Sydney', suburb: 'Surry Hills' }, 'Sydney'), false)
  assert.equal(isFoldInEvent({ city: 'Melbourne', suburb: 'Wollongong' }, 'Melbourne'), false)
})

test('a stated end is an end clock, an end instant, or a multi-day span (H13)', () => {
  const base = { date: '2026-11-12', endTime: null, endsAt: null, endDate: null }
  assert.equal(hasStatedEnd({ ...base, endTime: '21:00' }), true)
  assert.equal(hasStatedEnd({ ...base, endsAt: '2026-11-12T11:00:00.000Z' }), true)
  assert.equal(hasStatedEnd({ ...base, endDate: '2026-11-14' }), true)
  assert.equal(hasStatedEnd({ ...base, endDate: '2026-11-12' }), false)
  assert.equal(hasStatedEnd(base), false)
})

test('an event with no end time never leads a Tonight rail (H13)', () => {
  const timed = (id: string, endTime: string | null) => ({ ...row(id), endTime })
  const mixed = leadWithStatedEnd([timed('open-ended', null), timed('timed-a', '21:00'), timed('timed-b', '22:00')])
  assert.deepEqual(mixed.map((ev) => ev.id), ['timed-a', 'open-ended', 'timed-b'])
  // A stated-end lead stands, and an all-open-ended rail keeps its order.
  assert.deepEqual(leadWithStatedEnd([timed('timed-a', '21:00'), timed('open-ended', null)]).map((ev) => ev.id), ['timed-a', 'open-ended'])
  assert.deepEqual(leadWithStatedEnd([timed('a', null), timed('b', null)]).map((ev) => ev.id), ['a', 'b'])
})

test('the coast rail sits below This weekend for a Sydney board, and only there (H8b)', () => {
  assert.deepEqual(homeRailOrder('Sydney'), ['tonight', 'weekend', 'coast'])
  assert.deepEqual(homeRailOrder('Melbourne'), ['tonight', 'weekend'])
  assert.deepEqual(homeRailOrder('Brisbane'), ['tonight', 'weekend'])
  assert.deepEqual(homeRailOrder(''), ['tonight', 'weekend'])
})

test('the outlier threshold is the candidate pool 99th percentile, with a minimum pool (H8c)', () => {
  // 19 priced candidates: too small to judge, no threshold, no exclusions.
  assert.equal(priceOutlierThreshold(Array.from({ length: 19 }, (_, i) => 10 + i)), null)
  assert.equal(priceOutlierThreshold([]), null)
  // A flat pool has no outlier: the threshold is the shared price itself.
  assert.equal(priceOutlierThreshold(Array.from({ length: 40 }, () => 50)), 50)
  // The audit's shape: 39 ordinary prices up to $100 and one $880 top.
  const pool = [...Array.from({ length: 39 }, (_, i) => 10 + Math.round((i * 90) / 38)), 880]
  const threshold = priceOutlierThreshold(pool)
  assert.ok(threshold != null && threshold > 100 && threshold < 880, `threshold ${threshold} sits between the ordinary pool and the outlier`)
})

test('a price reads from the numeric columns first, then the string, free is zero (H8c)', () => {
  const base = { isFree: false, price: null as string | null, priceMin: null as number | null, priceMax: null as number | null }
  assert.equal(railPriceAmount({ ...base, priceMin: 75, priceMax: 240 }), 240)
  assert.equal(railPriceAmount({ ...base, price: '$75 – $240' }), 240)
  assert.equal(railPriceAmount({ ...base, isFree: true }), 0)
  assert.equal(railPriceAmount(base), null)
})

test('an extreme-price outlier leaves the Tonight lead slots but stays in the rail (H8c)', () => {
  const priced = (id: string, amount: number) => ({ ...row(id), priceMin: amount, priceMax: amount })
  const items = [priced('yacht', 880), priced('a', 20), priced('b', 30), priced('c', 40), priced('d', 50)]
  const out = excludeOutliersFromLead(items, 500)
  assert.deepEqual(out.map((ev) => ev.id), ['a', 'b', 'yacht', 'c', 'd'])
  assert.ok(out.some((ev) => ev.id === 'yacht'), 'the outlier remains in the rail, demoted from the lead slots only')
  // With no threshold (small pool) or no outlier in the lead, the order stands.
  assert.deepEqual(excludeOutliersFromLead(items, null).map((ev) => ev.id), ['yacht', 'a', 'b', 'c', 'd'])
  const noLeadOutlier = [priced('a', 20), priced('b', 30), priced('yacht', 880), priced('c', 40)]
  assert.deepEqual(excludeOutliersFromLead(noLeadOutlier, 500).map((ev) => ev.id), ['a', 'b', 'yacht', 'c'])
})

test('the outlier threshold exists at exactly 20 priced candidates (H8c, red fix round)', () => {
  // 19 degrades to null (pinned above); 20 is the smallest pool that
  // produces a threshold — the interpolated p99 of $10..$29.
  const threshold = priceOutlierThreshold(Array.from({ length: 20 }, (_, i) => 10 + i))
  assert.ok(threshold != null && threshold > 28 && threshold < 29, `threshold ${threshold} is the interpolated p99 of a 20-price pool`)
})

test('a duplicated extreme top cannot keep the Tonight lead slots, and a flat pool excludes nothing (H8c, red fix round)', () => {
  const priced = (id: string, amount: number) => ({ ...row(id), priceMin: amount, priceMax: amount })
  // 38 ordinary prices up to $100 and TWO $880 tops: plain p99
  // interpolation lands on 880 itself, so neither copy reads as an
  // outlier. The threshold is capped at the next distinct price.
  const dupPool = [...Array.from({ length: 38 }, (_, i) => 10 + Math.round((i * 90) / 37)), 880, 880]
  const threshold = priceOutlierThreshold(dupPool)
  assert.equal(threshold, 100, 'the threshold is capped at the next distinct price below the repeated $880 maximum')
  const items = [priced('yacht1', 880), priced('yacht2', 880), priced('a', 20), priced('b', 30), priced('c', 40)]
  const out = excludeOutliersFromLead(items, threshold)
  assert.deepEqual(out.map((ev) => ev.id), ['a', 'b', 'yacht1', 'yacht2', 'c'], 'both $880 cards leave the lead slots and stay in the rail, in their original relative order')
  // A flat pool has no lower distinct price: the threshold stays at
  // the shared price, nothing is above it, and the order stands.
  const flatThreshold = priceOutlierThreshold(Array.from({ length: 40 }, () => 50))
  const flat = [priced('a', 50), priced('b', 50), priced('c', 50), priced('d', 50)]
  assert.deepEqual(excludeOutliersFromLead(flat, flatThreshold).map((ev) => ev.id), ['a', 'b', 'c', 'd'])
})
