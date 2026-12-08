import assert from 'node:assert/strict'
import test from 'node:test'
import { interpretQuery } from './ai-search-parse'
import { relaxedSearchArgs, searchCountLine, searchFeedArgs, searchQueryHasNoSignal } from './search-feed'

const FRIDAY = '2026-10-30'

test('date night is an evening across a few categories, not a search for the word date', () => {
  const args = searchFeedArgs('Date night', 'Sydney', FRIDAY)
  assert.equal(args.search, '')
  assert.equal(args.timeFrom, '17:00')
  assert.ok(args.categories.includes('Food & Drink'))
  assert.ok(args.categories.includes('Music'))
  assert.equal(args.dateFrom, FRIDAY)
})

test('this weekend on a Friday runs through Sunday', () => {
  const args = searchFeedArgs('jazz this weekend', 'Sydney', FRIDAY)
  assert.equal(args.dateFrom, FRIDAY)
  assert.equal(args.dateTo, '2026-11-01')
  assert.equal(args.search, 'jazz')
})

test('a miss drops the evening cutoff before it drops the words', () => {
  const first = searchFeedArgs('free things tonight', 'Sydney', FRIDAY)
  const relaxed = relaxedSearchArgs(first)
  assert.equal(first.timeFrom, '17:00')
  assert.equal(first.isFree, true)
  assert.equal(relaxed?.args.timeFrom, '')
  assert.equal(relaxed?.args.isFree, true)
})

test('an inferred style never hard-gates /search', () => {
  // "jazz" parses to category Music with an inferred Jazz tag. Explore lists
  // Adelaide jazz whose stored tags lack exactly 'Jazz', so the tag guess
  // must not reach boardWhere as a filter — the word and category still do.
  const args = searchFeedArgs('jazz', 'Adelaide', FRIDAY)
  assert.deepEqual(args.subTags, [])
  assert.deepEqual(args.categories, ['Music'])
  assert.equal(args.search, 'jazz')
  assert.equal(args.city, 'Adelaide')
})

test('the searched city is the one the words named, not the URL city', () => {
  // The /search count line prints args.city; a query naming Sydney while the
  // link says Brisbane must head its results with the city actually searched.
  const args = searchFeedArgs('comedy in Sydney', 'Brisbane', FRIDAY)
  assert.equal(args.city, 'Sydney')
})

test('a folded-in place becomes its area group on its board', () => {
  const newcastle = searchFeedArgs('indie gigs in Newcastle', 'Sydney', FRIDAY)
  assert.equal(newcastle.city, 'Sydney')
  assert.equal(newcastle.suburb, 'Newcastle & the Hunter')
  assert.equal(newcastle.search, 'indie gig')

  const wollongong = searchFeedArgs('markets in Wollongong', 'Sydney', FRIDAY)
  assert.equal(wollongong.city, 'Sydney')
  assert.equal(wollongong.suburb, 'Wollongong & the Illawarra')
  assert.equal(wollongong.search, 'market')

  // An ordinary suburb keeps its plain name.
  const bondi = searchFeedArgs('markets in Bondi', 'Sydney', FRIDAY)
  assert.equal(bondi.suburb, 'Bondi')
})

test('a tokenless query has no signal, so /search must not return the catalogue (P1-016)', () => {
  // Emoji-only and SQL-shaped strings parse to no keywords and no hint.
  assert.equal(searchQueryHasNoSignal('🎉🎉🎉', FRIDAY), true)
  assert.equal(searchQueryHasNoSignal("' OR 1=1 --", FRIDAY), true)
  // A real word is a signal, padded or not.
  assert.equal(searchQueryHasNoSignal('jazz', FRIDAY), false)
  assert.equal(searchQueryHasNoSignal('  jazz  ', FRIDAY), false)
  // A named city, a category, a price/free gate and a date scope are
  // each signals on their own, with no keyword left over.
  assert.equal(searchQueryHasNoSignal('Sydney', FRIDAY), false)
  assert.equal(searchQueryHasNoSignal('free', FRIDAY), false)
  assert.equal(searchQueryHasNoSignal('tomorrow', FRIDAY), false)
  // A picked hint is a signal even when the words parse to nothing.
  assert.equal(searchQueryHasNoSignal('🎉', FRIDAY, { when: '', budget: '', category: 'Music', area: '' }), false)
  assert.equal(searchQueryHasNoSignal('🎉', FRIDAY, { when: '', budget: '', category: '', area: 'Bondi' }), false)
  // Spaces-only is no query at all: the prompt state owns it, not this guard.
  assert.equal(searchQueryHasNoSignal('   ', FRIDAY), false)
  assert.equal(searchQueryHasNoSignal('', FRIDAY), false)
})

test('the no-signal guard counts explicit dates and Ask-side signals (P1-016 fix round)', () => {
  // A bare explicit range that happens to equal the parser's default
  // window (FRIDAY 2026-10-30 through today+13, 2026-11-12) is a
  // signal: the parser records the dates as explicit, so the guard
  // must not eat the search even though the window matches the
  // default exactly and no keyword survives.
  const ranged = interpretQuery('30 October to 12 November', FRIDAY)
  assert.equal(ranged.explicitDates, true)
  assert.equal(ranged.dateFrom, FRIDAY)
  assert.equal(ranged.dateTo, '2026-11-12')
  assert.equal(searchQueryHasNoSignal('30 October to 12 November', FRIDAY), false)
  // The signal set mirrors Ask's own no-signal guard: a paid-only ask,
  // a near-me ask and an uncovered place are each signals on their
  // own, even though this loader cannot narrow by all of them.
  assert.equal(searchQueryHasNoSignal('paid', FRIDAY), false)
  assert.equal(searchQueryHasNoSignal('near me', FRIDAY), false)
  assert.equal(searchQueryHasNoSignal('Auckland', FRIDAY), false)
  assert.equal(searchQueryHasNoSignal('Byron Bay', FRIDAY), false)
  // The contested no-signal shapes still have no signal.
  assert.equal(searchQueryHasNoSignal('🎉🎉🎉', FRIDAY), true)
  assert.equal(searchQueryHasNoSignal("' OR 1=1 --", FRIDAY), true)
})

test('the search count line never passes the page length off as a total', () => {
  // Exact total, more than the first slice shows: the total is stated
  // plainly — the list extends by "Show more" now (audit v3 N8), so
  // there is no capped "first 40" left to admit; the list's own footer
  // states how many are on screen.
  assert.equal(
    searchCountLine({ total: 137, totalExact: true }, 40, 'Sydney & the NSW Coast'),
    '137 events in Sydney & the NSW Coast.',
  )
  // Exact total, fully shown.
  assert.equal(searchCountLine({ total: 3, totalExact: true }, 3, 'Sydney & the NSW Coast'), '3 events in Sydney & the NSW Coast.')
  assert.equal(searchCountLine({ total: 1, totalExact: true }, 1, 'Sydney & the NSW Coast'), '1 event in Sydney & the NSW Coast.')
  // Lower-bound total (page mode): no total is claimed at all.
  assert.equal(
    searchCountLine({ total: 41, totalExact: false }, 40, 'Sydney & the NSW Coast'),
    'Showing 40 events in Sydney & the NSW Coast.',
  )
})

test('the search count line: edge cases stay truthful', () => {
  // A non-exact feed with a single shown row claims no total either.
  assert.equal(searchCountLine({ total: 2, totalExact: false }, 1, 'Perth'), 'Showing 1 event in Perth.')
  // An exact empty set states zero plainly (the page renders the line
  // only when rows exist, but the wording itself must not invent any).
  assert.equal(searchCountLine({ total: 0, totalExact: true }, 0, 'Perth'), '0 events in Perth.')
})
