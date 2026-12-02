import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanItineraryItems, cleanTombstones, mergeItineraryItems, mergeTombstones, sameItineraryItems, type ItineraryItemLike } from './itinerary-sync'

const stop = (id: string, extra: Partial<ItineraryItemLike> = {}): ItineraryItemLike => ({
  id, kind: 'event', title: `Stop ${id}`, date: '2026-12-05', time: '19:00', endTime: null,
  venueName: 'Venue', suburb: null, note: null, addedAt: 100, ...extra,
})

test('cleaning drops malformed stops and caps the list', () => {
  const cleaned = cleanItineraryItems([
    stop('a'),
    { id: 'no-title', date: '2026-12-05' },
    { id: 'bad-date', title: 'X', date: '5 Dec' },
    'junk',
    stop('a', { title: 'Duplicate id' }),
    stop('b', { kind: 'custom', note: 'x'.repeat(500) }),
  ])
  assert.deepEqual(cleaned.map((i) => i.id), ['a', 'b'])
  assert.equal(cleaned[1].kind, 'custom')
  assert.equal(cleaned[1].note?.length, 300)
  assert.deepEqual(cleanItineraryItems(null), [])
  assert.deepEqual(cleanItineraryItems({ items: [] }), [])
})

test('merge is a union: a stop on either side survives', () => {
  const local = [stop('a'), stop('b')]
  const remote = [stop('b'), stop('c')]
  const merged = mergeItineraryItems(local, remote, { remoteNewer: false })
  assert.deepEqual(merged.map((i) => i.id), ['a', 'b', 'c'])
})

test('merge conflict: the newer side wins the shared stop', () => {
  const local = [stop('a', { note: 'device edit' })]
  const remote = [stop('a', { note: 'account edit' })]
  assert.equal(mergeItineraryItems(local, remote, { remoteNewer: true })[0].note, 'account edit')
  assert.equal(mergeItineraryItems(local, remote, { remoteNewer: false })[0].note, 'device edit')
})

test('tombstones keep a cleared stop cleared across merges, but a re-add survives', () => {
  const tombstones = mergeTombstones({ a: 500 }, { a: 300, b: 700 })
  assert.deepEqual(tombstones, { a: 500, b: 700 })
  // Stop "a" was added at 100 and removed at 500: gone from both sides.
  const merged = mergeItineraryItems([stop('a')], [stop('a'), stop('b', { addedAt: 100 })], { remoteNewer: false, tombstones })
  assert.deepEqual(merged.map((i) => i.id), [])
  // Re-added after the removal (addedAt 900 > 700): the new copy lives.
  const readded = mergeItineraryItems([stop('b', { addedAt: 900 })], [], { remoteNewer: false, tombstones })
  assert.deepEqual(readded.map((i) => i.id), ['b'])
  assert.deepEqual(cleanTombstones({ a: 5, b: 'x', c: -1 }), { a: 5 })
  assert.deepEqual(cleanTombstones([1, 2]), {})
})

test('same-list comparison ignores order but not content', () => {
  const a = [stop('a'), stop('b')]
  assert.equal(sameItineraryItems(a, [stop('b'), stop('a')]), true)
  assert.equal(sameItineraryItems(a, [stop('a', { note: 'changed' }), stop('b')]), false)
  assert.equal(sameItineraryItems(a, [stop('a')]), false)
})
