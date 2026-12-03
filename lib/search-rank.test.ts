import assert from 'node:assert/strict'
import test from 'node:test'
import { classifySearchEvent, rankSearchEvents, searchMatchWords, type SearchMatchEvent } from './search-rank'

const row = (over: Partial<SearchMatchEvent>): SearchMatchEvent => ({
  title: '',
  venueName: '',
  venueAddress: '',
  suburb: '',
  category: '',
  subTags: [],
  ...over,
})

test('the matched words are derived the way the feed derives them', () => {
  assert.deepEqual(searchMatchWords('jazz night'), ['jazz', 'night'])
  assert.deepEqual(searchMatchWords('a jazz'), ['jazz'])
  assert.deepEqual(searchMatchWords(''), [])
})

test('a wordless query (category only) has no loose rows', () => {
  // "live music" parses to the Music category with no keywords left:
  // the category is the whole ask, so nothing in its set is loose.
  assert.equal(classifySearchEvent(row({ title: 'Preschool Christmas Concert', category: 'Music' }), { search: '', category: 'Music' }), 'strong')
})

test('the exact phrase in the title is strong', () => {
  assert.equal(classifySearchEvent(row({ title: 'Live Jazz Night at the Vanguard', category: 'Music' }), { search: 'jazz night', category: 'Music' }), 'strong')
})

test('every word in the row text is strong, tags or not', () => {
  assert.equal(classifySearchEvent(row({ title: 'Harbour Cruise Party', category: 'Nightlife' }), { search: 'harbour cruise', category: '' }), 'strong')
  assert.equal(classifySearchEvent(row({ title: 'Sunset Sessions', venueName: 'Jazz Cellar', category: 'Music' }), { search: 'jazz', category: 'Music' }), 'strong')
})

test('a word carried only by a tag is loose, even inside the asked category', () => {
  // The audit's shape: filed under the Jazz tag, titled something else.
  const ev = row({ title: 'Preschool Christmas Concert', category: 'Music', subTags: ['Jazz'] })
  assert.equal(classifySearchEvent(ev, { search: 'jazz', category: 'Music' }), 'loose')
})

test('the asked category plus some text evidence is strong', () => {
  const ev = row({ title: 'Jazz Brunch', category: 'Music', subTags: ['Night'] })
  assert.equal(classifySearchEvent(ev, { search: 'jazz night', category: 'Music' }), 'strong')
})

test('one word text-matched and one tag-only, with no category, is loose', () => {
  const ev = row({ title: 'Rooftop Cinema', category: 'Arts & Culture', subTags: ['Sunset'] })
  assert.equal(classifySearchEvent(ev, { search: 'rooftop sunset', category: '' }), 'loose')
})

test('ranking is a stable partition: strong first, feed order kept inside each class', () => {
  const a = row({ title: 'Jazz at One', category: 'Music' })
  const b = row({ title: 'Tagged One', category: 'Music', subTags: ['Jazz'] })
  const c = row({ title: 'Jazz at Two', category: 'Music' })
  const d = row({ title: 'Tagged Two', category: 'Music', subTags: ['Jazz'] })
  const { ranked, looseStart, looseTag } = rankSearchEvents([b, a, d, c], { search: 'jazz', category: 'Music' })
  assert.deepEqual(ranked, [a, c, b, d])
  assert.equal(looseStart, 2)
  assert.equal(looseTag, 'Jazz')
})

test('the loose label names the tag that carried most of the loose rows', () => {
  const jazz = row({ title: 'One', subTags: ['Jazz'] })
  const jazz2 = row({ title: 'Two', subTags: ['Jazz', 'Live'] })
  const live = row({ title: 'Three', subTags: ['Live'] })
  const strong = row({ title: 'Jazz Live Sessions', subTags: [] })
  const { looseTag } = rankSearchEvents([jazz, strong, live, jazz2], { search: 'jazz live', category: '' })
  assert.equal(looseTag, 'Jazz')
})

test('no labelled group when the set is all strong or all loose', () => {
  const strong = row({ title: 'Jazz Night', category: 'Music' })
  const loose = row({ title: 'Other', category: 'Music', subTags: ['Jazz'] })
  assert.equal(rankSearchEvents([strong], { search: 'jazz', category: 'Music' }).looseStart, null)
  const allLoose = rankSearchEvents([loose], { search: 'jazz', category: 'Music' })
  assert.equal(allLoose.looseStart, null)
  assert.deepEqual(allLoose.ranked, [loose])
})
