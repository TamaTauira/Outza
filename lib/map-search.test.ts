import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  searchEmptyKind,
  searchEmptyMessage,
  searchFitDue,
  searchPinPoints,
  searchScopeLabel,
  type SearchFitArm,
} from './map-search'

const TODAY = '2026-11-29' // a Sunday
const arm: SearchFitArm = { query: 'newtown', gen: 3, before: ['old-set'] }
const landed = { query: 'newtown', gen: 3, loading: false, locked: false, events: ['new-set'] }

test('a search fit is due once the fetch for the applied query lands', () => {
  assert.equal(searchFitDue(arm, landed), true)
})

test('no fit while the fetch is still in flight, or before any new set lands', () => {
  // The render between the query changing and the fetch landing still
  // holds the previous query's set — framing that would frame the wrong
  // results, so the arm waits for a different set identity.
  assert.equal(searchFitDue(arm, { ...landed, loading: true }), false)
  assert.equal(searchFitDue(arm, { ...landed, events: arm.before }), false)
})

test('no fit when the query was cleared or replaced', () => {
  // Clearing the search restores the previous behaviour — no framing —
  // and a replaced query answers only to its own arm.
  assert.equal(searchFitDue(arm, { ...landed, query: '' }), false)
  assert.equal(searchFitDue(arm, { ...landed, query: 'jazz' }), false)
  assert.equal(searchFitDue(null, landed), false)
})

test('a Near me, city or area jump cancels the owed framing', () => {
  // Those jumps move the locate generation on and keep their own
  // framing; a search armed before them must not fire over the top.
  assert.equal(searchFitDue(arm, { ...landed, gen: 4 }), false)
})

test('locked (override) mode never owes a search fit', () => {
  assert.equal(searchFitDue(arm, { ...landed, locked: true }), false)
})

test('the component arms the fit on query change and discharges it before framing', () => {
  // The wiring lives in the component, not in a pure helper, so pin it at
  // source level like the other placement pins in this repo: the arm is
  // recorded with the locate generation and the pre-fetch set when the
  // applied query changes (and dropped when it clears), and the fit
  // effect clears the arm before it frames, so the fit fires once per
  // query and never again on the visitor's own panning.
  const src = readFileSync(new URL('../components/map-view.tsx', import.meta.url), 'utf8')
  assert.ok(
    src.includes('searchFitRef.current = searchQuery\n      ? { query: searchQuery, gen: locateGenRef.current, before: events }\n      : null'),
    'the fit is armed with the generation and the pre-fetch set when the applied query changes, and dropped on clear',
  )
  const fitEffect = src.slice(src.indexOf('const arm = searchFitRef.current'), src.indexOf('const inView = (e: any)'))
  assert.ok(fitEffect.includes('searchFitDue(arm, { query: searchQuery, gen: locateGenRef.current, loading, locked, events })'), 'the fit effect gates on searchFitDue')
  assert.ok(fitEffect.includes('searchFitRef.current = null\n    fitToPoints(displayPoints)'), 'the arm is discharged before the one framing runs')
  assert.ok(src.includes('map.fitBounds(bounds.pad(0.25), { maxZoom: 14, animate: false })'), 'the framing reuses the locked-mode fitBounds pattern')
})

test('pin points keep only usable coordinates', () => {
  assert.deepEqual(
    searchPinPoints([
      { latitude: -33.9, longitude: 151.2 },
      { latitude: null, longitude: 151.2 },
      { latitude: -33.9, longitude: null },
      { latitude: Number.NaN, longitude: 151.2 },
      {},
    ]),
    [{ lat: -33.9, lng: 151.2 }],
  )
})

test('the scope label uses the toolbar words for the day span', () => {
  assert.equal(searchScopeLabel({ from: TODAY, to: TODAY }, TODAY), 'today')
  assert.equal(searchScopeLabel({ from: '2026-11-30', to: '2026-11-30' }, TODAY), 'tomorrow')
  assert.equal(searchScopeLabel({ from: '2026-12-05', to: '2026-12-05' }, TODAY), 'on Sat 5 Dec')
  assert.equal(searchScopeLabel({ from: '2026-12-05', to: '2026-12-06' }, TODAY), 'between Sat 5 Dec and Sun 6 Dec')
  assert.equal(searchScopeLabel({ from: '', to: '' }, TODAY), '')
  assert.equal(searchScopeLabel({}, TODAY), '')
})

test('the empty kind separates no matches, the radius cut and out of frame', () => {
  assert.equal(searchEmptyKind({ fetchedPins: 0, shownPins: 0, inView: 0 }), 'no-matches')
  assert.equal(searchEmptyKind({ fetchedPins: 4, shownPins: 0, inView: 0 }), 'outside-radius')
  assert.equal(searchEmptyKind({ fetchedPins: 4, shownPins: 4, inView: 0 }), 'out-of-frame')
  assert.equal(searchEmptyKind({ fetchedPins: 4, shownPins: 4, inView: 2 }), null)
})

test('the no-matches line names the city and the day scope, never another city', () => {
  const msg = searchEmptyMessage('no-matches', {
    query: 'newtown', cityName: 'Sydney', scope: 'today', shownPins: 0, countNoun: 'events', radiusKm: 10,
  })
  assert.equal(msg, 'Nothing matches “newtown” in Sydney today. Try a different day, or clear the search.')
  assert.ok(!msg.includes('another city'), 'the old false claim and its city advice are gone')
})

test('the radius line blames the radius, and the out-of-frame line counts the matches', () => {
  assert.equal(
    searchEmptyMessage('outside-radius', {
      query: 'jazz', cityName: 'Sydney', scope: 'today', shownPins: 0, countNoun: 'events', radiusKm: 10,
    }),
    'Nothing matching “jazz” within 10 km of you today. Try a wider radius, or clear the search.',
  )
  assert.equal(
    searchEmptyMessage('out-of-frame', {
      query: 'jazz', cityName: 'Sydney', scope: 'today', shownPins: 7, countNoun: 'events', radiusKm: 10,
    }),
    '7 events matching “jazz” — just out of frame.',
  )
})
