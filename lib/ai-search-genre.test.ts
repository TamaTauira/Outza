import assert from 'node:assert/strict'
import { test } from 'node:test'
import { interpretQuery, keywordFreeFallbackAllowed } from './ai-search-parse'
import { isTopicWord, rankAskRows, tagForms, type AskRow } from './ai-search-rank'

// FB3 (audit H12, functional part): a supplied keyword/genre term must
// actually constrain and rank Ask results. The parser files a named
// genre under subTag; before this batch that tag was worth a one-point
// boost, retrieval never used it, and a keyword that matched nothing
// zeroed the ask even when the night itself had events.

const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
  time: '19:00', venueName: 'Somewhere', suburb: 'CBD', city: 'Sydney', category: 'Music', subTags: [],
  isFree: false, price: '$25', priceMin: 25, description: '',
  ...over,
})
const FRI = '2026-12-04'

test('the audit ask parses to the jazz keyword, the Jazz subTag and Friday evening', () => {
  const filters = interpretQuery('live jazz on Friday night', '2026-12-03')
  assert.deepEqual(filters.keywords, ['jazz'])
  assert.equal(filters.subTag, 'Jazz')
  assert.equal(filters.category, 'Music')
  assert.equal(filters.dateFrom, '2026-12-04')
  assert.equal(filters.dateTo, '2026-12-04')
  assert.equal(filters.timeOfDay, 'evening')
})

test('a filed jazz row leads a jazz ask, ahead of gigs whose prose only mentions jazz', () => {
  const filters = interpretQuery('live jazz on Friday night', '2026-12-03')
  const rows: AskRow[] = [
    row({ id: 'prose', title: 'Dink Live at the Eveleigh Hotel', date: FRI, description: 'A guitar pop night with jazz and funk influences.' }),
    row({ id: 'filed', title: 'Zela Margossian Quintet', date: FRI, time: '20:00', subTags: ['Jazz'], description: 'A quintet performance across the lawn.' }),
    row({ id: 'generic', title: 'Friday Night Live', date: FRI, description: 'Covers and classics all night.' }),
  ]
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  assert.deepEqual(results.map((r) => r.id), ['filed', 'prose'])
})

test('the audit shape: one filed row outranks a whole night of prose mentions', () => {
  const filters = interpretQuery('live jazz on Friday night', '2026-12-03')
  const prose = (id: string, time: string) => row({ id, title: `Gig ${id}`, date: FRI, time, description: 'Live music with jazz influences all night.' })
  const rows: AskRow[] = [
    prose('a', '18:30'), prose('b', '19:00'), prose('c', '19:00'), prose('d', '19:30'), prose('e', '19:45'),
    row({ id: 'filed', title: 'Zela Margossian Quintet', date: FRI, time: '21:00', subTags: ['Jazz'], description: 'Big band standards and originals.' }),
  ]
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  assert.equal(results[0]?.id, 'filed')
  assert.equal(results.length, 6)
})

test('a filed row joins the title branch instead of being tiered out by it', () => {
  const filters = interpretQuery('live jazz on Friday night', '2026-12-03')
  const rows: AskRow[] = [
    row({ id: 'prose', title: 'Dink Live at the Eveleigh Hotel', date: FRI, description: 'A guitar pop night with jazz and funk influences.' }),
    row({ id: 'titled', title: 'Jazz Brunch Sessions', date: FRI, time: '18:00' }),
    row({ id: 'filed', title: 'Zela Margossian Quintet', date: FRI, time: '20:00', subTags: ['Jazz'], description: 'A quintet performance across the lawn.' }),
  ]
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  // The title match still leads (title-tier doctrine is unchanged), the
  // filed row stands with it, and the prose mention is tiered out —
  // before, the filed row was the one tiered out.
  assert.deepEqual(results.map((r) => r.id), ['titled', 'filed'])
})

test('a filed row that only partly matches stays partial, behind every full match', () => {
  // The pinned classical shape from ai-search-rank.test.ts, re-run with
  // the genre machinery live: the Classical-tagged symphony matches one
  // of three words, so the genre boost must not lift it over the full
  // match or the stronger partial.
  const filters = interpretQuery('classical concerts and theatre in Adelaide this weekend', '2026-10-30')
  assert.deepEqual(filters.keywords, ['classical', 'concert', 'theatre'])
  assert.equal(filters.subTag, 'Classical')
  const mk = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '19:30', venueName: 'Adelaide Town Hall', suburb: 'CBD', city: 'Adelaide', category: 'Music', subTags: [],
    isFree: false, price: '$40', priceMin: 40, description: '',
    ...over,
  })
  const rows: AskRow[] = [
    mk({ id: 'symphony', title: 'Adelaide Symphony Orchestra', date: '2026-10-31', description: 'An evening of classical music.', subTags: ['Classical'] }),
    mk({ id: 'chamber', title: 'Chamber Concert', date: '2026-10-31', description: 'Classical concert favourites.' }),
    mk({ id: 'full', title: 'Classical Concert', date: '2026-10-31', description: 'Classical concerts staged in a theatre setting.' }),
  ]
  const results = rankAskRows(rows, { ...filters, city: 'Adelaide' }, 50)
  assert.deepEqual(results.map((r) => r.id), ['full', 'chamber', 'symphony'])
})

test('multi-word genre: a Hip Hop filed row ranks by its genre words among partials', () => {
  const filters = interpretQuery('hip hop gigs on Friday night', '2026-12-03')
  assert.equal(filters.subTag, 'Hip Hop')
  assert.deepEqual(filters.keywords, ['hip', 'hop', 'gig'])
  const rows: AskRow[] = [
    row({ id: 'gig-only', title: 'Friday Night Gig', date: FRI, description: 'A local gig.' }),
    row({ id: 'filed', title: 'THE PHARCYDE at Felons Barrel Room', date: FRI, time: '19:30', subTags: ['Hip Hop'], description: 'Live on stage.' }),
  ]
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  // Neither row matches every word, so both are partials; the filed row
  // matched two of the person's words (both genre words, through its
  // tag) against the gig row's one, and partials rank by words matched.
  assert.deepEqual(results.map((r) => r.id), ['filed', 'gig-only'])
})

test('a keyword that is just the category name leaves the base ranking untouched', () => {
  const filters = interpretQuery('music on Friday night', '2026-12-03')
  assert.deepEqual(filters.keywords, [])
  assert.equal(filters.subTag, '')
  const rows: AskRow[] = [
    row({ id: 'late', title: 'Late Show', date: FRI, time: '21:00' }),
    row({ id: 'early', title: 'Early Show', date: FRI, time: '18:00' }),
  ]
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  assert.equal(results.length, 2)
})

test('a junk keyword keeps the ranker strict but stays eligible for the base fallback', () => {
  const filters = interpretQuery('asdf on Friday night', '2026-12-03')
  assert.deepEqual(filters.keywords, ['asdf'])
  assert.equal(filters.timeOfDay, 'evening')
  // The route's keyword-free last resort may open for this ask: the
  // words are junk, but the night (Friday, evening) is a real filter.
  assert.equal(keywordFreeFallbackAllowed(filters), true)
  const rows: AskRow[] = [
    row({ id: 'a', title: 'Friday Gig A', date: FRI, time: '18:00' }),
    row({ id: 'b', title: 'Friday Gig B', date: FRI, time: '20:00' }),
  ]
  // Ranked under the junk word the pool still empties — the ranker does
  // not relax on its own. The route's graceful fallback is what answers:
  // the same pool ranked with the words cleared, i.e. the base behaviour.
  assert.deepEqual(rankAskRows(rows, { ...filters, city: 'Sydney' }, 50), [])
  const base = rankAskRows(rows, { ...filters, keywords: [], city: 'Sydney' }, 50)
  assert.deepEqual(base.map((r) => r.id), ['a', 'b'])
})

test('a genre row still leads when an explicit category conflicts with its own', () => {
  // The person (or a hint) pinned a different category than the genre's
  // home: the one-point category boost must not bury the filed genre
  // row under a prose mention that happens to sit in the pinned one.
  const parsed = interpretQuery('live jazz on Friday night', '2026-12-03')
  const filters = { ...parsed, category: 'Arts & Culture' }
  const rows: AskRow[] = [
    row({ id: 'prose', title: 'Gallery Late Night', date: FRI, category: 'Arts & Culture', description: 'Wine, art and jazz records on the stereo.' }),
    row({ id: 'filed', title: 'Zela Margossian Quintet', date: FRI, time: '20:00', subTags: ['Jazz'], description: 'A quintet performance across the lawn.' }),
  ]
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  assert.equal(results[0]?.id, 'filed')
})

test('a blues ask keeps the word blues and is not answered by the Blue Mountains', () => {
  const filters = interpretQuery('blues on Friday night', '2026-12-03')
  assert.deepEqual(filters.keywords, ['blues'])
  assert.equal(filters.category, 'Music')
  const rows: AskRow[] = [
    row({ id: 'comedy', title: 'Akmal - Blue Mountains Comedy Festival', date: FRI, category: 'Arts & Culture', description: 'A stand-up show in the mountains.' }),
    row({ id: 'blues', title: 'Blues Night at the Vanguard', date: FRI, time: '20:00', description: 'Slow grooves till late.' }),
  ]
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  assert.deepEqual(results.map((r) => r.id), ['blues'])
})

test('combined genre tags are reachable from the single word a person types', () => {
  assert.ok(tagForms('electronic').includes('Electronic/EDM'))
  assert.ok(tagForms('edm').includes('Electronic/EDM'))
  assert.ok(tagForms('folk').includes('Folk/Acoustic'))
  assert.ok(tagForms('acoustic').includes('Folk/Acoustic'))
  assert.ok(tagForms('hip').includes('Hip Hop'))
  assert.ok(tagForms('world').includes('World Music'))
  // The expansion is Music-only: ordinary food words must not turn into
  // catalogue topics (the topic-word tests pin the same fence).
  assert.equal(tagForms('food').includes('Food Fair'), false)
  assert.equal(tagForms('wine').includes('Wine Tasting'), false)
  assert.equal(isTopicWord('food'), false)
  assert.equal(isTopicWord('wine'), false)
})

test('slash-tag genres parse from natural phrasing and their filed rows lead', () => {
  const electronic = interpretQuery('electronic music on Saturday night', '2026-12-03')
  assert.equal(electronic.subTag, 'Electronic/EDM')
  assert.equal(electronic.category, 'Music')
  assert.deepEqual(electronic.keywords, ['electronic'])
  const acoustic = interpretQuery('acoustic music on Sunday', '2026-12-03')
  assert.equal(acoustic.subTag, 'Folk/Acoustic')
  assert.deepEqual(acoustic.keywords, ['acoustic'])

  const rows: AskRow[] = [
    row({ id: 'prose', title: 'Warehouse Party', date: '2026-12-05', time: '21:00', description: 'Electronic beats and lasers all night.' }),
    row({ id: 'filed', title: 'LF SYSTEM', date: '2026-12-05', time: '22:00', subTags: ['Electronic/EDM'], description: 'Two rooms, all night.' }),
  ]
  const results = rankAskRows(rows, { ...electronic, city: 'Sydney' }, 50)
  assert.deepEqual(results.map((r) => r.id), ['filed', 'prose'])
})
