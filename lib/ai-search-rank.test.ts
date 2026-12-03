import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { interpretQuery } from './ai-search-parse'
import { broadenedRowQualifies, isTopicWord, rankAskRows, relaxedKeywords, rowMatchesWords, tagForms, type AskRow } from './ai-search-rank'
import { SANS_BOLD_UPPER, styleLetters } from './search-fold'

const FRIDAY = '2026-10-30'
const markets = JSON.parse(readFileSync(new URL('./ai-search-weekend-markets.json', import.meta.url), 'utf8')) as AskRow[]

const decoys: AskRow[] = [
  { id: 'picnic-community', title: 'Picnic Under the Bridge', date: '2026-10-31', time: '10:00', venueName: 'Dawes Point', suburb: 'Dawes Point', city: 'Sydney', category: 'Community', subTags: ['Markets'], isFree: true, price: 'Free', priceMin: 0, description: 'A community market picnic under the bridge.' },
  { id: 'lion', title: 'Disney Presents The Lion King (Australia)', date: '2026-10-31', time: '13:00', venueName: 'Capitol Theatre', venueAddress: '13 Campbell St, Haymarket NSW 2000', suburb: 'Haymarket', city: 'Sydney', category: 'Arts & Culture', subTags: ['Theatre'], isFree: false, price: '$89', priceMin: 89 },
  { id: 'kungfu', title: 'Kids kung fu classes', date: '2026-10-31', time: '09:00', venueName: 'Community Hall', venueAddress: 'Haymarket NSW', suburb: 'Haymarket', city: 'Sydney', category: 'Sports', subTags: [], isFree: true, price: 'Free', priceMin: 0 },
  { id: 'picnic-arts', title: 'Picnic Under the Bridge', date: '2026-10-30', time: '10:00', venueName: 'Dawes Point', suburb: 'Dawes Point', city: 'Sydney', category: 'Arts & Culture', subTags: [], isFree: true, price: 'Free', priceMin: 0 },
  { id: 'boat', title: 'Girls Only Halloween Boat Party', date: '2026-10-30', time: '19:00', venueName: 'Darling Harbour', suburb: 'Darling Harbour', city: 'Sydney', category: 'Nightlife', subTags: ['Party'], isFree: false, price: '$40', priceMin: 40, description: 'Trivia, wine, beer and drag on the harbour.' },
  { id: 'yoga', title: 'Rooftop Yoga', date: '2026-10-31', time: '08:00', venueName: 'Rooftop', suburb: 'CBD', city: 'Melbourne', category: 'Wellness', subTags: ['Yoga'], isFree: true, price: '$25', priceMin: 25 },
  { id: 'hardcore', title: 'A Very Hardcore Halloween', date: '2026-10-31', time: '21:00', venueName: 'The Triffid', suburb: 'Newstead', city: 'Brisbane', category: 'Music', subTags: [], isFree: true, price: '$30', priceMin: 30 },
  { id: 'drag-race', title: 'Drag Racing at Sydney Dragway', date: '2026-10-30', time: '18:00', venueName: 'Sydney Dragway', suburb: 'Eastern Creek', city: 'Sydney', category: 'Sports', subTags: ['Motorsport'], isFree: false, price: '$20', priceMin: 20, description: 'Run club members get a discount.' },
  { id: 'film', title: 'Harbour Film Festival', date: '2026-10-31', time: '18:00', venueName: 'Dendy', suburb: 'Newtown', city: 'Sydney', category: 'Arts & Culture', subTags: ['Film'], isFree: false, price: '$18', priceMin: 18, description: 'A theatre-style screening weekend.' },
  { id: 'play', title: 'Bell Shakespeare Theatre', date: '2026-10-31', time: '19:30', venueName: 'Sydney Opera House', suburb: 'Circular Quay', city: 'Sydney', category: 'Arts & Culture', subTags: ['Theatre'], isFree: false, price: '$49', priceMin: 49 },
  { id: 'quiz', title: 'Pub Quiz at the Local', date: '2026-10-30', time: '19:00', venueName: 'The Local', suburb: 'Newtown', city: 'Sydney', category: 'Nightlife', subTags: [], isFree: true, price: 'Free', priceMin: 0 },
  { id: 'run', title: 'Sunrise Run Club', date: '2026-10-30', time: '06:30', venueName: 'Centennial Park', suburb: 'Paddington', city: 'Sydney', category: 'Sports', subTags: ['Running'], isFree: true, price: 'Free', priceMin: 0 },
  { id: 'wine', title: 'Wine Tasting Under the Stars', date: '2026-10-30', time: '18:00', venueName: 'The Cellar', suburb: 'Surry Hills', city: 'Sydney', category: 'Food & Drink', subTags: ['Wine Tasting'], isFree: false, price: '$35', priceMin: 35 },
  { id: 'opera', title: 'La Traviata', date: '2026-11-01', time: '19:30', venueName: 'Sydney Opera House', suburb: 'Circular Quay', city: 'Sydney', category: 'Arts & Culture', subTags: ['Opera'], isFree: false, price: '$80', priceMin: 80 },
  { id: 'show', title: 'Modern Art Exhibition', date: '2026-11-02', time: '10:00', venueName: 'Art Gallery of NSW', suburb: 'CBD', city: 'Sydney', category: 'Arts & Culture', subTags: ['Exhibition'], isFree: true, price: 'Free', priceMin: 0 },
  { id: 'hop', title: 'Hip Hop Night', date: '2026-11-01', time: '21:00', venueName: 'Oxford Art Factory', suburb: 'Darlinghurst', city: 'Sydney', category: 'Music', subTags: ['Hip Hop'], isFree: false, price: '$25', priceMin: 25 },
  { id: 'food', title: 'Melbourne Food Festival', date: '2026-11-08', time: '11:00', venueName: 'Federation Square', suburb: 'CBD', city: 'Melbourne', category: 'Food & Drink', subTags: ['Food Fair'], isFree: false, price: '$15', priceMin: 15 },
]

const pool = [...markets, ...decoys]

function ask(q: string, city = '') {
  const filters = interpretQuery(q, FRIDAY)
  return rankAskRows(pool, { ...filters, city: filters.city || city })
}

test('Markets this weekend in Sydney returns the Sydney markets, not Picnic Under the Bridge', () => {
  const sydney = new Set(markets.filter((row) => row.city === 'Sydney').map((row) => row.title))
  const results = rankAskRows(pool, { ...interpretQuery('Markets this weekend', FRIDAY), city: 'Sydney' }, 50)
  assert.ok(results.length >= sydney.size)
  for (const title of sydney) assert.ok(results.some((row) => row.title === title), title)
  assert.equal(results.some((row) => row.title === 'Picnic Under the Bridge'), false)
  assert.equal(results.some((row) => row.id === 'lion' || row.id === 'kungfu'), false)
  const bondi = results.find((row) => row.title === 'Bondi Farmers Market')
  assert.equal(bondi?.category, 'Food & Drink')
  const rocks = results.find((row) => row.title === 'The Rocks Markets')
  assert.equal(rocks?.category, 'Arts & Culture')
})

test('named markets, suburbs, typos and topic queries stay on the matching titles', () => {
  assert.ok(ask('glebe markets', 'Sydney').every((row) => row.title === 'Glebe Markets'))
  assert.ok(ask('glebe markets', 'Sydney').length >= 1)
  assert.ok(ask('Queen Victoria Market').every((row) => row.title === 'Queen Victoria Market'))
  assert.ok(ask('the rocks markets', 'Sydney').every((row) => row.title === 'The Rocks Markets'))
  assert.ok(ask('markets in Bondi this weekend', 'Sydney').some((row) => row.title === 'Bondi Farmers Market'))
  assert.ok(ask('fremantle markets').some((row) => row.title === 'Fremantle Markets'))
  assert.ok(ask('markts', 'Sydney').some((row) => /market/i.test(row.title)))
  assert.equal(ask('markts', 'Sydney').some((row) => row.title === 'Picnic Under the Bridge'), false)
  assert.ok(ask('bazaar', 'Sydney').some((row) => /market/i.test(row.title)))
  assert.ok(ask('makers market', 'Sydney').some((row) => /market/i.test(row.title)))
  assert.equal(ask('makers market', 'Sydney').some((row) => row.title === 'Picnic Under the Bridge'), false)

  const trivia = ask('trivia tonight', 'Sydney')
  assert.ok(trivia.some((row) => row.id === 'boat'))
  assert.equal(trivia[0]?.id, 'boat')
  assert.equal(trivia.some((row) => row.id === 'quiz'), false)

  const quiz = ask('pub quiz', 'Sydney')
  assert.deepEqual(quiz.map((row) => row.id), ['quiz'])

  const run = ask('run club', 'Sydney')
  assert.deepEqual(run.map((row) => row.id), ['run'])

  const wine = ask('wine tonight', 'Sydney')
  assert.deepEqual(wine.map((row) => row.id), ['wine'])

  const theatre = ask('theatre this weekend', 'Sydney')
  assert.deepEqual(theatre.map((row) => row.id), ['play', 'lion'])

  assert.ok(ask('opera', 'Sydney').some((row) => row.id === 'opera'))
  assert.ok(ask('hip hop', 'Sydney').some((row) => row.id === 'hop'))
  assert.ok(ask('art exhibition', 'Sydney').some((row) => row.id === 'show'))
  assert.ok(ask('food festival').some((row) => row.id === 'food'))
  assert.deepEqual(ask('comdey', 'Sydney').map((row) => row.id), [])
})

test('Gay 2027 in Sydney returns BIG GAY BLOCK PARTY and does not invent a listing', () => {
  const blockTitle = styleLetters('BIG GAY BLOCK PARTY', SANS_BOLD_UPPER)
  assert.equal(blockTitle, '𝗕𝗜𝗚 𝗚𝗔𝗬 𝗕𝗟𝗢𝗖𝗞 𝗣𝗔𝗥𝗧𝗬')
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '21:00', venueName: 'Somewhere', suburb: 'CBD', city: 'Sydney', category: 'Music', subTags: [],
    isFree: false, price: '$20', priceMin: 20, isLGBTI: false, description: '',
    ...over,
  })
  const pool: AskRow[] = [
    row({
      id: 'big-gay-block-party', title: blockTitle, date: '2027-03-06', time: '21:00',
      venueName: 'ivy', venueAddress: '320-330 George St, Sydney, NSW 2000', suburb: 'CBD',
      category: 'Music', subTags: ['Dance'], price: '$99 – $169', priceMin: 99,
      description: '', isLGBTI: false,
    }),
    row({ id: 'ascii-gay', title: 'Big Gay Dance', date: '2027-08-14', time: '22:00' }),
    row({ id: 'december', title: 'New Year Gay Dance', date: '2027-12-31', time: '22:00' }),
    row({ id: 'gaylard', title: 'Jack Gatto & Charlie Gaylard ELVIS - LIVE IN CONCERT', date: '2027-02-12', time: '20:00', category: 'Music' }),
    row({ id: 'drag-race', title: 'Drag Racing at Sydney Dragway', date: '2027-04-04', time: '18:00', category: 'Sports', subTags: ['Motorsport'], description: 'Run club members get a discount.' }),
    row({ id: 'pride', title: 'Sydney Pride Parade', date: '2027-03-01', time: '12:00', isLGBTI: true, category: 'Community' }),
    row({ id: 'flag-only', title: 'Harbour Lights', date: '2027-05-01', time: '19:00', isLGBTI: true, description: 'A harbour party.' }),
    row({ id: 'desc-only', title: 'Harbour Dance', date: '2027-04-02', time: '22:00', description: 'A queer community night.' }),
    row({ id: 'plain', title: 'Jazz at the basin', date: '2027-06-01', time: '20:00', description: 'A normal gig.' }),
    row({ id: 'melbourne', title: 'Big Gay Dance Melbourne', date: '2027-03-06', city: 'Melbourne' }),
    row({ id: 'before', title: 'Big Gay Picnic', date: '2026-12-31' }),
    row({ id: 'after', title: 'Big Gay Brunch', date: '2028-01-01' }),
  ]

  const filters = interpretQuery('Gay 2027', '2026-11-03')
  const results = rankAskRows(pool, { ...filters, city: 'Sydney' })
  assert.equal(results[0]?.id, 'big-gay-block-party')
  for (const id of ['ascii-gay', 'december', 'pride', 'flag-only', 'desc-only']) {
    assert.ok(results.some((row) => row.id === id), id)
  }
  for (const id of ['gaylard', 'drag-race', 'plain', 'melbourne', 'before', 'after']) {
    assert.equal(results.some((row) => row.id === id), false, id)
  }
  const block = results.find((row) => row.id === 'big-gay-block-party')
  const flag = results.find((row) => row.id === 'flag-only')
  assert.ok(block && flag && results.indexOf(block) < results.indexOf(flag))

  for (const word of ['queer', 'lgbt', 'pride', 'lgbtiq']) {
    const found = rankAskRows(pool, { ...interpretQuery(`${word} 2027`, '2026-11-03'), city: 'Sydney' })
    assert.ok(found.some((row) => row.id === 'big-gay-block-party'), word)
    assert.equal(found.some((row) => row.id === 'plain'), false, word)
    assert.equal(found.some((row) => row.id === 'drag-race'), false, word)
  }

  const prideFirst = rankAskRows(pool, { ...interpretQuery('pride 2027', '2026-11-03'), city: 'Sydney' })
  assert.equal(prideFirst[0]?.id, 'pride')
})

test('topic words are the catalogue’s own words, not a sentence’s other nouns', () => {
  for (const word of ['market', 'markets', 'yoga', 'classical', 'comedy', 'festival', 'workshop', 'movie', 'movies']) {
    assert.equal(isTopicWord(word), true, word)
  }
  for (const word of ['lunch', 'dinner', 'food', 'wine', 'class', 'basket', 'truck', 'asdfgh']) {
    assert.equal(isTopicWord(word), false, word)
  }
})

test('the owner’s markets sentence ranks markets first in the broadened pool', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '10:00', venueName: 'Somewhere', suburb: 'CBD', city: 'Sydney', category: 'Community', subTags: [],
    isFree: false, price: '$20', priceMin: 20, description: '',
    ...over,
  })
  const rows: AskRow[] = [
    row({ id: 'market', title: 'Carriageworks Farmers Market', date: '2026-12-05', time: '08:00', venueName: 'Carriageworks', suburb: 'Eveleigh', category: 'Food & Drink', subTags: ['Market'], isFree: true, price: 'Free', priceMin: 0 }),
    row({ id: 'cruise', title: 'Sydney Harbour Seafood & Carvery Lunch Cruise', date: '2026-12-05', time: '12:30', venueName: 'King Street Wharf', category: 'Food & Drink', description: 'A two-hour lunch cruise on the harbour.' }),
    row({ id: 'course', title: 'Digital Marketing for Small Business', date: '2026-12-05', time: '09:00', venueName: 'TAFE', suburb: 'Ultimo', category: 'Business', subTags: ['Course'], description: 'A full-day marketing course. Lunch is provided, then hands-on exercises.', price: '$120', priceMin: 120 }),
  ]
  const filters = interpretQuery('markets on saturday, followed by lunch near the market', '2026-12-01')
  assert.deepEqual(filters.keywords, ['market', 'lunch'])
  // The strict pass is held to the whole-word test: "Marketing" is not
  // "market", so the course never satisfies the AND.
  assert.equal(rowMatchesWords(rows[2], filters.keywords), false)
  assert.equal(rowMatchesWords(rows[0], ['market']), true)
  // In the broadened (OR) pool all three are partials; the topic word
  // and its tag carry the market home above the lunch-only rows.
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  assert.deepEqual(results.map((r) => r.id), ['market', 'cruise', 'course'])
})

test('a yoga ask broadened past "classes" still leads with yoga', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '10:00', venueName: 'St Helen’s Community Centre', suburb: 'Glebe', city: 'Sydney', category: 'Wellness', subTags: [],
    isFree: false, price: '$20', priceMin: 20, description: '',
    ...over,
  })
  const rows: AskRow[] = [
    row({ id: 'ballet', title: 'Ballet Classes for Beginners', date: '2026-12-05', category: 'Arts & Culture', description: 'A weekly class for all levels.' }),
    row({ id: 'yoga', title: 'Yoga at St Helen’s', date: '2026-12-05', time: '09:00', subTags: ['Yoga'], description: 'Morning yoga by the harbour.' }),
  ]
  const filters = interpretQuery('yoga classes near Glebe', '2026-12-01')
  assert.deepEqual(filters.keywords, ['yoga', 'class'])
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  assert.deepEqual(results.map((r) => r.id), ['yoga', 'ballet'])
})

test('a film row answers the movie leg of a dinner-and-a-movie ask', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '19:00', venueName: 'Somewhere', suburb: 'CBD', city: 'Sydney', category: 'Food & Drink', subTags: [],
    isFree: false, price: '$40', priceMin: 40, description: '',
    ...over,
  })
  const rows: AskRow[] = [
    row({ id: 'cruise', title: 'Harbour Dinner Cruise', date: '2026-12-05', time: '19:30', description: 'A two-hour dinner cruise on the harbour.' }),
    row({ id: 'film', title: 'Moonlight Cinema in the Park', date: '2026-12-05', time: '20:00', category: 'Arts & Culture', subTags: ['Film'], description: 'An open-air film screening under the stars.' }),
  ]
  const filters = interpretQuery('dinner and a movie on Saturday night', '2026-12-01')
  assert.deepEqual(filters.keywords, ['dinner', 'movie'])
  // The film row matches "movie" only through its Film tag — before the
  // movie→Film form existed it matched nothing at all and the ask was
  // a dinner list with a two-point category nudge as the movie leg's
  // only representation.
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  assert.deepEqual(results.map((r) => r.id), ['film', 'cruise'])
})

test('a tag-only topic match does not outscore two of the person’s words', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '10:00', venueName: 'Somewhere', suburb: 'CBD', city: 'Sydney', category: 'Community', subTags: [],
    isFree: false, price: '$20', priceMin: 20, description: '',
    ...over,
  })
  const rows: AskRow[] = [
    row({ id: 'yoga', title: 'Sunrise Session', date: '2026-12-06', time: '07:00', subTags: ['Yoga'], description: 'A gentle start to the day.' }),
    row({ id: 'feast', title: 'Harbour Cruise', date: '2026-12-05', time: '12:00', description: 'Lunch and dinner included on board.' }),
  ]
  const filters = { keywords: ['yoga', 'lunch', 'dinner'], category: '', subTag: '', dateFrom: '2026-12-01', dateTo: '2026-12-14', city: 'Sydney', suburb: '', isFree: false, lgbtiq: false }
  // Both rows are partials worth two word-units (one topic word vs two
  // generic words), so the earlier day wins. A flat extra boost for the
  // tag hit — the same evidence the units already count — put the
  // tag-only row first.
  const results = rankAskRows(rows, filters, 50)
  assert.deepEqual(results.map((r) => r.id), ['feast', 'yoga'])
})

test('equal market title matches order by start time, tagged or not', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '09:00', venueName: 'Somewhere', suburb: 'CBD', city: 'Sydney', category: 'Community', subTags: [],
    isFree: true, price: 'Free', priceMin: 0, description: '',
    ...over,
  })
  const rows: AskRow[] = [
    row({ id: 'late', title: 'Burwood Spring Market', date: '2026-12-05', time: '10:00', subTags: ['Market'] }),
    row({ id: 'early', title: 'EQ Markets', date: '2026-12-05', time: '08:00' }),
  ]
  const filters = interpretQuery('markets this weekend', '2026-12-01')
  assert.deepEqual(filters.keywords, ['market'])
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  assert.deepEqual(results.map((r) => r.id), ['early', 'late'])
})

test('broadened rows must cover the topic, or a fair share of the words', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '10:00', venueName: 'Somewhere', suburb: 'CBD', city: 'Sydney', category: 'Community', subTags: [],
    isFree: false, price: '$20', priceMin: 20, description: '',
    ...over,
  })
  // A topic sentence: the market row qualifies, the lunch-only row does
  // not — it was the filler behind the markets. The topic can be
  // covered by the tag alone, with the word nowhere in the text.
  const market = row({ id: 'm', title: 'Carriageworks Farmers Market', date: '2026-12-05', subTags: ['Market'] })
  const taggedOnly = row({ id: 't', title: 'Spring Fair', date: '2026-12-05', subTags: ['Markets'] })
  const cruise = row({ id: 'c', title: 'Harbour Lunch Cruise', date: '2026-12-05', description: 'Lunch on the harbour.' })
  assert.equal(broadenedRowQualifies(market, ['market', 'lunch'], false), true)
  assert.equal(broadenedRowQualifies(taggedOnly, ['market', 'lunch'], false), true)
  assert.equal(broadenedRowQualifies(cruise, ['market', 'lunch'], false), false)
  // When a topic exists it governs, even over a row matching both of
  // the sentence's other words.
  const feast = row({ id: 'f', title: 'Harbour Cruise', date: '2026-12-05', description: 'Lunch and dinner included.' })
  assert.equal(broadenedRowQualifies(feast, ['market', 'lunch', 'dinner'], false), false)
  // A category name is a topic word too, and a row filed under that
  // category covers it without repeating the word; a row in another
  // category matching only the generic word does not.
  const spa = row({ id: 's', title: 'Spa Day Retreat', date: '2026-12-05', category: 'Wellness', description: 'A relaxation day.' })
  const hall = row({ id: 'h', title: 'Community Hall Social', date: '2026-12-05', description: 'A relaxation morning.' })
  assert.equal(broadenedRowQualifies(spa, ['wellness', 'relaxation'], false), true)
  assert.equal(broadenedRowQualifies(hall, ['wellness', 'relaxation'], false), false)
  // No topic word in the sentence: a fair share — half the words,
  // rounded up. One word of two is a near-miss (food-only and
  // wine-only rows both answer "food and wine"); one word of three is
  // a coincidence ("weaving" in an unrelated description is how a
  // nonsense ask came back with arts listings under a near-miss note).
  const streetFood = row({ id: 'sf', title: 'Street Food Night', date: '2026-12-05' })
  assert.equal(broadenedRowQualifies(streetFood, ['food', 'wine'], false), true)
  const weavingOnly = row({ id: 'w', title: 'Movement Session', date: '2026-12-05', description: 'Weaving stories through movement.' })
  const basketWeaving = row({ id: 'b', title: 'Basket Weaving Workshop', date: '2026-12-05' })
  assert.equal(broadenedRowQualifies(weavingOnly, ['underwater', 'basket', 'weaving'], false), false)
  assert.equal(broadenedRowQualifies(basketWeaving, ['underwater', 'basket', 'weaving'], false), true)
  // The LGBTIQ+ flag admits its rows even when no word matches; without
  // the flag the same row must cover the topic like any other.
  const flagged = row({ id: 'q', title: 'Rooftop Social', date: '2026-12-05', isLGBTI: true })
  assert.equal(broadenedRowQualifies(flagged, ['queer', 'comedy'], true), true)
  assert.equal(broadenedRowQualifies(flagged, ['queer', 'comedy'], false), false)
})

test('relaxedKeywords falls back to the longest topic word, short topics included', () => {
  assert.deepEqual(relaxedKeywords(['nightclub', 'set']), ['nightclub'])
  assert.deepEqual(relaxedKeywords(['classical', 'concert', 'theatre']), ['classical'])
  // "food" and "wine" are four letters each: the old five-letter floor left
  // "food and wine" with no relaxation at all.
  assert.deepEqual(relaxedKeywords(['food', 'wine']), ['food'])
  // A three-letter needle substring-matches half the catalogue, so it never relaxes.
  assert.equal(relaxedKeywords(['gig', 'art']), null)
  assert.equal(relaxedKeywords(['market']), null)
  assert.equal(relaxedKeywords([]), null)
})

test('partial matches rank by how many words hit, behind a full match', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '19:30', venueName: 'Adelaide Town Hall', suburb: 'CBD', city: 'Adelaide', category: 'Music', subTags: [],
    isFree: false, price: '$40', priceMin: 40, description: '',
    ...over,
  })
  const rows: AskRow[] = [
    row({ id: 'symphony', title: 'Adelaide Symphony Orchestra', date: '2026-10-31', description: 'An evening of classical music.', subTags: ['Classical'] }),
    row({ id: 'chamber', title: 'Chamber Concert', date: '2026-10-31', description: 'Classical concert favourites.' }),
    row({ id: 'full', title: 'Classical Concert', date: '2026-10-31', description: 'Classical concerts staged in a theatre setting.' }),
    row({ id: 'rock', title: 'Rock Night', date: '2026-10-31', venueName: 'The Gov', description: 'Loud guitars.' }),
  ]
  const filters = interpretQuery('classical concerts and theatre in Adelaide this weekend', FRIDAY)
  assert.deepEqual(filters.keywords, ['classical', 'concert', 'theatre'])
  const results = rankAskRows(rows, { ...filters, city: 'Adelaide' }, 50)
  // The relaxed pass ("classical" alone) returns symphony and chamber; before,
  // the ranker dropped both for missing a word and the ask came back empty.
  assert.deepEqual(results.map((r) => r.id), ['full', 'chamber', 'symphony'])
})

test('a nightclub-only row surfaces for a nightclub and DJ set ask', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '22:00', venueName: 'Oxford Art Factory', suburb: 'Darlinghurst', city: 'Sydney', category: 'Nightlife', subTags: [],
    isFree: false, price: '$25', priceMin: 25, description: '',
    ...over,
  })
  const rows: AskRow[] = [
    row({ id: 'rpm', title: 'Rpm Arena', date: '2026-10-31', description: 'Hard techno nightclub energy all night.' }),
    row({ id: 'jazz-brunch', title: 'Jazz Brunch', date: '2026-10-31', description: 'Smooth tunes.' }),
  ]
  const filters = interpretQuery('nightclubs and DJ sets in Sydney this weekend', FRIDAY)
  assert.deepEqual(filters.keywords, ['nightclub', 'set'])
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  assert.deepEqual(results.map((r) => r.id), ['rpm'])
})

test('food-only and wine-only rows both answer a food and wine ask', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '11:00', venueName: 'Exhibition Park', suburb: 'Mitchell', city: 'Canberra', category: 'Food & Drink', subTags: [],
    isFree: false, price: '$20', priceMin: 20, description: '',
    ...over,
  })
  const rows: AskRow[] = [
    row({ id: 'harvest', title: 'Harvest Dinner', date: '2026-12-06', description: 'Local food producers dinner.' }),
    row({ id: 'street-food', title: 'Street Food Fair', date: '2026-12-05' }),
    row({ id: 'vineyard', title: 'Vineyard Tour', date: '2026-12-05', description: 'Wine tasting among the vines.' }),
    row({ id: 'books', title: 'Book Fair', date: '2026-12-05', description: 'Second-hand books.' }),
  ]
  const filters = interpretQuery('food and wine in Canberra in December', '2026-10-28')
  assert.deepEqual(filters.keywords, ['food', 'wine'])
  assert.deepEqual(relaxedKeywords(filters.keywords), ['food'])
  const results = rankAskRows(rows, { ...filters, city: 'Canberra' }, 50)
  // No row matches both words, so every match is partial — and none is dropped.
  assert.deepEqual(results.map((r) => r.id), ['street-food', 'vineyard', 'harvest'])
})

test('an inferred subTag boosts a tagged row instead of gating it out', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '19:30', venueName: 'Concert Hall', suburb: 'CBD', city: 'Sydney', category: 'Music', subTags: [],
    isFree: false, price: '$40', priceMin: 40, description: '',
    ...over,
  })
  const rows: AskRow[] = [
    row({ id: 'untagged', title: 'Classical Nights', date: '2026-10-31' }),
    row({ id: 'tagged', title: 'Classical Nights', date: '2026-10-31', subTags: ['Classical'] }),
  ]
  const filters = interpretQuery('classical in Sydney', FRIDAY)
  assert.equal(filters.subTag, 'Classical')
  const results = rankAskRows(rows, { ...filters, city: 'Sydney' }, 50)
  // Both rows answer; the one actually tagged Classical stands first.
  assert.deepEqual(results.map((r) => r.id), ['tagged', 'untagged'])
})

test('free excludes a paid listing even when isFree was set', () => {
  const free = ask('free events this weekend', 'Melbourne')
  assert.equal(free.some((row) => row.id === 'yoga'), false)
  const brisbane = ask('free events this weekend', 'Brisbane')
  assert.equal(brisbane.some((row) => row.id === 'hardcore'), false)
  assert.ok(free.every((row) => row.priceMin == null || row.priceMin <= 0))
})

test('a folded-place ask keeps its own area’s rows and drops the rest of the board', () => {
  const row = (over: Partial<AskRow> & Pick<AskRow, 'id' | 'title' | 'date'>): AskRow => ({
    time: '20:00', venueName: 'The Pub', suburb: 'CBD', city: 'Sydney', category: 'Music', subTags: [],
    isFree: false, price: '$20', priceMin: 20, description: '',
    ...over,
  })

  // Newcastle files under its own city name on the Sydney board, and its
  // suburbs (Hamilton, Maitland) never have to say "Newcastle". Before the
  // ranker was widened, its city-equality and place-name blob tests dropped
  // every one of these rows after the SQL had deliberately fetched them.
  const newcastle = interpretQuery('gigs in Newcastle', '2026-11-28')
  assert.equal(newcastle.city, 'Sydney')
  assert.equal(newcastle.suburb, 'Newcastle')
  const hunterRows: AskRow[] = [
    row({ id: 'hamilton-gig', title: 'Gig Night', date: '2026-12-05', city: 'Newcastle', suburb: 'Hamilton', venueName: 'Hamilton Station Hotel' }),
    row({ id: 'maitland-gig', title: 'Gig Night', date: '2026-12-05', suburb: 'Maitland', venueName: 'The Grand Junction' }),
    row({ id: 'newtown-gig', title: 'Gig Night', date: '2026-12-05', suburb: 'Newtown', venueName: 'The Vanguard' }),
    row({ id: 'melbourne-gig', title: 'Gig Night', date: '2026-12-05', city: 'Melbourne', suburb: 'Fitzroy' }),
  ]
  const hunter = rankAskRows(hunterRows, { ...newcastle, city: 'Sydney' }, 50)
  assert.deepEqual(hunter.map((r) => r.id).sort(), ['hamilton-gig', 'maitland-gig'])

  // Wollongong's rows file under Sydney, so only the suburb arm can save
  // them: a Dapto listing's text never says "Wollongong".
  const gong = interpretQuery('gigs in Wollongong', '2026-11-28')
  assert.equal(gong.city, 'Sydney')
  assert.equal(gong.suburb, 'Wollongong')
  const illawarraRows: AskRow[] = [
    row({ id: 'dapto-gig', title: 'Gig Night', date: '2026-12-05', suburb: 'Dapto', venueName: 'Dapto Leagues Club' }),
    row({ id: 'kiama-gig', title: 'Gig Night', date: '2026-12-05', suburb: 'Kiama', venueName: 'The Pavilion' }),
    row({ id: 'surry-gig', title: 'Gig Night', date: '2026-12-05', suburb: 'Surry Hills', venueName: 'The Clock' }),
  ]
  const illawarra = rankAskRows(illawarraRows, { ...gong, city: 'Sydney' }, 50)
  assert.deepEqual(illawarra.map((r) => r.id).sort(), ['dapto-gig', 'kiama-gig'])

  // An ordinary suburb focus keeps the old text test: a venue named for
  // the suburb still counts, even when the listing sits in another suburb.
  const bondi = interpretQuery('gigs in Bondi', '2026-11-28')
  assert.equal(bondi.suburb, 'Bondi')
  const bondiRows: AskRow[] = [
    row({ id: 'bondi-venue', title: 'Gig Night', date: '2026-12-05', suburb: 'Paddington', venueName: 'Bondi Hotel' }),
    row({ id: 'surry-gig-2', title: 'Gig Night', date: '2026-12-05', suburb: 'Surry Hills', venueName: 'The Clock' }),
  ]
  const bondiResults = rankAskRows(bondiRows, { ...bondi, city: 'Sydney' }, 50)
  assert.deepEqual(bondiResults.map((r) => r.id), ['bondi-venue'])
})

test('FB3: tagForms reaches the combined catalogue tags from one typed side', () => {
  assert.ok(tagForms('electronic').includes('Electronic/EDM'))
  assert.ok(tagForms('edm').includes('Electronic/EDM'))
  assert.ok(tagForms('folk').includes('Folk/Acoustic'))
  assert.ok(tagForms('acoustic').includes('Folk/Acoustic'))
  assert.ok(tagForms('hip').includes('Hip Hop'))
  assert.ok(tagForms('world').includes('World Music'))
  // A word that is no tag's component gains no combined tag.
  assert.equal(tagForms('enmore').some((form) => form.includes('/') || form.includes(' ')), false)
  // Descriptive two-word tags outside Music are not genres: ordinary words
  // keep their plain forms, so "food" and "wine" stay non-topics.
  assert.equal(tagForms('food').includes('Food Fair'), false)
  assert.equal(tagForms('wine').includes('Wine Tasting'), false)
  assert.equal(isTopicWord('food'), false)
  assert.equal(isTopicWord('wine'), false)
  // Blues is not a plural: no "blue" form is ever offered.
  assert.equal(tagForms('blues').includes('blue'), false)
  assert.equal(tagForms('blues').includes('Blue'), false)
})

test('FB3: a combined-tag filing satisfies its genre keyword on its own', () => {
  const folkRow: AskRow = { id: 'folk', title: 'Sunday Session', date: '2026-11-01', time: '15:00', venueName: 'The Hall', suburb: 'Newtown', city: 'Sydney', category: 'Music', subTags: ['Folk/Acoustic'], isFree: false, price: '$20', priceMin: 20, description: 'Live tunes all afternoon.' }
  assert.equal(rowMatchesWords(folkRow, ['acoustic']), true)
  assert.equal(rowMatchesWords(folkRow, ['folk']), true)
  const edmRow: AskRow = { ...folkRow, id: 'edm', subTags: ['Electronic/EDM'] }
  assert.equal(rowMatchesWords(edmRow, ['electronic']), true)
})

test('FB3: blues matches blues, never blue', () => {
  const blueRow: AskRow = { id: 'blue', title: 'Blue Mountains Comedy Night', date: '2026-10-30', time: '19:30', venueName: 'The Hall', suburb: 'Katoomba', city: 'Sydney', category: 'Arts & Culture', subTags: ['Comedy'], isFree: false, price: '$30', priceMin: 30, description: 'Stand-up in the mountains.' }
  assert.equal(rowMatchesWords(blueRow, ['blues']), false)
  const bluesRow: AskRow = { ...blueRow, id: 'blues', title: 'Trio Night', category: 'Music', subTags: [], description: 'An evening of jazz & blues favourites.' }
  assert.equal(rowMatchesWords(bluesRow, ['blues']), true)
})

test('FB3: the audit query returns its keyword matches, not the broader category', () => {
  const filters = interpretQuery('live jazz on Friday night', FRIDAY)
  const generic: AskRow = { id: 'generic-rock', title: 'Rock Night', date: '2026-10-30', time: '20:00', venueName: 'The Hall', suburb: 'Newtown', city: 'Sydney', category: 'Music', subTags: ['Rock'], isFree: false, price: '$25', priceMin: 25, description: 'Guitar bands all night.' }
  const tagged: AskRow = { id: 'jazz-tagged', title: 'The Trio', date: '2026-10-30', time: '19:00', venueName: 'The Basement', suburb: 'CBD', city: 'Sydney', category: 'Music', subTags: ['Jazz'], isFree: false, price: '$25', priceMin: 25, description: 'Standards and originals.' }
  const titled: AskRow = { id: 'jazz-titled', title: 'Jazz at the Basement', date: '2026-10-30', time: '19:30', venueName: 'The Basement', suburb: 'CBD', city: 'Sydney', category: 'Music', subTags: [], isFree: false, price: '$25', priceMin: 25, description: 'Standards and originals.' }
  const byTag = rankAskRows([generic, tagged], { ...filters, city: 'Sydney' }, 8)
  assert.deepEqual(byTag.map((row) => row.id), ['jazz-tagged'])
  const byTitle = rankAskRows([generic, titled], { ...filters, city: 'Sydney' }, 8)
  assert.deepEqual(byTitle.map((row) => row.id), ['jazz-titled'])
})
