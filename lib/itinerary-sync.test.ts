import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cleanItineraryItems, cleanTombstones, mergeItineraryItems, mergeTombstones, sameItineraryItems, sameTombstones, type ItineraryItemLike } from './itinerary-sync'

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

test('cleaning carries a stop end date through the sync round-trip (F3)', () => {
  // publishedEndTime in lib/itinerary tells a genuine later-day 23:59
  // finish from the same-day sentinel by the end date — the account
  // sync must not strip it, or a synced stop would lose its finish.
  const cleaned = cleanItineraryItems([stop('a', { endDate: '2026-12-07', endTime: '23:59' })])
  assert.equal(cleaned[0].endDate, '2026-12-07')
  assert.equal(cleanItineraryItems([stop('a')])[0].endDate, null)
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

test('comparisons ignore key order (JSONB round-trips reorder keys)', () => {
  const a = stop('a')
  const shuffled = { addedAt: a.addedAt, note: a.note, imageUrl: a.imageUrl, suburb: a.suburb, endTime: a.endTime, time: a.time, date: a.date, venueName: a.venueName, kind: a.kind, title: a.title, id: a.id } as ItineraryItemLike
  assert.equal(sameItineraryItems([a], [shuffled]), true)
  assert.equal(sameTombstones({ a: 1, b: 2 }, { b: 2, a: 1 }), true)
  assert.equal(sameTombstones({ a: 1 }, { a: 2 }), false)
  // The tombstone cap keeps the newest removals, not the oldest.
  const many: Record<string, number> = {}
  for (let i = 0; i < 600; i += 1) many[`s${i}`] = i + 1
  const cleaned = cleanTombstones(many)
  assert.equal(Object.keys(cleaned).length, 500)
  assert.equal(cleaned.s599, 600)
  assert.equal(cleaned.s0, undefined)
})

test('same-list comparison catches an edit to any single field', () => {
  const base = stop('a', { okWith: ['x'], lat: -33.8, lng: 151.2, order: 1, href: '/events/a', place: '1 Main St', city: 'sydney', stopCategory: 'Food', adId: 'ad1' })
  const mutations: Partial<ItineraryItemLike>[] = [
    { kind: 'custom' }, { title: 'Other' }, { date: '2026-12-06' }, { time: '20:00' }, { endTime: '22:00' },
    { venueName: 'Elsewhere' }, { suburb: 'Surry Hills' }, { note: 'note' }, { addedAt: 101 }, { endDate: '2026-12-07' },
    { href: '/events/b' }, { place: '2 Main St' }, { city: 'melbourne' }, { lat: -33.9 }, { lng: 151.3 },
    { geoFailed: true }, { okWith: ['y'] }, { okWith: [] }, { adId: 'ad2' }, { stopCategory: 'Drink' },
    { imageUrl: 'https://img.example/x.jpg' }, { order: 2 },
  ]
  for (const mutation of mutations) {
    assert.equal(sameItineraryItems([base], [{ ...base, ...mutation }]), false, `mutation ${JSON.stringify(mutation)} must read as different`)
  }
  assert.equal(sameItineraryItems([base], [{ ...base }]), true)
})

test('same-list comparison ignores order but not content', () => {
  const a = [stop('a'), stop('b')]
  assert.equal(sameItineraryItems(a, [stop('b'), stop('a')]), true)
  assert.equal(sameItineraryItems(a, [stop('a', { note: 'changed' }), stop('b')]), false)
  assert.equal(sameItineraryItems(a, [stop('a')]), false)
})
