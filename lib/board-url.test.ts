import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parseBoardUrlParams, shouldIngestOnNav } from './board-url.ts'

// The board's link parameters, parsed once for both arrivals: the
// load-time ingestion and the in-app re-ingestion (F2). A link must mean
// the same thing however it is arrived at.

test('an empty search ingests nothing', () => {
  const parsed = parseBoardUrlParams('')
  assert.equal(parsed.view, null)
  assert.equal(parsed.hasPatch, false)
  assert.deepEqual(parsed.patch, {})
  assert.equal(parsed.day, null)
  assert.equal(parsed.q, '')
  assert.equal(parsed.city, null)
})

test('q names the search, and wins over the search alias', () => {
  assert.equal(parseBoardUrlParams('?q=jazz').q, 'jazz')
  assert.equal(parseBoardUrlParams('?search=jazz').q, 'jazz')
  assert.equal(parseBoardUrlParams('?q=jazz&search=opera').q, 'jazz')
})

test('the followed-venue link shape: city plus venue search', () => {
  const parsed = parseBoardUrlParams('?city=Perth&q=The%20Rosemount')
  assert.equal(parsed.city, 'Perth')
  assert.equal(parsed.q, 'The Rosemount')
})

test('city: a catalogue name, empty for All of Australia, unknown ignored', () => {
  assert.equal(parseBoardUrlParams('?city=Melbourne').city, 'Melbourne')
  assert.equal(parseBoardUrlParams('?city=').city, '')
  assert.equal(parseBoardUrlParams('?city=Atlantis').city, null)
  assert.equal(parseBoardUrlParams('?q=jazz').city, null)
})

test('category sets both the single value and the list', () => {
  const parsed = parseBoardUrlParams('?category=Music')
  assert.equal(parsed.hasPatch, true)
  assert.deepEqual(parsed.patch, { category: 'Music', categories: ['Music'] })
})

test('subTag accepts both spellings', () => {
  assert.deepEqual(parseBoardUrlParams('?subTag=Markets').patch.subTags, ['Markets'])
  assert.deepEqual(parseBoardUrlParams('?subtag=Markets').patch.subTags, ['Markets'])
})

test('subTags carries a comma list, and a style the catalogue does not list drops out', () => {
  assert.deepEqual(parseBoardUrlParams('?subTags=Jazz,Rock').patch.subTags, ['Jazz', 'Rock'])
  assert.equal(parseBoardUrlParams('?subTags=Nonsense').patch.subTags, undefined)
})

test('suburb passes through', () => {
  assert.equal(parseBoardUrlParams('?suburb=Newtown').patch.suburb, 'Newtown')
})

test('free and lgbtiq accept their spellings, and only their spellings', () => {
  assert.equal(parseBoardUrlParams('?free=1').patch.isFree, true)
  assert.equal(parseBoardUrlParams('?isFree=true').patch.isFree, true)
  assert.equal(parseBoardUrlParams('?free=0').patch.isFree, undefined)
  assert.equal(parseBoardUrlParams('?lgbtiq=1').patch.isLGBTI, true)
  assert.equal(parseBoardUrlParams('?isLGBTI=true').patch.isLGBTI, true)
})

test('dateFrom beats the date alias, and either one names the day', () => {
  const aliased = parseBoardUrlParams('?date=2026-12-05')
  assert.equal(aliased.patch.dateFrom, '2026-12-05')
  assert.equal(aliased.day, '2026-12-05')
  const direct = parseBoardUrlParams('?dateFrom=2026-12-06&date=2026-12-05')
  assert.equal(direct.patch.dateFrom, '2026-12-06')
  assert.equal(direct.day, '2026-12-06')
  assert.equal(parseBoardUrlParams('?dateTo=2026-12-07').patch.dateTo, '2026-12-07')
})

test('legacy view links forward, other view values do not', () => {
  assert.equal(parseBoardUrlParams('?view=map').view, 'map')
  assert.equal(parseBoardUrlParams('?view=saved').view, 'saved')
  assert.equal(parseBoardUrlParams('?view=board').view, null)
})

test('ingestion on nav: only a fresh navigation to a board address with an uningested search', () => {
  // A fresh link tap carrying new parameters: ingest.
  assert.equal(shouldIngestOnNav({ history: false, key: '/?q=jazz', search: '?q=jazz', lastIngested: '' }), true)
  assert.equal(shouldIngestOnNav({ history: false, key: '/map?q=jazz', search: '?q=jazz', lastIngested: '' }), true)
  assert.equal(shouldIngestOnNav({ history: false, key: '/saved?q=jazz', search: '?q=jazz', lastIngested: '' }), true)
  // Back/Forward and in-app returns: remembered state owns the board.
  assert.equal(shouldIngestOnNav({ history: true, key: '/?q=jazz', search: '?q=jazz', lastIngested: '' }), false)
  // A view switch re-fires with the same search: nothing to ingest.
  assert.equal(shouldIngestOnNav({ history: false, key: '/?q=jazz', search: '?q=jazz', lastIngested: '?q=jazz' }), false)
  // Before the load-time ingestion has been recorded, a nav event must
  // not double-apply it.
  assert.equal(shouldIngestOnNav({ history: false, key: '/?q=jazz', search: '?q=jazz', lastIngested: null }), false)
})

test('ingestion on nav: departures from the board are never ingested into it', () => {
  // The hero search handing off to /search carries q and city — they
  // belong to /search. Ingesting them here would overwrite the board's
  // remembered search and the persisted city stores, and Back would
  // then restore the pollution (PR #385).
  assert.equal(shouldIngestOnNav({ history: false, key: '/search?q=jazz&city=Perth', search: '?q=jazz&city=Perth', lastIngested: '' }), false)
  // An event opening (including the peek modal's intercepting push).
  assert.equal(shouldIngestOnNav({ history: false, key: '/events/some-show-abc123?q=jazz', search: '?q=jazz', lastIngested: '' }), false)
  // Any other page of the site.
  assert.equal(shouldIngestOnNav({ history: false, key: '/local?q=jazz', search: '?q=jazz', lastIngested: '' }), false)
})

// Wiring pins: the parse above only matters while home-client re-runs it
// on in-app navigations and scroll-memory reports those navigations.
// These pins keep the three pieces from drifting apart again.

const homeClient = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')
const scrollMemory = readFileSync(new URL('./scroll-memory.ts', import.meta.url), 'utf8')

test('home-client ingests on load and re-ingests on in-app navigations', () => {
  assert.ok(homeClient.includes('parseBoardUrlParams'), 'home-client must parse board URL params through lib/board-url')
  assert.ok(homeClient.includes('onSoftNavigate'), 'home-client must subscribe to in-app navigations')
  assert.ok(homeClient.includes('shouldIngestOnNav'), 'home-client must gate re-ingestion through shouldIngestOnNav')
  // The load path must not set the city (the resolution effect owns it);
  // the in-app path must (a ?city= link wins outright). Pin the flags so
  // the two arrivals cannot be swapped unnoticed.
  assert.ok(homeClient.includes('applyUrlParams(window.location.search, false)'), 'load-time ingestion must run with withCity=false')
  assert.ok(homeClient.includes('applyUrlParamsRef.current(search, true)'), 'in-app re-ingestion must run with withCity=true')
  // The deferred application must re-validate the whole address that
  // was accepted, not just its search: a same-search departure in the
  // deferral window (the /search handoff carries the same ?q=) must
  // not be ingested into the board.
  assert.ok(homeClient.includes('window.location.pathname + window.location.search !== nav.key'), 'deferred ingestion must re-check the full landed address')
})

test('scroll-memory reports pushes, page-changing replaces and traversals', () => {
  assert.ok(scrollMemory.includes('export function onSoftNavigate'), 'scroll-memory must export the navigation subscription')
  assert.ok(scrollMemory.includes('emitNav(historyNav)'), 'push/replace patches must report the navigation kind')
  assert.ok(scrollMemory.includes('emitNav(true)'), 'the popstate listener must report a traversal')
  assert.ok(scrollMemory.includes('else if (to !== from)'), 'a query-only replace must also be reported, with the standing history flag')
})
