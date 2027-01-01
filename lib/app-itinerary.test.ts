import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  classifyItineraryWrite,
  itineraryAgeGate,
  judgeItineraryItems,
  mergeJudgedItineraryWrite,
  visibleStoredItineraryIds,
  type ItineraryLiveEvent,
  type ItineraryLiveLocal,
  type StoredItineraryForWrite,
} from './app-itinerary'
import type { ItineraryItemLike } from './itinerary-sync'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// A fixed "now" so conservative ages are exact: on 2026-06-15 the
// youngest age for a birth year is 2026 - year - 1.
const NOW = new Date('2026-06-15T00:00:00Z')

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

const storedOf = (
  items: ItineraryItemLike[],
  judged: StoredItineraryForWrite['judged'] = items,
  tombstones: Record<string, number> = {},
): StoredItineraryForWrite => ({ items, judged, tombstones })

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

test('write classification: removal/clear/rename/reorder/note subsets are never additions', () => {
  const ev1 = stop()
  const ev2 = stop({ id: 'ev2', title: 'Second', order: 1 })
  const custom = stop({ id: 'custom-1', kind: 'custom', title: 'Dinner', order: 2 })
  const stored = storedOf([ev1, ev2, custom])
  assert.equal(classifyItineraryWrite({ items: [ev1] }, stored), 'removal', 'subset PUT (removal) is ungated')
  assert.equal(classifyItineraryWrite({ items: [] }, stored), 'removal', 'clearing the itinerary is a removal')
  assert.equal(
    classifyItineraryWrite(
      { items: [{ ...ev2, order: 0, note: 'meet here' }, { ...ev1, order: 1 }], label: 'Friday' },
      stored,
    ),
    'removal',
    'reorder + note + rename of stored stops is ungated',
  )
  assert.equal(
    classifyItineraryWrite({ items: [{ ...ev1, note: null }] }, stored),
    'removal',
    'clearing a visible note is a note edit, not an addition',
  )
})

test('write classification: the judged projection is not a mutation', () => {
  const ev1 = stop({ adId: 'ad-1', stopCategory: 'sponsored' })
  const [tombstone] = judgeItineraryItems([ev1], [live({ status: 'CANCELLED' })], [], NOW)
  const stored = storedOf([ev1], [tombstone])
  assert.equal(
    classifyItineraryWrite({ items: [{ ...tombstone, order: 3 }], label: 'Renamed' }, stored),
    'removal',
    'rename/reorder while a stop is cancelled stays ungated',
  )
  assert.equal(
    classifyItineraryWrite({ items: [{ ...tombstone, note: 'still going?' }] }, stored),
    'removal',
    'a note edit on a tombstone stop is still just a note edit',
  )
  const [judgedLive] = judgeItineraryItems([ev1], [live()], [], NOW)
  assert.equal(
    classifyItineraryWrite({ items: [judgedLive] }, storedOf([ev1], [judgedLive])),
    'removal',
    'writing back the live-rebuilt form is not repurposing',
  )
})

test('write classification: new stops are additions, fail-closed', () => {
  const ev1 = stop()
  const stored = storedOf([ev1])
  assert.equal(classifyItineraryWrite({ items: [ev1, stop({ id: 'ev2' })] }, stored), 'addition')
  assert.equal(
    classifyItineraryWrite({ items: [stop({ id: 'custom-new', kind: 'custom' })] }, stored),
    'addition',
    'a new custom stop is an addition',
  )
  assert.equal(
    classifyItineraryWrite({ items: [ev1, 'junk'] }, stored),
    'addition',
    'a malformed stop entry never reads as a removal',
  )
  assert.equal(classifyItineraryWrite({ items: [{ title: 'no id' }] }, stored), 'addition')
  assert.equal(
    classifyItineraryWrite({ items: [ev1, ev1] }, stored),
    'addition',
    'duplicate ids fail closed',
  )
  assert.equal(
    classifyItineraryWrite({ items: [ev1] }, null),
    'addition',
    'shape-only classification asks for the stored read',
  )
  assert.equal(
    classifyItineraryWrite({ items: [ev1] }, storedOf([])),
    'addition',
    'first stop on an empty account is gated',
  )
  assert.equal(
    classifyItineraryWrite({ items: [ev1] }, storedOf([ev1], [ev1], { ev1: 200 })),
    'addition',
    're-adding a tombstoned stop is an addition',
  )
})

test('write classification: repurposing an existing id by content is an addition (M3)', () => {
  const ev1 = stop()
  const stored = storedOf([ev1])
  const mutations: Array<[string, Partial<ItineraryItemLike>]> = [
    ['kind', { kind: 'custom' }],
    ['title', { title: 'A different event entirely' }],
    ['date', { date: '2027-03-01' }],
    ['endDate', { endDate: '2027-02-02' }],
    ['time', { time: '09:00' }],
    ['venueName', { venueName: 'Elsewhere' }],
    ['place', { place: '99 Other St' }],
    ['pin lat', { lat: -33.86 }],
    ['pin lng', { lng: 151.21 }],
    ['image', { imageUrl: 'https://images.example.com/other.jpg' }],
    ['href', { href: '/events/other-ev9' }],
    ['addedAt past rewrite', { addedAt: 50 }],
    ['addedAt future rewrite', { addedAt: NOW.getTime() + 86_400_000 }],
    ['adId', { adId: 'ad-9' }],
    ['stopCategory', { stopCategory: 'sponsored' }],
  ]
  for (const [name, extra] of mutations) {
    assert.equal(
      classifyItineraryWrite({ items: [{ ...ev1, ...extra }] }, stored),
      'addition',
      `${name} mutation on an existing id is gated`,
    )
  }
  assert.equal(
    classifyItineraryWrite({ items: [{ ...ev1, note: 'new note', order: 9 }] }, stored),
    'removal',
    'only note/order may differ ungated',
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

test('write-back preservation: cancel, rename in the app, restore (M1)', () => {
  const stored = stop({ adId: 'ad-1', stopCategory: 'sponsored' })
  const [tombstone] = judgeItineraryItems([stored], [live({ status: 'CANCELLED' })], [], NOW)
  assert.equal(tombstone.title, 'Listing no longer available')
  assert.equal(tombstone.note, null, 'judged form strips the note')

  // The app renames the plan and reorders, PUTting the judged
  // projection it was shown. The stored snapshot must survive.
  const [merged] = mergeJudgedItineraryWrite(
    [{ ...tombstone, order: 5 }],
    storedOf([stored], [tombstone]),
    NOW.getTime(),
  )
  assert.equal(merged.order, 5, 'the genuine reorder applies')
  assert.equal(merged.title, 'Snapshot Title', 'tombstone title does not overwrite the snapshot')
  assert.equal(merged.note, 'meet at the door', 'stripped note is preserved')
  assert.equal(merged.place, 'Snapshot Hall, 1 Snapshot St, Fitzroy')
  assert.equal(merged.lat, -37.8)
  assert.equal(merged.lng, 144.97)
  assert.equal(merged.imageUrl, 'https://images.example.com/snapshot.jpg')
  assert.equal(merged.href, '/events/gig-ev1')
  assert.equal(merged.adId, 'ad-1')
  assert.equal(merged.stopCategory, 'sponsored')
  assert.equal(merged.venueName, 'Snapshot Hall')

  // The listing is restored: judgement paints the original
  // stop again, note and snapshot place included.
  const [restored] = judgeItineraryItems([merged], [live()], [], NOW)
  assert.equal(restored.title, 'Live Title')
  assert.equal(restored.note, 'meet at the door')
  assert.equal(restored.place, 'Snapshot Hall, 1 Snapshot St, Fitzroy')
  assert.equal(restored.href, '/events/gig-ev1')
  assert.equal(restored.unavailable, undefined)
})

test('write-back preservation: genuine edits apply, judged fields restore', () => {
  const stored = stop()
  const [judgedLive] = judgeItineraryItems([stored], [live()], [], NOW)
  const [edited] = mergeJudgedItineraryWrite(
    [{ ...judgedLive, note: 'meet inside instead' }],
    storedOf([stored], [judgedLive]),
    NOW.getTime(),
  )
  assert.equal(edited.note, 'meet inside instead', 'a genuine note edit applies')
  assert.equal(edited.title, 'Snapshot Title', 'live-rebuilt title does not overwrite the snapshot')
  assert.equal(edited.imageUrl, 'https://images.example.com/snapshot.jpg')

  const [cleared] = mergeJudgedItineraryWrite(
    [{ ...judgedLive, note: null }],
    storedOf([stored], [judgedLive]),
    NOW.getTime(),
  )
  assert.equal(cleared.note, null, 'clearing a visible note applies')

  const [tombstone] = judgeItineraryItems([stored], [], [], NOW)
  const [noted] = mergeJudgedItineraryWrite(
    [{ ...tombstone, note: 'check if it is back' }],
    storedOf([stored], [tombstone]),
    NOW.getTime(),
  )
  assert.equal(noted.note, 'check if it is back', 'a new note on a tombstone applies')
  assert.equal(noted.title, 'Snapshot Title', 'the rest of the snapshot still survives')
})

test('write-back preservation: custom sanitisation is not resurrected', () => {
  const stored = stop({
    id: 'custom-1', kind: 'custom', title: 'Dinner with Sam',
    href: 'https://evil.example/phish', imageUrl: 'javascript:alert(1)',
    lat: 999, lng: 0,
  })
  const [judged] = judgeItineraryItems([stored], [], [], NOW)
  const [merged] = mergeJudgedItineraryWrite([judged], storedOf([stored], [judged]), NOW.getTime())
  assert.equal(merged.href, null, 'sanitised href stays sanitised after write-back')
  assert.equal(merged.imageUrl, null)
  assert.equal(merged.lat, null)
  assert.equal(merged.title, 'Dinner with Sam')
  assert.equal(merged.note, 'meet at the door')
})

test('addedAt future rewrites are clamped on every write (M3)', () => {
  const future = NOW.getTime() + 30 * 86_400_000
  const [fresh] = mergeJudgedItineraryWrite(
    [stop({ id: 'ev-new', addedAt: future })],
    storedOf([]),
    NOW.getTime(),
  )
  assert.equal(fresh.addedAt, NOW.getTime(), 'a new stop cannot be stamped in the future')
  const stored = stop({ addedAt: future })
  const [kept] = mergeJudgedItineraryWrite([stored], storedOf([stored]), NOW.getTime())
  assert.equal(kept.addedAt, NOW.getTime(), 'a stored future stamp is clamped on write-back')
  const [past] = mergeJudgedItineraryWrite([stop({ addedAt: 100 })], storedOf([]), NOW.getTime())
  assert.equal(past.addedAt, 100, 'honest past stamps ride unchanged')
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

const localStop = (extra: Partial<ItineraryItemLike> = {}): ItineraryItemLike => stop({
  id: 'local1',
  title: 'Snapshot Local Title',
  href: '/local/snapshot-slug-local1?date=2027-02-01',
  place: 'Snapshot Hall, 1 Snapshot St, Fitzroy',
  ...extra,
})

const liveLocal = (extra: Partial<ItineraryLiveLocal> = {}): ItineraryLiveLocal => ({
  id: 'local1',
  title: 'Community Market',
  description: 'Stalls and coffee',
  category: 'MARKET',
  address: '2 Live St, Fitzroy',
  suburb: 'Fitzroy',
  city: 'Melbourne',
  startDate: '2027-02-01',
  endDate: null,
  startTime: '09:00',
  recurrence: 'NONE',
  recurUntil: null,
  organiserName: 'Fitzroy Market Co',
  imagePath: null,
  sourceImageUrl: 'https://images.example.com/local-live.jpg',
  imageLocked: false,
  lat: -37.81,
  lng: 144.98,
  status: 'APPROVED',
  duplicateOfId: null,
  expiresAt: new Date('2027-12-31T00:00:00Z'),
  ...extra,
})

test('read judgement: a Local stop rebuilds under the feed rule, live fields win (M2)', () => {
  const [judged] = judgeItineraryItems([localStop()], [], [liveLocal()], NOW)
  assert.equal(judged.title, 'Community Market')
  assert.equal(judged.venueName, 'Fitzroy Market Co')
  assert.equal(judged.href, '/local/community-market-local1?date=2027-02-01', 'live localPath beats the snapshot href')
  assert.equal(judged.imageUrl, 'https://images.example.com/local-live.jpg', 'live picture, not the snapshot')
  assert.equal(judged.lat, -37.81, 'live pin under the feed rule')
  assert.equal(judged.lng, 144.98)
  assert.equal(judged.place, 'Snapshot Hall, 1 Snapshot St, Fitzroy', 'snapshot place rides only where a precise pin may')
  assert.equal(judged.note, 'meet at the door')
})

test('read judgement: a locked Local picture never falls back to the snapshot (M2)', () => {
  const [judged] = judgeItineraryItems(
    [localStop()],
    [],
    [liveLocal({ imageLocked: true })],
    NOW,
  )
  assert.equal(judged.imageUrl, null, 'locked source picture stays withheld')
  const [absent] = judgeItineraryItems(
    [localStop()],
    [],
    [liveLocal({ sourceImageUrl: null })],
    NOW,
  )
  assert.equal(absent.imageUrl, null, 'no live picture means no snapshot resurrection')
})

test('read judgement: a school Local stop redacts title/place/pin/image/href (M2)', () => {
  const snapshot = localStop({
    title: 'Fete at Example Primary School',
    href: '/local/fete-at-example-primary-school-local1?date=2027-02-01',
    place: 'Example Primary School, 9 Secret St, Fitzroy',
    venueName: 'Example Primary School',
  })
  const [judged] = judgeItineraryItems(
    [snapshot],
    [],
    [liveLocal({
      title: 'Fete at Example Primary School',
      description: 'School fete stalls',
      category: 'COMMUNITY',
      address: '9 Secret St, Fitzroy',
      organiserName: 'Example Primary School',
      lat: -37.9,
      lng: 145.0,
    })],
    NOW,
  )
  assert.equal(judged.title.includes('Example'), false, 'school name redacted from title')
  assert.equal(judged.href?.includes('example'), false, 'redacted slug, never the snapshot href')
  assert.equal(judged.venueName, 'Fitzroy', 'venue generalises to suburb')
  assert.equal(judged.place, 'Fitzroy', 'snapshot street place does not ride')
  assert.notEqual(judged.lat, -37.9, 'precise school pin withheld for the centroid')
  assert.notEqual(judged.lat, -37.8, 'snapshot pin withheld too')
  assert.equal(judged.imageUrl, null, 'school picture withheld, snapshot included')
})

test('read judgement: kids at a named school keeps the centroid, not the snapshot pin (M2)', () => {
  const [judged] = judgeItineraryItems(
    [localStop()],
    [],
    [liveLocal({
      title: 'Kids school holiday club',
      description: 'Holiday fun and games',
      category: 'COMMUNITY',
      organiserName: 'Community Centre',
      address: '1 Main St, Fitzroy',
      lat: -37.9,
      lng: 145.0,
    })],
    NOW,
  )
  assert.notEqual(judged.lat, -37.9, 'feed pin rule: centroid for kids naming a school')
  assert.notEqual(judged.lat, -37.8, 'snapshot pin does not ride either')
  assert.equal(judged.place, 'Fitzroy', 'snapshot place generalises with the centroid')
})

test('read judgement: a Local date must be a live occurrence (M2)', () => {
  const weekly = liveLocal({ recurrence: 'WEEKLY', recurUntil: '2027-03-01' })
  const [kept] = judgeItineraryItems([localStop({ date: '2027-02-08' })], [], [weekly], NOW)
  assert.equal(kept.date, '2027-02-08', 'a real weekly occurrence rides')
  assert.equal(kept.href, '/local/community-market-local1?date=2027-02-08')
  const [fallen] = judgeItineraryItems([localStop({ date: '2027-02-03' })], [], [weekly], NOW)
  assert.equal(fallen.date, '2027-02-01', 'a non-occurring snapshot date falls back to the live start')
  const [oneOff] = judgeItineraryItems([localStop({ date: '2027-06-01' })], [], [liveLocal()], NOW)
  assert.equal(oneOff.date, '2027-02-01', 'a one-off listing only occurs on its start date')
})

test('the app door delegates to the web handlers and keeps its posture', () => {
  const route = read('../app/api/app/v1/me/itinerary/route.ts')
  assert.match(route, /authenticateAppRequest\(req\)/)
  assert.match(route, /handleItineraryGet\(req, depsFor\(me\)\)/)
  assert.match(route, /handleItineraryPut\(mergedReq, depsFor\(me\)\)/)
  assert.match(route, /mergeJudgedItineraryWrite\(body\.items as unknown\[\], stored\)/)
  assert.match(route, /classifyItineraryWrite\(body, stored\) === 'addition'/)
  assert.match(route, /judgeItineraryItems\(items, rows as never, locals as never\)/)
  assert.match(route, /code: 'unauthorized'/)
  assert.match(route, /code: 'itinerary_rate_limited'/)
  assert.match(route, /'cache-control': 'no-store'/)
  assert.match(route, /Allow: 'GET, HEAD, PUT'/)
  // The write cap is taken before the body is even peeked, so
  // invalid/stale-owner attempts count (L1); GET declares its
  // no-read-cap posture in the header.
  const put = route.slice(route.indexOf('export async function PUT'))
  assert.ok(
    put.indexOf('takeRateLimit(') < put.indexOf('readJsonBodyCharCapped('),
    'every authenticated PUT attempt counts before any shape verdict',
  )
  assert.match(route, /GET\n \* carries no read cap/)
  const web = read('../app/api/me/itinerary/route.ts')
  assert.match(web, /export async function handleItineraryGet/)
  assert.match(web, /export async function handleItineraryPut/)
  assert.match(web, /readJsonBodyCharCapped\(req, MAX_BODY_CHARS\)/)
})
