import assert from 'node:assert/strict'
import { test } from 'node:test'
import { guestSavesToLand, guestStorageKey, isSavedEvent, joinAskDue, keepDeviceLocalSaves, saveRemovalRows, savedStorageKey, savedWhenParts, savesToUpload, sortSavedSoonest, visibleSavedCount } from './saved-scope'

test('saved favourites are empty when signed out and are not shared between accounts', () => {
  assert.equal(savedStorageKey(null), null)
  assert.equal(savedStorageKey(undefined), null)
  assert.equal(visibleSavedCount(false, 307), 0)
  assert.equal(visibleSavedCount(true, 0), 0)
  assert.equal(visibleSavedCount(true, 4), 4)

  const a = savedStorageKey('user-a')
  const b = savedStorageKey('user-b')
  assert.ok(a && b)
  assert.notEqual(a, b)
  assert.equal(a?.includes('user-a'), true)
  assert.equal(a?.startsWith('sydney-events-saved-v1:user:'), true)

  assert.deepEqual(savesToUpload(null, ['evt-from-someone-else']), [])
  assert.deepEqual(savesToUpload('user-b', []), [])
  assert.deepEqual(savesToUpload('user-b', ['evt-1', 'evt-1', 'evt-2']), ['evt-1', 'evt-2'])
})

test('a dated local save stays when the account list has only board events', () => {
  const server = [{ id: 'evt-1' }]
  const device = [{ id: 'evt-1' }, { id: 'local-abc-2026-11-28' }, { id: 'not-a-local' }]
  assert.deepEqual(keepDeviceLocalSaves(server, device).map((row) => row.id), ['evt-1', 'local-abc-2026-11-28'])
  assert.deepEqual(keepDeviceLocalSaves([{ id: 'local-abc-2026-11-28' }], device).map((row) => row.id), ['local-abc-2026-11-28'])
})

test('a saved occurrence stands for its whole series', () => {
  const list = [
    { id: 'evt-dec-7', seriesKey: 'series-comedy' },
    { id: 'evt-other', seriesKey: 'series-other' },
    { id: 'local-abc-2026-12-07' },
  ]
  // The saved date itself, and any other date of the same series, read as saved.
  assert.equal(isSavedEvent(list, 'evt-dec-7'), true)
  assert.equal(isSavedEvent(list, 'evt-dec-14', 'series-comedy'), true)
  // A different series, an unknown key, and a per-date local save do not leak.
  assert.equal(isSavedEvent(list, 'evt-dec-14', 'series-unknown'), false)
  assert.equal(isSavedEvent(list, 'evt-dec-14', null), false)
  assert.equal(isSavedEvent(list, 'evt-dec-14'), false)
  assert.equal(isSavedEvent(list, 'local-abc-2026-12-14'), false)

  // Toggling the saved date removes just it; toggling another date of the
  // series removes the saved occurrence; an unsaved event removes nothing.
  assert.deepEqual(saveRemovalRows(list, { id: 'evt-dec-7', seriesKey: 'series-comedy' }).map((r) => r.id), ['evt-dec-7'])
  assert.deepEqual(saveRemovalRows(list, { id: 'evt-dec-14', seriesKey: 'series-comedy' }).map((r) => r.id), ['evt-dec-7'])
  assert.deepEqual(saveRemovalRows(list, { id: 'evt-new', seriesKey: 'series-new' }), [])
  assert.deepEqual(saveRemovalRows(list, { id: 'evt-new' }), [])
})

test('a series toggle removes every saved occurrence, and only those', () => {
  const list = [
    { id: 'evt-dec-7', seriesKey: 'series-comedy' },
    { id: 'evt-dec-14', seriesKey: 'series-comedy' },
    { id: 'evt-other', seriesKey: 'series-other' },
    { id: 'evt-keyless' },
    { id: 'local-abc-2026-12-07' },
  ]
  // Two dates saved: toggling a third date of the series removes both.
  assert.deepEqual(saveRemovalRows(list, { id: 'evt-dec-21', seriesKey: 'series-comedy' }).map((r) => r.id), ['evt-dec-7', 'evt-dec-14'])
  // Toggling one of the saved dates removes just that date, mates stay.
  assert.deepEqual(saveRemovalRows(list, { id: 'evt-dec-14', seriesKey: 'series-comedy' }).map((r) => r.id), ['evt-dec-14'])
  // A saved row with no key (an older snapshot) never series-matches.
  assert.equal(isSavedEvent(list, 'evt-dec-21', 'series-keyless'), false)
  assert.deepEqual(saveRemovalRows(list, { id: 'evt-again', seriesKey: '' }), [])
  // A Local listing's other dates remove nothing: per-date saves stand.
  assert.deepEqual(saveRemovalRows(list, { id: 'local-abc-2026-12-14' }), [])
})

test('signed-out saves live in one guest bucket, never in an account cache', () => {
  const guest = guestStorageKey()
  assert.equal(guest, 'sydney-events-saved-v1:guest')
  assert.notEqual(guest, savedStorageKey('user-a'))
  assert.equal(guest.includes('user-'), false)
})

test('the join ask is due at the second device save, and only once', () => {
  assert.equal(joinAskDue(1, false), false)
  assert.equal(joinAskDue(2, false), true)
  assert.equal(joinAskDue(3, false), true)
  assert.equal(joinAskDue(2, true), false)
  assert.equal(joinAskDue(5, true), false)
})

test('saved reads soonest first: tonight before next year, timed before untimed', () => {
  const list = [
    { id: 'evt-jan', date: '2027-01-02', time: '19:00' },
    { id: 'evt-tonight-late', date: '2026-12-02', time: '22:00' },
    { id: 'evt-tonight-early', date: '2026-12-02', time: '17:00' },
    { id: 'evt-tonight-untimed', date: '2026-12-02', time: null },
    { id: 'evt-tomorrow', date: '2026-12-03', time: '08:00' },
  ]
  assert.deepEqual(sortSavedSoonest(list).map((r) => r.id), ['evt-tonight-early', 'evt-tonight-late', 'evt-tonight-untimed', 'evt-tomorrow', 'evt-jan'])
  // The input list is not mutated.
  assert.equal(list[0].id, 'evt-jan')
})

test('saved when-labels carry the year across a year boundary and relative labels near-term', () => {
  const today = '2026-12-02'
  assert.deepEqual(savedWhenParts('2026-12-02', today), { year: null, relative: 'Today' })
  assert.deepEqual(savedWhenParts('2026-12-03', today), { year: null, relative: 'Tomorrow' })
  assert.deepEqual(savedWhenParts('2026-12-05', today), { year: null, relative: 'In 3 days' })
  assert.deepEqual(savedWhenParts('2026-12-15', today), { year: null, relative: 'In 13 days' })
  assert.deepEqual(savedWhenParts('2026-12-16', today), { year: null, relative: null })
  // Next year's January carries its year, so it never reads as this January.
  assert.deepEqual(savedWhenParts('2027-01-02', today), { year: 2027, relative: null })
  assert.deepEqual(savedWhenParts('2027-01-01', '2026-12-31'), { year: 2027, relative: 'Tomorrow' })
  assert.deepEqual(savedWhenParts('not-a-date', today), { year: null, relative: null })
})

test('guest saves land in an account only where the account does not already hold them', () => {
  const guest = [
    { id: 'evt-new' },
    { id: 'evt-held', seriesKey: 'series-a' },
    { id: 'evt-series-mate', seriesKey: 'series-b' },
    { id: 'local-abc-2026-12-07' },
  ]
  const account = [
    { id: 'evt-held', seriesKey: 'series-a' },
    { id: 'evt-other-date', seriesKey: 'series-b' },
  ]
  // evt-held is already the account's; evt-series-mate is another date of a
  // series the account holds; the new event and the dated local save land.
  assert.deepEqual(guestSavesToLand(guest, account).map((r) => r.id), ['evt-new', 'local-abc-2026-12-07'])
  assert.deepEqual(guestSavesToLand(guest, []).map((r) => r.id), ['evt-new', 'evt-held', 'evt-series-mate', 'local-abc-2026-12-07'])
  assert.deepEqual(guestSavesToLand([], account), [])
})
