import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  classifyItineraryWrite,
  itineraryAgeGate,
  judgeItineraryItems,
  mergeJudgedItineraryWrite,
  minimalItineraryStopId,
  rehydrateMinimalItineraryStop,
  visibleStoredItineraryIds,
  type ItineraryLiveEvent,
  type ItineraryLiveLocal,
  type StoredItineraryForWrite,
} from './app-itinerary'
import { cleanItineraryItem, cleanItineraryItems, type ItineraryItemLike } from './itinerary-sync'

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
  assert.equal(tombstone.note, 'meet at the door',
    'judged tombstone carries the person’s own note (their data, not snapshot leak)')
  assert.equal(tombstone.place, null, 'snapshot place still stripped')
  assert.equal(tombstone.href, null, 'snapshot href still stripped')

  // The app renames the plan and reorders, PUTting the judged
  // projection it was shown. The stored snapshot must survive.
  const [merged] = mergeJudgedItineraryWrite(
    [{ ...tombstone, order: 5 }],
    storedOf([stored], [tombstone]),
    NOW.getTime(),
  )
  assert.equal(merged.order, 5, 'the genuine reorder applies')
  assert.equal(merged.title, 'Snapshot Title', 'tombstone title does not overwrite the snapshot')
  assert.equal(merged.note, 'meet at the door', 'carried own note survives the write-back')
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
  assert.equal(tombstone.note, 'meet at the door', 'tombstone shows the person their note')
  const [noted] = mergeJudgedItineraryWrite(
    [{ ...tombstone, note: 'check if it is back' }],
    storedOf([stored], [tombstone]),
    NOW.getTime(),
  )
  assert.equal(noted.note, 'check if it is back', 'a new note on a tombstone applies')
  assert.equal(noted.title, 'Snapshot Title', 'the rest of the snapshot still survives')
  const [tombCleared] = mergeJudgedItineraryWrite(
    [{ ...tombstone, note: null }],
    storedOf([stored], [tombstone]),
    NOW.getTime(),
  )
  assert.equal(tombCleared.note, null,
    'clearing after seeing the tombstone note applies — null is a genuine clear, not stripped')
})

test('write-back preservation: custom sanitisation is not resurrected', () => {
  const stored = stop({
    id: 'custom-1', kind: 'custom', title: 'Dinner with Sam',
    href: 'javascript:alert(1)', imageUrl: 'javascript:alert(1)',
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
    assert.equal(judged.note, 'meet at the door',
      `${name}: the person’s own note rides the tombstone, snapshot fields do not`)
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
      href: 'javascript:alert(1)', imageUrl: 'javascript:alert(1)',
      lat: 999, lng: 0,
    })],
    [],
    [],
    NOW,
  )
  assert.equal(judged.title, 'Dinner with Sam')
  assert.equal(judged.href, null, 'dangerous-scheme href stripped')
  assert.equal(judged.imageUrl, null, 'non-http image stripped')
  assert.equal(judged.lat, null, 'out-of-range pin stripped')
  assert.equal(judged.lng, null, 'pin stripped as a pair, never half')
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

/* ------------------------------------------------------------------ */
/* RED final C1 + joint High1/Medium1/Low1 specimens: the app's exact  */
/* stopWire shapes (copied from app scripts/itinerary-check.mjs        */
/* fixtures) driven through judge + classify + merge + clean together. */
/* ------------------------------------------------------------------ */


// Exact stopWire output for a judged live stop (itinerary-check:
// stopWire(judged) deep-equals this — no title/venue/place/pin/image).
const judgedLiveWire = {
  id: 'ev-judged', kind: 'event', date: '2027-02-01', addedAt: 100, order: null, note: 'meet at 7',
}
// Exact stopWire output for a tombstone (real app wire): the
// note key is ALWAYS present — the person's own note the
// judged tombstone carried ('secret note'), null only when
// genuinely cleared. No title key, ever.
const judgedTombWire = {
  id: 'ev-gone', kind: 'event', date: '2027-02-01', addedAt: 100, order: null, note: 'secret note',
}

test('C1 joint specimen: judged live minimal stop survives classify + merge + clean', () => {
  const storedStop = stop({
    id: 'ev-judged', title: 'Snapshot Gig', note: 'meet at 7', order: null,
    href: '/events/snapshot-gig-ev-judged', adId: 'ad-1', stopCategory: 'sponsored',
  })
  const [judged] = judgeItineraryItems([storedStop], [live({ id: 'ev-judged' })], [], NOW)
  const stored = storedOf([storedStop], [judged])

  // The minimal wire alone is not a clean stop — that was C1:
  // clean dropped it and the whole-list PUT deleted it.
  assert.equal(cleanItineraryItem(judgedLiveWire), null, 'minimal wire has no title for clean')
  assert.equal(minimalItineraryStopId(judgedLiveWire), 'ev-judged')
  assert.equal(
    rehydrateMinimalItineraryStop(judgedLiveWire, new Map([[storedStop.id, storedStop]]))?.title,
    'Snapshot Gig',
    'rehydrated from the stored row by id before clean',
  )

  assert.equal(
    classifyItineraryWrite({ items: [judgedLiveWire], label: 'Friday' }, stored),
    'removal',
    'carrying a judged live stop minimally is ungated, never a false addition',
  )
  const [merged] = mergeJudgedItineraryWrite([judgedLiveWire], stored, NOW.getTime())
  assert.equal(merged.title, 'Snapshot Gig', 'stored snapshot title preserved, not deleted')
  assert.equal(merged.note, 'meet at 7')
  assert.equal(merged.place, 'Snapshot Hall, 1 Snapshot St, Fitzroy')
  assert.equal(merged.lat, -37.8)
  assert.equal(merged.imageUrl, 'https://images.example.com/snapshot.jpg')
  assert.equal(merged.href, '/events/snapshot-gig-ev-judged')
  assert.equal(merged.adId, 'ad-1')
  assert.equal(cleanItineraryItems([merged]).length, 1, 'merged stop cleans whole for the web handler')

  // Note/order on the minimal wire are genuine edits; every
  // other wire field is ignored in favour of the stored stop.
  const [edited] = mergeJudgedItineraryWrite(
    [{ ...judgedLiveWire, note: 'meet at 8', order: 4, date: '2027-03-01', kind: 'custom', addedAt: 999 }],
    stored,
    NOW.getTime(),
  )
  assert.equal(edited.note, 'meet at 8', 'minimal note edit applies')
  assert.equal(edited.order, 4, 'minimal reorder applies')
  assert.equal(edited.date, '2027-02-01', 'wire date cannot repurpose a minimal stop')
  assert.equal(edited.kind, 'event')
  assert.equal(edited.addedAt, 100, 'stored addedAt wins over the wire')
  assert.equal(
    classifyItineraryWrite({ items: [{ ...judgedLiveWire, note: null, order: 2 }] }, stored),
    'removal',
    'note clear + reorder on a minimal stop stays ungated',
  )
  const [cleared] = mergeJudgedItineraryWrite([{ ...judgedLiveWire, note: null }], stored, NOW.getTime())
  assert.equal(cleared.note, null, 'note present as null clears (Low2 definition)')
})

test('C1 joint specimen: tombstone minimal stop, removal, rename, undeclared removal', () => {
  const gone = stop({ id: 'ev-gone', title: 'Gone Gig', note: 'secret note', order: null })
  const kept = stop({ id: 'ev-judged', title: 'Kept Gig', note: 'meet at 7', order: null })
  const judged = judgeItineraryItems(
    [gone, kept],
    [live({ id: 'ev-gone', status: 'CANCELLED' }), live({ id: 'ev-judged' })],
    [],
    NOW,
  )
  assert.equal(judged[0].unavailable, true)
  assert.equal(judged[0].note, 'secret note',
    'judge -> shape: tombstone carries the person’s own note, so the app wire presents it')
  assert.equal(judged[0].place, null, 'snapshot place does not ride the tombstone')
  const stored = storedOf([gone, kept], judged)

  // Tombstone minimal, real app wire (note key present with
  // the carried note): ungated, stored note and snapshot
  // survive the whole-list PUT.
  assert.deepEqual(Object.keys(judgedTombWire).sort(),
    ['addedAt', 'date', 'id', 'kind', 'note', 'order'],
    'real app wire is exactly {id,kind,date,addedAt,order,note}')
  assert.equal(classifyItineraryWrite({ items: [judgedTombWire, judgedLiveWire] }, stored), 'removal')
  const mergedBoth = mergeJudgedItineraryWrite([judgedTombWire, judgedLiveWire], stored, NOW.getTime())
  assert.deepEqual(mergedBoth.map((item) => item.id), ['ev-gone', 'ev-judged'],
    'neither judged stop is deleted by its minimal wire')
  assert.equal(mergedBoth[0].title, 'Gone Gig', 'tombstone snapshot preserved for a restore')
  assert.equal(mergedBoth[0].note, 'secret note', 'carried note survives the whole-list PUT')
  assert.equal(mergedBoth[0].place, 'Snapshot Hall, 1 Snapshot St, Fitzroy')
  assert.equal(cleanItineraryItems(mergedBoth).length, 2)

  // An edited note on a tombstone minimal wire is a genuine
  // edit; note:null after seeing the carried note is a
  // genuine clear (the real app wire for a clear is exactly
  // {id,kind,date,addedAt,order,note:null}); absent (legacy
  // wire only) restores.
  const [noted] = mergeJudgedItineraryWrite(
    [{ ...judgedTombWire, note: 'check if it is back' }], stored, NOW.getTime(),
  )
  assert.equal(noted.note, 'check if it is back', 'explicit tombstone note edit applies')
  assert.equal(noted.title, 'Gone Gig')
  const clearWire = {
    id: 'ev-gone', kind: 'event', date: '2027-02-01', addedAt: 100, order: null, note: null,
  }
  assert.equal(classifyItineraryWrite({ items: [clearWire] }, stored), 'removal',
    'tombstone note clear is ungated')
  const [cleared] = mergeJudgedItineraryWrite([clearWire], stored, NOW.getTime())
  assert.equal(cleared.note, null, 'explicit clear after seeing the note applies')
  assert.equal(cleared.title, 'Gone Gig', 'clearing the note does not delete the snapshot')
  const { note: _absent, ...legacyWire } = judgedTombWire
  const [legacy] = mergeJudgedItineraryWrite([legacyWire], stored, NOW.getTime())
  assert.equal(legacy.note, 'secret note', 'absent note (legacy wire) restores the stored note')

  // Genuinely no note: judgement presents note:null, the app
  // wire presents note:null, and the carry stays null — the
  // one case wire note:null is not a clear of anything.
  const noNote = stop({ id: 'ev-gone', title: 'Gone Gig', note: null, order: null })
  const [judgedNoNote] = judgeItineraryItems([noNote], [], [], NOW)
  assert.equal(judgedNoNote.note, null)
  const [carriedNoNote] = mergeJudgedItineraryWrite(
    [clearWire], storedOf([noNote], [judgedNoNote]), NOW.getTime(),
  )
  assert.equal(carriedNoNote.note, null)
  assert.equal(carriedNoNote.title, 'Gone Gig')
  assert.equal(
    classifyItineraryWrite({ items: [{ ...judgedTombWire, note: 'x' }] }, stored),
    'removal',
    'tombstone note edit is ungated',
  )

  // Removal: omitting the tombstone while carrying the live
  // stop minimally — ungated even for an undeclared-age
  // account (the gate only refuses additions).
  const removalBody = { items: [judgedLiveWire], label: 'Renamed plan' }
  assert.equal(classifyItineraryWrite(removalBody, stored), 'removal', 'removal + rename ungated')
  assert.ok(itineraryAgeGate(null, NOW), 'undeclared account would be refused an addition')
  assert.equal(
    classifyItineraryWrite(removalBody, stored) === 'addition',
    false,
    'undeclared removal/rename never reaches the age gate',
  )
  assert.deepEqual(
    mergeJudgedItineraryWrite(removalBody.items, stored, NOW.getTime()).map((item) => item.id),
    ['ev-judged'],
    'the omitted stop is removed, the carried minimal stop is not',
  )
  assert.equal(classifyItineraryWrite({ items: [], label: null }, stored), 'removal', 'clear ungated')
})

test('C1: an unknown minimal id is malformed and fail-closed', () => {
  const stored = storedOf([stop({ id: 'ev-judged', note: 'meet at 7', order: null })])
  const unknown = { id: 'ev-unknown', kind: 'event', date: '2027-02-01', addedAt: 100, order: null, note: null }
  assert.equal(classifyItineraryWrite({ items: [unknown] }, stored), 'addition',
    'unknown minimal id gates as an addition, never reads as a removal')
  assert.deepEqual(mergeJudgedItineraryWrite([unknown], stored, NOW.getTime()), [],
    'unknown minimal id is dropped by the merge, never invented')
  assert.equal(
    classifyItineraryWrite({ items: [judgedLiveWire, judgedLiveWire] }, stored),
    'addition',
    'duplicate minimal ids fail closed',
  )
  assert.equal(
    classifyItineraryWrite({ items: [{ ...judgedLiveWire, note: 42 }] }, stored),
    'addition',
    'a minimal stop with a malformed note is malformed, not rehydrated',
  )
  assert.deepEqual(
    mergeJudgedItineraryWrite([{ ...judgedLiveWire, note: 42 }], stored, NOW.getTime()),
    [],
  )
  // A minimal stop for a removal-tombstoned stored stop is a
  // re-add: gated, and the stored addedAt rides so the web
  // handler's tombstone still kills it if it lands.
  const tombstoned = storedOf(
    [stop({ id: 'ev-judged', note: 'meet at 7', order: null })],
    undefined,
    { 'ev-judged': 200 },
  )
  assert.equal(classifyItineraryWrite({ items: [judgedLiveWire] }, tombstoned), 'addition',
    're-adding a tombstoned stop minimally is still an addition')
})

test('M-a: custom shaping canonicalisation is not a mutation and destroys nothing', () => {
  // A web-created custom stop in unshaped form; the app shapes
  // it before sending it whole (trim, 8:00pm -> 20:00, http
  // picture dropped by https-only shaping).
  const storedCustom = stop({
    id: 'custom-1', kind: 'custom', title: ' Dinner ', time: '8:00pm', endTime: '10:30pm',
    venueName: ' Bar ', suburb: ' Fitzroy ', note: ' meet here ', place: ' Bar, Fitzroy ',
    href: null, imageUrl: 'http://images.example.com/dinner.jpg', order: 0,
  })
  const [judged] = judgeItineraryItems([storedCustom], [], [], NOW)
  const shapedWire = {
    ...storedCustom, title: 'Dinner', time: '20:00', endTime: '22:30',
    venueName: 'Bar', suburb: 'Fitzroy', note: 'meet here', place: 'Bar, Fitzroy',
    imageUrl: null,
  }
  const stored = storedOf([storedCustom], [judged])
  assert.equal(classifyItineraryWrite({ items: [shapedWire], label: 'Friday' }, stored), 'removal',
    'shaped custom write-back (rename/reorder) is ungated, not a false addition')
  const [merged] = mergeJudgedItineraryWrite([{ ...shapedWire, order: 3 }], stored, NOW.getTime())
  assert.equal(merged.order, 3, 'the genuine reorder applies')
  assert.equal(merged.imageUrl, 'http://images.example.com/dinner.jpg',
    'stored http picture shaping nulled is preserved, not destroyed')
  assert.equal(merged.time, '8:00pm', 'stored time form preserved under canonical shaping')
  assert.equal(merged.title, ' Dinner ', 'stored title preserved under trim shaping')
  assert.equal(merged.note, ' meet here ')

  // A genuine content change still gates and applies.
  assert.equal(
    classifyItineraryWrite({ items: [{ ...shapedWire, time: '21:00' }] }, stored),
    'addition',
    'a real time change on a custom stop is still a gated mutation',
  )
  const [retimed] = mergeJudgedItineraryWrite([{ ...shapedWire, time: '21:00' }], stored, NOW.getTime())
  assert.equal(retimed.time, '21:00')
  assert.equal(retimed.imageUrl, 'http://images.example.com/dinner.jpg',
    'the http picture survives even a genuine edit elsewhere')
  const [renoted] = mergeJudgedItineraryWrite([{ ...shapedWire, note: 'meet inside' }], stored, NOW.getTime())
  assert.equal(renoted.note, 'meet inside', 'a genuine note edit applies')
  assert.equal(classifyItineraryWrite({ items: [{ ...shapedWire, note: null }] }, stored), 'removal')
})

test('M-b: a gated event stop rides an opaque listing href, never the snapshot slug', () => {
  const snapshot = stop({
    href: '/events/fete-at-example-primary-school-ev1',
    title: 'Fete at Example Primary School',
  })
  const [school] = judgeItineraryItems(
    [snapshot],
    [live({
      title: 'Fete at Example Primary School',
      venueName: 'Example Primary School',
      venueAddress: '9 Secret St',
      communityKey: 'schools',
      communityFlags: ['SCHOOL'],
    })],
    [],
    NOW,
  )
  assert.equal(school.href, '/events/listing-ev1', 'school row: listing-<id> href like the snapshot judge')
  assert.equal(school.href?.includes('example'), false, 'snapshot slug never leaks the school name')

  const [community] = judgeItineraryItems(
    [stop({ href: '/events/community-secret-slug-ev1' })],
    [live({ communityKey: 'community', locationVisibility: 'SUBURB' })],
    [],
    NOW,
  )
  assert.equal(community.href, '/events/listing-ev1', 'any gated row rides the opaque href')

  const [publicRow] = judgeItineraryItems([stop()], [live()], [], NOW)
  assert.equal(publicRow.href, '/events/gig-ev1', 'an ungated row keeps its snapshot href')
})

test('Low1: every 405 on the itinerary door carries Allow', () => {
  const route = read('../app/api/app/v1/me/itinerary/route.ts')
  const allows = route.match(/status: 405, headers: \{ Allow: 'GET, HEAD, PUT' \}/g) ?? []
  assert.equal(allows.length, 4, 'POST/PATCH/DELETE/OPTIONS 405s all carry Allow')
  assert.match(route, /incomingIds = new Set\(\s*\(body\.items as unknown\[\]\)\.flatMap/,
    'carried ids read from the raw wire so minimal stops are judged (C1)')
})

test('joint Medium1: a custom external https href survives judge, classify and merge', () => {
  // Web-created custom stop with the person's own external
  // link (web clean preserves it). The app shapes href to
  // null for display and rides the preserved original on the
  // wire (itinerary-check M-a fixture: https://example.com/place).
  const storedCustom = stop({
    id: 'cust-http', kind: 'custom', title: 'My stop', note: 'meet here',
    href: 'https://example.com/place', order: 0,
  })
  const [judged] = judgeItineraryItems([storedCustom], [], [], NOW)
  assert.equal(judged.href, 'https://example.com/place',
    'judgedCustom carries the own-custom https href whole')
  const stored = storedOf([storedCustom], [judged])

  // Real app wire: preserved original rides back verbatim.
  const wire = { ...storedCustom, href: 'https://example.com/place', note: 'meet inside' }
  assert.equal(classifyItineraryWrite({ items: [wire], label: 'Friday' }, stored), 'removal',
    'carrying the external link + note edit is ungated, not a false addition')
  const [merged] = mergeJudgedItineraryWrite([wire], stored, NOW.getTime())
  assert.equal(merged.href, 'https://example.com/place', 'https href preserved through merge')
  assert.equal(merged.note, 'meet inside', 'the genuine note edit still applies')

  // Shaped-null wire (display form, no preserved original):
  // still not a clear, still preserved.
  const shapedNull = { ...storedCustom, href: null }
  assert.equal(classifyItineraryWrite({ items: [shapedNull] }, stored), 'removal',
    'shaped-null href is shaping, not a gated mutation')
  const [mergedNull] = mergeJudgedItineraryWrite([shapedNull], stored, NOW.getTime())
  assert.equal(mergedNull.href, 'https://example.com/place',
    'shaped-null write-back does not destroy the stored link')

  // A genuine link change is content: gated for the age
  // gate, applied for an adult; a dangerous replacement is
  // sanitised to null, never stored, never the old link back.
  const relinked = { ...storedCustom, href: 'https://example.com/other' }
  assert.equal(classifyItineraryWrite({ items: [relinked] }, stored), 'addition',
    'changing the link is a gated content mutation')
  const [mergedRelink] = mergeJudgedItineraryWrite([relinked], stored, NOW.getTime())
  assert.equal(mergedRelink.href, 'https://example.com/other', 'genuine https relink applies')
  const poisoned = { ...storedCustom, href: 'javascript:alert(1)' }
  assert.equal(classifyItineraryWrite({ items: [poisoned] }, stored), 'addition')
  const [mergedPoison] = mergeJudgedItineraryWrite([poisoned], stored, NOW.getTime())
  assert.equal(mergedPoison.href, null, 'javascript: replacement sanitised, never stored')

  // A brand-new custom stop's https link rides; a dangerous
  // one is sanitised at the door, not stored.
  const [fresh] = mergeJudgedItineraryWrite(
    [stop({ id: 'cust-new', kind: 'custom', href: 'https://example.com/new' })],
    storedOf([]), NOW.getTime(),
  )
  assert.equal(fresh.href, 'https://example.com/new')
  const [freshBad] = mergeJudgedItineraryWrite(
    [stop({ id: 'cust-bad', kind: 'custom', href: 'data:text/html;base64,PHNjcmlwdD4=' })],
    storedOf([]), NOW.getTime(),
  )
  assert.equal(freshBad.href, null, 'data: href never stored through the app door')
})

test('joint Medium1: dangerous and non-https custom hrefs judge null and never resurrect', () => {
  // Declared decision: https only. http is NOT preserved
  // (unlike the http picture), and neither are javascript:,
  // data:, bare-domain, protocol-relative, userinfo or
  // private-host hrefs — however public they look.
  const refused = [
    'http://example.com/place',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'example.com/place',
    '//example.com/place',
    'https://user:pass@example.com/place',
    'https://127.0.0.1/place',
    'https://192.168.1.10/place',
    'https://[::1]/place',
    'https://localhost/place',
    'https://example.com:8080/place',
    'https:\\\\example.com\\place',
  ]
  for (const href of refused) {
    const storedCustom = stop({ id: 'cust-x', kind: 'custom', title: 'My stop', href })
    const [judged] = judgeItineraryItems([storedCustom], [], [], NOW)
    assert.equal(judged.href, null, `${href} judges to null`)
    const [merged] = mergeJudgedItineraryWrite(
      [judged], storedOf([storedCustom], [judged]), NOW.getTime(),
    )
    assert.equal(merged.href, null, `${href} is not resurrected by write-back`)
  }
  // The safe-url family's one allowed alternate port rides.
  const [judgedPort] = judgeItineraryItems(
    [stop({ id: 'cust-p', kind: 'custom', href: 'https://example.com:8443/place' })],
    [], [], NOW,
  )
  assert.equal(judgedPort.href, 'https://example.com:8443/place', '8443 is the declared allowed port')
  // Site links still ride exactly as before.
  const [judgedSite] = judgeItineraryItems(
    [stop({ id: 'cust-s', kind: 'custom', href: '/events/gig-ev1' })], [], [], NOW,
  )
  assert.equal(judgedSite.href, '/events/gig-ev1')
})

test('joint Low1: a pin restores as a pair only, never half', () => {
  // Stored half pin (lat only): judged null/null, write-back
  // restores null/null — the one coordinate never resurrects.
  const halfStored = stop({ id: 'cust-half', kind: 'custom', title: 'Half', lat: -37.8, lng: null })
  const [judgedHalf] = judgeItineraryItems([halfStored], [], [], NOW)
  assert.equal(judgedHalf.lat, null)
  assert.equal(judgedHalf.lng, null)
  const [mergedHalf] = mergeJudgedItineraryWrite(
    [judgedHalf], storedOf([halfStored], [judgedHalf]), NOW.getTime(),
  )
  assert.equal(mergedHalf.lat, null, 'stored half pin does not restore its lat alone')
  assert.equal(mergedHalf.lng, null)

  const halfLng = stop({ id: 'cust-half2', kind: 'custom', title: 'Half', lat: null, lng: 144.97 })
  const [judgedHalfLng] = judgeItineraryItems([halfLng], [], [], NOW)
  const [mergedHalfLng] = mergeJudgedItineraryWrite(
    [judgedHalfLng], storedOf([halfLng], [judgedHalfLng]), NOW.getTime(),
  )
  assert.equal(mergedHalfLng.lat, null)
  assert.equal(mergedHalfLng.lng, null, 'stored half pin does not restore its lng alone')

  // Stored pair rides judgement whole (app shaping keeps a
  // valid pair), so a null/null wire against it is a genuine
  // pin removal: gated, and applies as null/null.
  const pairStored = stop({ id: 'cust-pair', kind: 'custom', title: 'Pair', lat: -37.8, lng: 144.97 })
  const [judgedPair] = judgeItineraryItems([pairStored], [], [], NOW)
  assert.equal(judgedPair.lat, -37.8)
  assert.equal(judgedPair.lng, 144.97)
  const nullPin = { ...pairStored, lat: null, lng: null }
  assert.equal(
    classifyItineraryWrite({ items: [nullPin] }, storedOf([pairStored], [judgedPair])),
    'addition', 'removing a visible pin is a content mutation',
  )
  const [mergedNullPin] = mergeJudgedItineraryWrite(
    [nullPin], storedOf([pairStored], [judgedPair]), NOW.getTime(),
  )
  assert.equal(mergedNullPin.lat, null)
  assert.equal(mergedNullPin.lng, null)

  // Half incoming pin against a stored pair: never a
  // Franken-pin (one restored, one carried) — null/null.
  const [mergedFranken] = mergeJudgedItineraryWrite(
    [{ ...pairStored, lat: -33.86, lng: null }],
    storedOf([pairStored], [judgedPair]), NOW.getTime(),
  )
  assert.equal(mergedFranken.lat, null, 'half incoming pin applies as no pin')
  assert.equal(mergedFranken.lng, null, 'never half restored, never half carried')

  // A genuine new pair applies whole; a genuine half drops.
  const [mergedNewPair] = mergeJudgedItineraryWrite(
    [{ ...pairStored, lat: -33.86, lng: 151.21 }],
    storedOf([pairStored], [judgedPair]), NOW.getTime(),
  )
  assert.equal(mergedNewPair.lat, -33.86)
  assert.equal(mergedNewPair.lng, 151.21)

  // Event tombstone: stored pair restores whole on full-form
  // write-back; a stored half event pin restores to nothing.
  const eventPair = stop({ lat: -37.8, lng: 144.97 })
  const [tombPair] = judgeItineraryItems([eventPair], [], [], NOW)
  const [mergedEventPair] = mergeJudgedItineraryWrite(
    [tombPair], storedOf([eventPair], [tombPair]), NOW.getTime(),
  )
  assert.equal(mergedEventPair.lat, -37.8)
  assert.equal(mergedEventPair.lng, 144.97)
  const eventHalf = stop({ lat: -37.8, lng: null })
  const [tombHalf] = judgeItineraryItems([eventHalf], [], [], NOW)
  const [mergedEventHalf] = mergeJudgedItineraryWrite(
    [tombHalf], storedOf([eventHalf], [tombHalf]), NOW.getTime(),
  )
  assert.equal(mergedEventHalf.lat, null, 'event half pin never restores half')
  assert.equal(mergedEventHalf.lng, null)

  // Minimal wire rehydrating a stored half pin: output is
  // still pair-or-nothing.
  const [mergedMinimalHalf] = mergeJudgedItineraryWrite(
    [{ id: 'ev1', kind: 'event', date: '2027-02-01', addedAt: 100, order: 0, note: 'meet at the door' }],
    storedOf([eventHalf], [tombHalf]), NOW.getTime(),
  )
  assert.equal(mergedMinimalHalf.lat, null)
  assert.equal(mergedMinimalHalf.lng, null)
})
