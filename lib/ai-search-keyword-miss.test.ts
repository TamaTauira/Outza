import assert from 'node:assert/strict'
import test from 'node:test'
import { interpretQuery } from './ai-search-parse'
import { keywordMiss, type AskRow } from './ai-search-rank'

// P5 (audit H12, copy part): the Ask fidelity line may name a keyword
// only when that keyword matched NOTHING in the rows being shown —
// the ranker's own whole-word/tag test decides what "matched" means.
// A false "No jazz in …" over results whose prose does say jazz would
// be worse than silence, so every near case must stay null.

const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
  time: '19:00', venueName: 'Somewhere', suburb: 'CBD', city: 'Sydney', category: 'Music', subTags: [],
  isFree: false, price: '$25', priceMin: 25, description: '',
  ...over,
})
const FRI = '2026-12-04'
const genericNight: AskRow[] = [
  row({ id: 'a', title: 'Friday Night Live', date: FRI, description: 'Covers and classics all night.' }),
  row({ id: 'b', title: 'Rooftop Sessions', date: FRI, time: '20:00', description: 'DJs until late.' }),
]

test('a keyword that matched nothing in the shown rows is named', () => {
  const filters = interpretQuery('live jazz on Friday night', '2026-12-03')
  assert.equal(keywordMiss(genericNight, filters), 'jazz')
})

test('a prose mention is a match: the line stays silent', () => {
  const filters = interpretQuery('live jazz on Friday night', '2026-12-03')
  const rows = [row({ id: 'prose', title: 'Dink Live at the Eveleigh Hotel', date: FRI, description: 'A guitar pop night with jazz and funk influences.' })]
  assert.equal(keywordMiss(rows, filters), null)
})

test('a row filed under the genre tag is a match: the line stays silent', () => {
  const filters = interpretQuery('live jazz on Friday night', '2026-12-03')
  const rows = [row({ id: 'filed', title: 'Zela Margossian Quintet', date: FRI, subTags: ['Jazz'], description: 'A quintet performance across the lawn.' })]
  assert.equal(keywordMiss(rows, filters), null)
})

test('rows filed under the keyword’s own category are matches: the line stays silent', () => {
  // A Wellness listing need not repeat the word "wellness" to be about
  // wellness (the reading broadenedRowQualifies gives category words).
  const rows = [
    row({ id: 'bath', title: 'Sound Bath & Breathwork', date: FRI, category: 'Wellness', description: 'An evening of guided breathing.' }),
    row({ id: 'yoga', title: 'Sunrise Yoga in the Park', date: FRI, category: 'Wellness', description: 'Mats provided, all levels.' }),
  ]
  assert.equal(keywordMiss(rows, { keywords: ['wellness'], lgbtiq: false }), null)
  // Control: the same listings under another category do not cover the word.
  const other = rows.map((r) => ({ ...r, category: 'Community' }))
  assert.equal(keywordMiss(other, { keywords: ['wellness'], lgbtiq: false }), 'wellness')
})

test('a partial answer stays silent: one supplied word matched, the other did not', () => {
  const rows = [row({ id: 'vinyl', title: 'Vinyl Nights', date: FRI, description: 'Crates and turntables.' })]
  assert.equal(keywordMiss(rows, { keywords: ['jazz', 'vinyl'], lgbtiq: false }), null)
})

test('with several missed topic words, the first is named, in the person’s casing', () => {
  assert.equal(keywordMiss(genericNight, { keywords: ['Jazz', 'opera'], lgbtiq: false }), 'Jazz')
})

test('a junk word is never named, even when it matched nothing', () => {
  assert.equal(keywordMiss(genericNight, { keywords: ['asdf'], lgbtiq: false }), null)
})

test('a non-topic content word is never named', () => {
  assert.equal(keywordMiss(genericNight, { keywords: ['lunch'], lgbtiq: false }), null)
})

test('an LGBTI term is never a candidate', () => {
  assert.equal(keywordMiss(genericNight, { keywords: ['queer'], lgbtiq: true }), null)
})

test('no keywords, no line; no rows, no line', () => {
  assert.equal(keywordMiss(genericNight, { keywords: [], lgbtiq: false }), null)
  const filters = interpretQuery('live jazz on Friday night', '2026-12-03')
  assert.equal(keywordMiss([], filters), null)
})
