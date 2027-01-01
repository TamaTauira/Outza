import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  classifyItineraryWrite,
  itineraryAgeGate,
  judgeItineraryItems,
  visibleStoredItineraryIds,
  type ItineraryLiveEvent,
} from './app-itinerary'
import type { ItineraryItemLike } from './itinerary-sync'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// A fixed "now" so conservative ages are exact: on 2026-06-15 the
// youngest age for a birth year is 2026 - year - 1.
const NOW = new Date('2026-06-15T00:00:00Z')

test('the age gate: undeclared and under-15 cannot add, 15-17 and adults can', () => {
  const undeclared = itineraryAgeGate(null, NOW)
  assert.equal(undeclared?.status, 403)
  assert.equal(undeclared?.code, 'age_declaration_required')
  assert.equal(undeclared?.ageState, 'unascertained')
  assert.equal(itineraryAgeGate(undefined, NOW)?.code, 'age_declaration_required')

  const under15 = itineraryAgeGate(2011, NOW)
  assert.equal(under15?.status, 403)
  assert.equal(under15?.code, 'below_minimum_age')

  assert.equal(itineraryAgeGate(2010, NOW), null, 'youngest 15 may add')
  assert.equal(itineraryAgeGate(2008, NOW), null, 'youngest 17 may add')
  assert.equal(itineraryAgeGate(2007, NOW), null, 'youngest 18 may add')
})

test('write classification: removal/rename/reorder/note subsets are never additions', () => {
  const stored = new Set(['ev1', 'ev2', 'custom-1'])
  assert.equal(
    classifyItineraryWrite({ items: [{ id: 'ev1' }] }, stored),
    'removal',
    'subset PUT (removal) is ungated',
  )
  assert.equal(
    classifyItineraryWrite({ items: [] }, stored),
    'removal',
    'clearing the itinerary is a removal',
  )
  assert.equal(
    classifyItineraryWrite(
      { items: [{ id: 'ev2', order: 0, note: 'meet here' }, { id: 'ev1', order: 1 }], label: 'Friday' },
      stored,
    ),
    'removal',
    'reorder + note + rename of stored stops is ungated',
  )
})

test('write classification: new stops are additions, fail-closed', () => {
  const stored = new Set(['ev1'])
  assert.equal(
    classifyItineraryWrite({ items: [{ id: 'ev1' }, { id: 'ev2' }] }, stored),
    'addition',
  )
  assert.equal(
    classifyItineraryWrite({ items: [{ id: 'custom-new' }] }, stored),
    'addition',
    'a new custom stop is an addition',
  )
  assert.equal(
    classifyItineraryWrite({ items: [{ id: 'ev1' }, 'junk'] }, stored),
    'addition',
    'a malformed stop entry never reads as a removal',
  )
  assert.equal(
    classifyItineraryWrite({ items: [{ title: 'no id' }] }, stored),
    'addition',
  )
  assert.equal(
    classifyItineraryWrite({ items: [{ id: 'ev1' }] }, null),
    'addition',
    'shape-only classification asks for the stored read',
  )
  assert.equal(
    classifyItineraryWrite({ items: [{ id: 'ev1' }] }, new Set()),
    'addition',
    'first stop on an empty account is gated',
  )
})

test('write classification: unrecognisable bodies delegate to the web handler', () => {
  for (const bad of [
    null, undefined, 'x', 1, [], {},
    { items: 'nope' },
    { items: Array.from({ length: 201 }, (_, i) => ({ id: `ev${i}` })) },
  ]) {
    assert.equal(classifyItineraryWrite(bad, null), 'invalid', JSON.stringify(bad)?.slice(0, 60))
  }
})

test('visible stored ids exclude tombstoned stops', () => {
  const items = [
    { id: 'ev1', kind: 'event', title: 'Gig', date: '2027-02-01', addedAt: 100 },
    { id: 'ev2', kind: 'event', title: 'Gone', date: '2027-02-01', addedAt: 100 },
    { id: 'ev3', kind: 'event', title: 'Back again', date: '2027-02-01', addedAt: 300 },
    'junk',
  ]
  const ids = visibleStoredItineraryIds(items, { ev2: 200, ev3: 200 })
  assert.deepEqual([...ids].sort(), ['ev1', 'ev3'], 're-added after removal is visible')
  assert.equal(visibleStoredItineraryIds('nope', null).size, 0)
})

const stop = (extra: Partial<ItineraryItemLike> = {}): ItineraryItemLike => ({
  id: 'ev1',
  kind: 'event',
  title: 'Snapshot Title',
  date: '2027-02-01',
  endDate: null,
  time: '20:00',
  endTime: '22:00',
  venueName: 'Snapshot Hall',
  suburb: 'Fitzroy',
  note: 'meet at the door',
  addedAt: 100,
  href: '/events/gig-ev1',
  place: 'Snapshot Hall, 1 Snapshot St, Fitzroy',
  city: 'Melbourne',
  lat: -37.8,
  lng: 144.97,
  imageUrl: 'https://images.example.com/snapshot.jpg',
  order: 0,
  ...extra,
})

const live = (extra: Partial<ItineraryLiveEvent> = {}): ItineraryLiveEvent => ({
  id: 'ev1',
  title: 'Live Title',
  venueName: 'Live Hall',
  venueAddress: '2 Live St',
  suburb: 'Fitzroy',
  city: 'Melbourne',
  imageUrl: 'https://images.example.com/live.jpg',
  description: null,
  organiserName: null,
  latitude: -37.81,
  longitude: 144.98,
  deletedAt: null,
  approvalState: 'APPROVED',
  hidden: false,
  moderationStatus: null,
  status: null,
  duplicateOfId: null,
  communityKey: null,
  locationVisibility: null,
  childrenInImage: false,
  imageKidSafe: false,
  communityFlags: [],
  ...extra,
})

test('read judgement: a live public stop rebuilds identity, keeps plan fields', () => {
  const [judged] = judgeItineraryItems([stop()], [live()], [], NOW)
  assert.equal(judged.title, 'Live Title')
  assert.equal(judged.venueName, 'Live Hall')
  assert.equal(judged.date, '2027-02-01', 'snapshot date/time ride (the plan)')
  assert.equal(judged.time, '20:00')
  assert.equal(judged.note, 'meet at the door', 'the person’s note rides')
  assert.equal(judged.order, 0)
  assert.equal(judged.place, 'Snapshot Hall, 1 Snapshot St, Fitzroy', 'public place retained (declared)')
  assert.equal(judged.lat, -37.81, 'live pin wins')
  assert.equal(judged.imageUrl, 'https://images.example.com/live.jpg')
  assert.equal(judged.unavailable, undefined)
  for (const gate of ['approvalState', 'moderationStatus', 'communityKey', 'duplicateOfId', 'hidden', 'status']) {
    assert.equal(gate in judged, false, `no gate field ${gate} leaks`)
  }
})

test('read judgement: held-back/cancelled/hidden/unknown stops tombstone whole', () => {
  const cases: Array<[string, ItineraryLiveEvent[]]> = [
    ['unknown', []],
    ['cancelled', [live({ status: 'CANCELLED' })]],
    ['hidden', [live({ hidden: true })]],
    ['moderation hidden', [live({ moderationStatus: 'hidden' })]],
    ['duplicate', [live({ duplicateOfId: 'ev-other' })]],
    ['deleted', [live({ deletedAt: NOW })]],
    ['unapproved', [live({ approvalState: 'PENDING' })]],
    ['held-back title', [live({ title: 'School Formal' })]],
  ]
  for (const [name, rows] of cases) {
    const [judged] = judgeItineraryItems([stop()], rows, [], NOW)
    assert.equal(judged.title, 'Listing no longer available', name)
    assert.equal(judged.unavailable, true, name)
    assert.equal(judged.place, null, `${name}: snapshot place stripped`)
    assert.equal(judged.lat, null, `${name}: snapshot pin stripped`)
    assert.equal(judged.imageUrl, null, `${name}: snapshot image stripped`)
    assert.equal(judged.href, null, name)
    assert.equal(judged.note, null, name)
    assert.equal(judged.date, '2027-02-01', `${name}: place in the plan kept for removal`)
    assert.equal(judged.id, 'ev1', name)
  }
})

test('read judgement: a school row never leaks gated place/pin/image via snapshot', () => {
  const [judged] = judgeItineraryItems(
    [stop()],
    [live({
      title: 'Fete at Example Primary School',
      venueName: 'Example Primary School',
      venueAddress: '9 Secret St',
      communityKey: 'schools',
      communityFlags: ['SCHOOL'],
      latitude: -37.9,
      longitude: 145.0,
    })],
    [],
    NOW,
  )
  assert.notEqual(judged.title, 'Listing no longer available', 'public school listing still paints, redacted')
  assert.equal(judged.place?.includes('Secret'), false)
  assert.equal(judged.place?.includes('Snapshot'), false, 'snapshot place does not ride a gated row')
  assert.equal(judged.lat, null, 'snapshot/live pin withheld')
  assert.equal(judged.venueName, 'Fitzroy', 'venue generalises to suburb')
})

test('read judgement: custom stops ride as the person’s own, sanitised', () => {
  const [judged] = judgeItineraryItems(
    [stop({
      id: 'custom-1', kind: 'custom', title: 'Dinner with Sam',
      href: 'https://evil.example/phish', imageUrl: 'javascript:alert(1)',
      lat: 999, lng: 0,
    })],
    [],
    [],
    NOW,
  )
  assert.equal(judged.title, 'Dinner with Sam')
  assert.equal(judged.href, null, 'off-site href stripped')
  assert.equal(judged.imageUrl, null, 'non-http image stripped')
  assert.equal(judged.lat, null, 'out-of-range pin stripped')
})

test('the app door delegates to the web handlers and keeps its posture', () => {
  const route = read('../app/api/app/v1/me/itinerary/route.ts')
  assert.match(route, /authenticateAppRequest\(req\)/)
  assert.match(route, /handleItineraryGet\(req, depsFor\(me\)\)/)
  assert.match(route, /handleItineraryPut\(req, depsFor\(me\)\)/)
  assert.match(route, /judgeItineraryItems\(items, rows as never, locals as never\)/)
  assert.match(route, /code: 'unauthorized'/)
  assert.match(route, /code: 'itinerary_rate_limited'/)
  assert.match(route, /'cache-control': 'no-store'/)
  assert.match(route, /Allow: 'GET, HEAD, PUT'/)
  // The gate is consulted only on the addition path.
  assert.match(route, /judged === 'addition'/)
  const web = read('../app/api/me/itinerary/route.ts')
  assert.match(web, /export async function handleItineraryGet/)
  assert.match(web, /export async function handleItineraryPut/)
  assert.match(web, /readJsonBodyCharCapped\(req, MAX_BODY_CHARS\)/)
})
