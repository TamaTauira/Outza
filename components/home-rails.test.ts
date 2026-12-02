import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mixRail, railWithExclusions } from './home-rails'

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
