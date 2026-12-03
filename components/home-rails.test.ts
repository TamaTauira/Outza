import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hasStatedEnd, isFoldInEvent, leadWithStatedEnd, mixRail, railWithExclusions, regionRailLabel } from './home-rails'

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
