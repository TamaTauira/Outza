import assert from 'node:assert/strict'
import { test } from 'node:test'
import { interpretQuery, keywordFreeFallbackAllowed } from './ai-search-parse'

const TODAY = '2026-10-28'

test('explicit years are not replaced by the default two-week window', () => {
  const year = interpretQuery('upcoming top music artists in Sydney in 2027', TODAY, {
    dateFrom: TODAY, dateTo: '2026-11-11', category: 'Music', keywords: ['upcoming', '2027', 'sydney'],
  })
  assert.equal(year.dateFrom, '2027-01-01')
  assert.equal(year.dateTo, '2027-12-31')
  assert.equal(year.city, 'Sydney')
  assert.equal(year.category, 'Music')
  assert.equal(year.keywords.includes('upcoming'), false)

  const month = interpretQuery('in January 2027', TODAY)
  assert.equal(month.dateFrom, '2027-01-01')
  assert.equal(month.dateTo, '2027-01-31')

  const sydney = interpretQuery('Sydney music 2027', TODAY)
  assert.equal(sydney.dateFrom, '2027-01-01')
  assert.equal(sydney.dateTo, '2027-12-31')
  assert.equal(sydney.city, 'Sydney')
  assert.equal(sydney.category, 'Music')

  const label = (key: string) => {
    const d = new Date(`${key}T00:00:00Z`)
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    return `${days[d.getUTCDay()]}, ${d.getUTCDate()} ${months[d.getUTCMonth()]} ${key.slice(0, 4)}`
  }
  const chip = `${label(year.dateFrom)} – ${label(year.dateTo)}`
  assert.match(chip, /1 Jan 2027/)
  assert.match(chip, /31 Dec 2027/)
})

const FRIDAY = '2026-10-30'

test('markets stay a keyword and are not a hard Community filter', () => {
  const markets = interpretQuery('Markets this weekend', FRIDAY)
  assert.equal(markets.dateFrom, '2026-10-30')
  assert.equal(markets.dateTo, '2026-11-01')
  assert.equal(markets.category, '')
  assert.equal(markets.subTag, '')
  assert.equal(markets.categoryStrict, false)
  assert.deepEqual(markets.keywords, ['market'])
  assert.equal(markets.keywords.includes('weekend'), false)

  const glebe = interpretQuery('glebe markets', FRIDAY)
  assert.equal(glebe.suburb, 'Glebe')
  assert.deepEqual(glebe.keywords, ['market'])

  const qvm = interpretQuery('Queen Victoria Market', FRIDAY)
  assert.deepEqual(qvm.keywords, ['queen', 'victoria', 'market'])

  const bondi = interpretQuery('markets in Bondi this weekend', FRIDAY)
  assert.equal(bondi.suburb, 'Bondi')
  assert.equal(bondi.dateFrom, '2026-10-30')
  assert.deepEqual(bondi.keywords, ['market'])

  const rocks = interpretQuery('the rocks markets', FRIDAY)
  assert.equal(rocks.category, '')
  assert.equal(rocks.suburb, 'The Rocks')
  assert.deepEqual(rocks.keywords, ['market'])

  const fremantle = interpretQuery('fremantle markets', FRIDAY)
  assert.equal(fremantle.city, 'Perth')
  assert.equal(fremantle.suburb, 'Fremantle')
  assert.deepEqual(fremantle.keywords, ['market'])
})

test('dates use the Sydney calendar and do not leak into keywords', () => {
  const nextWeekend = interpretQuery('next weekend', FRIDAY)
  assert.equal(nextWeekend.dateFrom, '2026-11-06')
  assert.equal(nextWeekend.dateTo, '2026-11-08')
  assert.equal(nextWeekend.keywords.includes('next'), false)
  assert.equal(nextWeekend.keywords.includes('weekend'), false)

  const nextWeek = interpretQuery('next week', FRIDAY)
  assert.equal(nextWeek.dateFrom, '2026-11-02')
  assert.equal(nextWeek.dateTo, '2026-11-08')
  assert.deepEqual(nextWeek.keywords, [])

  const saturday = interpretQuery('on Saturday', FRIDAY)
  assert.equal(saturday.dateFrom, '2026-10-31')
  assert.equal(saturday.dateTo, '2026-10-31')
  assert.deepEqual(saturday.keywords, [])

  const sundayNight = interpretQuery('sunday night', FRIDAY)
  assert.equal(sundayNight.dateFrom, '2026-11-01')
  assert.equal(sundayNight.timeOfDay, 'evening')
  assert.deepEqual(sundayNight.keywords, [])

  const friday = interpretQuery('friday', FRIDAY)
  assert.equal(friday.dateFrom, FRIDAY)
  assert.equal(friday.dateTo, FRIDAY)

  const seventh = interpretQuery('events 7 Nov', FRIDAY)
  assert.equal(seventh.dateFrom, '2026-11-07')
  assert.equal(seventh.dateTo, '2026-11-07')
  assert.deepEqual(seventh.keywords, [])

  const fourteenth = interpretQuery('14 November', FRIDAY)
  assert.equal(fourteenth.dateFrom, '2026-11-14')
  assert.equal(fourteenth.dateTo, '2026-11-14')

  const november = interpretQuery('events in November', FRIDAY)
  assert.equal(november.dateFrom, '2026-11-01')
  assert.equal(november.dateTo, '2026-11-30')

  const month = interpretQuery('this month', FRIDAY)
  assert.equal(month.dateFrom, FRIDAY)
  assert.equal(month.dateTo, '2026-10-31')

  const christmas = interpretQuery('Christmas', FRIDAY)
  assert.equal(christmas.dateFrom, '2026-12-25')
  assert.equal(christmas.dateTo, '2026-12-25')
  assert.deepEqual(christmas.keywords, [])

  const nye = interpretQuery('NYE', FRIDAY)
  assert.equal(nye.dateFrom, '2026-12-31')
  assert.deepEqual(nye.keywords, [])

  const tonight = interpretQuery('trivia tonight', FRIDAY)
  assert.equal(tonight.dateFrom, FRIDAY)
  assert.equal(tonight.timeOfDay, 'evening')
  assert.deepEqual(tonight.keywords, ['trivia'])

  const tomorrow = interpretQuery('markets tomorrow', FRIDAY)
  assert.equal(tomorrow.dateFrom, '2026-10-31')
  assert.deepEqual(tomorrow.keywords, ['market'])
})

test('topic words survive category guesses, and typos fold in', () => {
  const art = interpretQuery('art exhibition', FRIDAY)
  assert.ok(art.keywords.includes('exhibition'))
  assert.ok(art.keywords.includes('art'))
  assert.equal(art.categoryStrict, false)

  const food = interpretQuery('food festival', FRIDAY)
  assert.ok(food.keywords.includes('food'))
  assert.ok(food.keywords.includes('festival'))
  assert.equal(food.category, '')

  const opera = interpretQuery('opera', FRIDAY)
  assert.deepEqual(opera.keywords, ['opera'])
  assert.equal(opera.categoryStrict, false)

  const hop = interpretQuery('hip hop', FRIDAY)
  assert.ok(hop.keywords.includes('hip'))
  assert.ok(hop.keywords.includes('hop'))

  const theatre = interpretQuery('theatre this weekend', FRIDAY)
  assert.deepEqual(theatre.keywords, ['theatre'])
  assert.equal(theatre.dateFrom, '2026-10-30')

  assert.deepEqual(interpretQuery('markts', FRIDAY).keywords, ['market'])
  assert.deepEqual(interpretQuery('comdey', FRIDAY).keywords, ['comedy'])
  assert.deepEqual(interpretQuery('jaz bar', FRIDAY).keywords, ['jazz'])
  assert.deepEqual(interpretQuery('bazaar', FRIDAY).keywords, ['market'])
  assert.deepEqual(interpretQuery('makers market', FRIDAY).keywords, ['market'])

  const perth = interpretQuery('comedy in Perth', FRIDAY)
  assert.equal(perth.city, 'Perth')
  assert.deepEqual(perth.keywords, ['comedy'])
  assert.equal(perth.categoryStrict, false)

  const free = interpretQuery('free events this weekend', FRIDAY)
  assert.equal(free.isFree, true)
  assert.equal(free.dateFrom, '2026-10-30')
  assert.deepEqual(free.keywords, [])
})

test('Gay 2027 is the whole year, with LGBTIQ+ inferred and the word kept', () => {
  const gay = interpretQuery('Gay 2027', '2026-11-03')
  assert.equal(gay.dateFrom, '2027-01-01')
  assert.equal(gay.dateTo, '2027-12-31')
  assert.equal(gay.lgbtiq, true)
  assert.equal(gay.categoryStrict, false)
  assert.deepEqual(gay.keywords, ['gay'])
  assert.equal(gay.city, '')

  for (const word of ['queer', 'lgbt', 'pride', 'lgbtiq', 'lesbian']) {
    const parsed = interpretQuery(`${word} 2027`, '2026-11-03')
    assert.equal(parsed.lgbtiq, true, word)
    assert.equal(parsed.dateFrom, '2027-01-01', word)
    assert.equal(parsed.dateTo, '2027-12-31', word)
    assert.ok(parsed.keywords.includes(word), word)
  }

  const gaylard = interpretQuery('Charlie Gaylard', '2026-11-03')
  assert.equal(gaylard.lgbtiq, false)
  assert.deepEqual(gaylard.keywords, ['charlie', 'gaylard'])
})

test('LGBTIQ+ this week is one week, and the identity word is not a second filter chip source', () => {
  const saturday = '2026-11-21'
  const parsed = interpretQuery('LGBTIQ+ this week', saturday)
  assert.equal(parsed.lgbtiq, true)
  assert.equal(parsed.dateFrom, saturday)
  assert.equal(parsed.dateTo, '2026-11-27')
  assert.equal(parsed.keywords.includes('week'), false)
  assert.equal(parsed.keywords.includes('this'), false)
})

test('ordinary plurals singularise so the search needle can hit a singular title', () => {
  const zoe = interpretQuery('nightclubs and DJ sets in Sydney this weekend', FRIDAY)
  assert.deepEqual(zoe.keywords, ['nightclub', 'set'])
  assert.equal(zoe.city, 'Sydney')
  assert.equal(zoe.dateFrom, '2026-10-30')
  assert.equal(zoe.dateTo, '2026-11-01')

  const tom = interpretQuery('classical concerts and theatre in Adelaide this weekend', FRIDAY)
  assert.deepEqual(tom.keywords, ['classical', 'concert', 'theatre'])
  assert.equal(tom.city, 'Adelaide')

  assert.deepEqual(interpretQuery('gigs in Sydney', FRIDAY).keywords, ['gig'])
  assert.deepEqual(interpretQuery('boat parties in Sydney', FRIDAY).keywords, ['boat', 'party'])
  assert.deepEqual(interpretQuery('dance classes in Sydney', FRIDAY).keywords, ['dance', 'class'])
  assert.deepEqual(interpretQuery('ladies night in Sydney', FRIDAY).keywords, ['lady'])
  assert.deepEqual(interpretQuery('workshops in Sydney', FRIDAY).keywords, ['workshop'])

  // Model-supplied keywords are stemmed too, not only the rule-based ones.
  const model = interpretQuery('in Sydney', FRIDAY, { keywords: ['Nightclubs'] })
  assert.deepEqual(model.keywords, ['nightclub'])
})

test('-ie plurals stem to the -ie singular, not a -y needle that matches nothing', () => {
  // foodies → foody would be a substring of neither "Foodie" nor "Foodies",
  // so this query — which matched titles before stemming existed — would
  // return a guaranteed zero. The -ie singular hits both forms.
  assert.deepEqual(interpretQuery('foodies in Sydney', FRIDAY).keywords, ['foodie'])
  assert.deepEqual(interpretQuery('indies in Sydney', FRIDAY).keywords, ['indie'])
  assert.deepEqual(interpretQuery('ties in Sydney', FRIDAY).keywords, ['tie'])

  // The -y family the ties/dies rule exists for still converts.
  assert.deepEqual(interpretQuery('boat parties in Sydney', FRIDAY).keywords, ['boat', 'party'])
  assert.deepEqual(interpretQuery('ladies night in Sydney', FRIDAY).keywords, ['lady'])

  // Regression shape: the needle produced for a "foodies" keyword must
  // substring-match titles carrying the word, singular or plural.
  const [needle] = interpretQuery('foodies in Sydney', FRIDAY).keywords
  assert.ok('Sydney Foodies Market'.toLowerCase().includes(needle))
  assert.ok('Foodie Walking Tour'.toLowerCase().includes(needle))
})

test('words that merely end in s are not mangled', () => {
  assert.deepEqual(interpretQuery('jazz in Sydney', FRIDAY).keywords, ['jazz'])
  assert.deepEqual(interpretQuery('glass in Sydney', FRIDAY).keywords, ['glass'])
  assert.deepEqual(interpretQuery('bass in Sydney', FRIDAY).keywords, ['bass'])
  assert.deepEqual(interpretQuery('chorus in Sydney', FRIDAY).keywords, ['chorus'])
  assert.deepEqual(interpretQuery('paris in Sydney', FRIDAY).keywords, ['paris'])
  assert.deepEqual(interpretQuery('canvas in Sydney', FRIDAY).keywords, ['canvas'])
  // A stem that is not a word (movies → movi) would match nothing at all,
  // so these keep the plural form a title can still carry.
  assert.deepEqual(interpretQuery('movies in Sydney', FRIDAY).keywords, ['movies'])
  assert.deepEqual(interpretQuery('galleries in Sydney', FRIDAY).keywords, ['galleries'])
})

test('an uncovered place is named in the parse, never silently swapped for the board city', () => {
  const auckland = interpretQuery("what's on in Auckland", FRIDAY)
  assert.equal(auckland.uncoveredPlace, 'Auckland')
  assert.equal(auckland.city, '')
  // The place's own word is spent on the note, not left as a keyword the
  // board city's events would have to contain.
  assert.deepEqual(auckland.keywords, [])

  assert.equal(interpretQuery('gigs in Wellington', FRIDAY).uncoveredPlace, 'Wellington')
  assert.equal(interpretQuery('concerts in Byron Bay', FRIDAY).uncoveredPlace, 'Byron Bay')
  assert.equal(interpretQuery('things to do in Geelong', FRIDAY).uncoveredPlace, 'Geelong')
  assert.equal(interpretQuery('Auckland gigs', FRIDAY).uncoveredPlace, 'Auckland')
  assert.equal(interpretQuery('gigs near Queenstown', FRIDAY).uncoveredPlace, 'Queenstown')
})

test('covered places never read as uncovered', () => {
  // Catalogue cities.
  assert.equal(interpretQuery('gigs in Sydney', FRIDAY).uncoveredPlace, undefined)
  assert.equal(interpretQuery('gigs in Perth', FRIDAY).uncoveredPlace, undefined)
  // Folded places resolve onto the Sydney board.
  assert.equal(interpretQuery('gigs in Newcastle', FRIDAY).uncoveredPlace, undefined)
  assert.equal(interpretQuery('gigs in Wollongong', FRIDAY).uncoveredPlace, undefined)
  // Known suburbs and areas of covered cities.
  assert.equal(interpretQuery('markets in Bondi', FRIDAY).uncoveredPlace, undefined)
  assert.equal(interpretQuery('fremantle markets', FRIDAY).uncoveredPlace, undefined)
  // A bare mention mid-sentence is a name, not the place being asked about.
  assert.equal(interpretQuery('an Auckland band plays the hits', FRIDAY).uncoveredPlace, undefined)
  // No place at all.
  assert.equal(interpretQuery('jazz gigs', FRIDAY).uncoveredPlace, undefined)
})

test('every uncovered place named is stripped from the keywords, not just the one in the note', () => {
  // The note names one place (the longest match, as before), but the
  // other place's word must not survive as an ANDed keyword either way
  // round — it would filter the board city's events by a word they
  // cannot contain.
  const both = interpretQuery('gigs in Auckland or Wellington', FRIDAY)
  assert.equal(both.uncoveredPlace, 'Wellington')
  assert.deepEqual(both.keywords, ['gig'])

  const reversed = interpretQuery('gigs in Wellington or Auckland', FRIDAY)
  assert.equal(reversed.uncoveredPlace, 'Wellington')
  assert.deepEqual(reversed.keywords, ['gig'])
})

test('a compound landmark name is not the uncovered place it ends with', () => {
  // "Mount Wellington" is a Hobart landmark, not an ask about Wellington.
  assert.equal(interpretQuery('walks on Mount Wellington', FRIDAY).uncoveredPlace, undefined)
  // …while the place itself, asked about plainly, still flags — by
  // preposition and by closing position alike.
  assert.equal(interpretQuery('things to do in Wellington', FRIDAY).uncoveredPlace, 'Wellington')
  assert.equal(interpretQuery('best markets Wellington', FRIDAY).uncoveredPlace, 'Wellington')
})

test('past asks are flagged and answered with the coming weekend instead of a silent remap', () => {
  const last = interpretQuery('gigs last weekend', FRIDAY)
  assert.equal(last.pastIntent, true)
  assert.equal(last.dateFrom, '2026-10-30')
  assert.equal(last.dateTo, '2026-11-01')
  // The word "last" is spent on the date, not left as a keyword an event
  // title would have to contain.
  assert.deepEqual(last.keywords, ['gig'])

  const named = interpretQuery('concerts in December 2024', FRIDAY)
  assert.equal(named.pastIntent, true)
  assert.equal(named.dateFrom, '2026-10-30')
  assert.equal(named.dateTo, '2026-11-01')

  // A model-supplied range that has already ended is a past ask too.
  const model = interpretQuery('jazz gigs', FRIDAY, { dateFrom: '2026-10-23', dateTo: '2026-10-25', keywords: ['jazz'] })
  assert.equal(model.pastIntent, true)
  assert.equal(model.dateFrom, '2026-10-30')
  assert.equal(model.dateTo, '2026-11-01')
})

test('title-shaped phrases are not past asks', () => {
  // "Yesterday" and "Last <Weekday> Night" are event titles as often as
  // they are dates. They keep their words as keywords and search over
  // the normal window — firing the past branch on them would also stop
  // the title words out of the keywords and gut the search.
  const yesterday = interpretQuery('Yesterday Once More', FRIDAY)
  assert.equal(yesterday.pastIntent, undefined)
  assert.ok(yesterday.keywords.includes('yesterday'))
  assert.equal(yesterday.dateFrom, FRIDAY)
  assert.equal(yesterday.dateTo, '2026-11-12')

  // The deliberate trade-off: a bare "yesterday" ask reads as a title too.
  const gigsYesterday = interpretQuery('gigs yesterday', FRIDAY)
  assert.equal(gigsYesterday.pastIntent, undefined)
  assert.ok(gigsYesterday.keywords.includes('yesterday'))

  assert.equal(interpretQuery('Last Night of the Proms', FRIDAY).pastIntent, undefined)
  assert.equal(interpretQuery('last friday night party', FRIDAY).pastIntent, undefined)

  // …while the unambiguous past shapes still fire: "last <weekday>"
  // bare is a date, not a title.
  const tuesday = interpretQuery('shows last tuesday', FRIDAY)
  assert.equal(tuesday.pastIntent, true)
  assert.equal(tuesday.dateFrom, '2026-10-30')
  assert.equal(tuesday.dateTo, '2026-11-01')
})

test('periods still in progress or still to come are not past asks', () => {
  const month = interpretQuery('events in October', FRIDAY)
  assert.equal(month.pastIntent, undefined)
  assert.equal(month.dateFrom, '2026-10-30')
  assert.equal(month.dateTo, '2026-10-31')

  const weekend = interpretQuery('gigs this weekend', FRIDAY)
  assert.equal(weekend.pastIntent, undefined)
  assert.equal(weekend.dateFrom, '2026-10-30')
  assert.equal(weekend.dateTo, '2026-11-01')
})

test('an ask with no parseable signal parses to no signal at all', () => {
  // The route's no-signal guard reads exactly these fields: an emoji-only
  // ask must arrive with none of them set and the default window in place.
  const emoji = interpretQuery('🎉🎉', FRIDAY)
  assert.deepEqual(emoji.keywords, [])
  assert.equal(emoji.category, '')
  assert.equal(emoji.suburb, '')
  assert.equal(emoji.city, '')
  assert.equal(emoji.isFree, false)
  assert.equal(emoji.paidOnly, false)
  assert.equal(emoji.maxPrice, null)
  assert.equal(emoji.lgbtiq, false)
  assert.equal(emoji.timeOfDay, 'any')
  assert.equal(emoji.dateFrom, FRIDAY)
  assert.equal(emoji.dateTo, '2026-11-12')
  assert.equal(emoji.uncoveredPlace, undefined)
  assert.equal(emoji.pastIntent, undefined)

  // Keyword-shaped gibberish is a different thing: the word is the signal,
  // so it runs as a real (empty) search rather than the no-signal path.
  assert.deepEqual(interpretQuery('asdfgh', FRIDAY).keywords, ['asdfgh'])
})

test('folded-in places resolve to their board, and the place is not a keyword', () => {
  // Newcastle has no board of its own: the ask lands on the Sydney board with
  // Newcastle kept as the focus, and "newcastle" must not survive as a word
  // the listings are ANDed against — no listing's text has to say it.
  const liam = interpretQuery('indie gigs in Newcastle', FRIDAY)
  assert.equal(liam.city, 'Sydney')
  assert.equal(liam.suburb, 'Newcastle')
  assert.equal(liam.category, 'Music')
  assert.deepEqual(liam.keywords, ['indie', 'gig'])

  // Wollongong files to Sydney the same way.
  const gong = interpretQuery('markets in Wollongong', FRIDAY)
  assert.equal(gong.city, 'Sydney')
  assert.equal(gong.suburb, 'Wollongong')
  assert.deepEqual(gong.keywords, ['market'])

  // A suburb of a folded-in place names the place's board too.
  const hamilton = interpretQuery('gigs in Hamilton', FRIDAY)
  assert.equal(hamilton.city, 'Sydney')
  assert.equal(hamilton.suburb, 'Hamilton')
  assert.deepEqual(hamilton.keywords, ['gig'])

  // A catalogue city named outright still wins over a folded-in place.
  const perth = interpretQuery('gigs in Perth', FRIDAY)
  assert.equal(perth.city, 'Perth')
  assert.equal(perth.suburb, '')
})

test('a model-supplied place word never survives as a keyword when the fallback found none', () => {
  // "music in Newcastle": every content word is a stop word or the place
  // itself, so the fallback's keyword list is empty and the merge keeps the
  // model's keywords. The model cannot name Newcastle as a city (the prompt
  // offers catalogue cities only), so the place can only arrive as a
  // keyword — where the route would AND it as a text needle and zero the
  // ask. The place is the focus filter, never a keyword.
  const newcastle = interpretQuery('music in Newcastle', FRIDAY, { keywords: ['newcastle'] })
  assert.equal(newcastle.city, 'Sydney')
  assert.equal(newcastle.suburb, 'Newcastle')
  assert.deepEqual(newcastle.keywords, [])

  const gong = interpretQuery('music in Wollongong', FRIDAY, { keywords: ['wollongong'] })
  assert.equal(gong.city, 'Sydney')
  assert.equal(gong.suburb, 'Wollongong')
  assert.deepEqual(gong.keywords, [])

  // The catalogue-city twin: normalise filters model keywords against the
  // city only, so a suburb focus leaks the same way without the guard.
  const bondi = interpretQuery('music in Bondi', FRIDAY, { keywords: ['bondi'] })
  assert.equal(bondi.city, 'Sydney')
  assert.equal(bondi.suburb, 'Bondi')
  assert.deepEqual(bondi.keywords, [])

  // A real keyword riding alongside the place word survives; only the
  // place word is dropped.
  const mixed = interpretQuery('music in Newcastle', FRIDAY, { keywords: ['newcastle', 'jazz'] })
  assert.deepEqual(mixed.keywords, ['jazz'])
})

test('relative dates still resolve when no year is named', () => {
  const tonight = interpretQuery('live music tonight', TODAY)
  assert.equal(tonight.dateFrom, TODAY)
  assert.equal(tonight.dateTo, TODAY)
  assert.equal(tonight.timeOfDay, 'evening')
  const loose = interpretQuery('upcoming jazz', TODAY)
  assert.equal(loose.dateFrom, TODAY)
  assert.equal(loose.dateTo, '2026-11-10')
  assert.equal(loose.keywords.includes('upcoming'), false)
})

test('sentence glue never becomes a keyword', () => {
  // The owner's sentence: "followed" was a keyword, the strict AND of
  // market+followed+lunch matched nothing, and the rescue kept the
  // longest word — the glue — so markets were never fetched at all.
  const owner = interpretQuery('markets on saturday, followed by lunch near the market', '2026-12-01')
  assert.equal(owner.dateFrom, '2026-12-05')
  assert.equal(owner.dateTo, '2026-12-05')
  assert.deepEqual(owner.keywords, ['market', 'lunch'])

  assert.deepEqual(interpretQuery('markets and then lunch', '2026-12-01').keywords, ['market', 'lunch'])
  assert.deepEqual(interpretQuery('dinner afterwards', '2026-12-01').keywords, ['dinner'])
  // A plan-shaped sentence that missed the plan matcher searches for the
  // day's events, not for the word "plan".
  const plan = interpretQuery('plan my Saturday', '2026-12-01')
  assert.deepEqual(plan.keywords, [])
  assert.equal(plan.dateFrom, '2026-12-05')
})

test('time-of-day words are filters, not keywords', () => {
  const morning = interpretQuery('markets in the morning followed by lunch nearby', '2026-12-01')
  assert.equal(morning.timeOfDay, 'morning')
  assert.deepEqual(morning.keywords, ['market', 'lunch'])
  assert.equal(morning.nearMe, true)
  // A recognised time of day is itself a rescue-gate signal (the route
  // clears nearMe first when it falls back to the board city).
  assert.equal(keywordFreeFallbackAllowed(interpretQuery('markets in the morning', '2026-12-01')), true)

  // The preset chip's own words, typed as a search: "Free afternoon"
  // used to return only listings with "Afternoon" in the title.
  const afternoon = interpretQuery('Free afternoon', '2026-12-01')
  assert.equal(afternoon.isFree, true)
  assert.equal(afternoon.timeOfDay, 'afternoon')
  assert.deepEqual(afternoon.keywords, [])

  const evening = interpretQuery('comedy in the evening', '2026-12-01')
  assert.equal(evening.timeOfDay, 'evening')
  assert.deepEqual(evening.keywords, ['comedy'])
})

test('a category word is a filter, not a second text needle', () => {
  // "Family Sunday" kept "family" as a keyword ANDed against the Family
  // catalogue and returned four rows for a whole Sunday of stock.
  const family = interpretQuery('Family Sunday', FRIDAY)
  assert.equal(family.category, 'Family')
  assert.equal(family.dateFrom, '2026-11-01')
  assert.deepEqual(family.keywords, [])
  // The comparison is exact, not stemmed: "art" survives Arts & Culture.
  const art = interpretQuery('art exhibition', FRIDAY)
  assert.equal(art.category, 'Arts & Culture')
  assert.ok(art.keywords.includes('art'))
})

test('"movie" names the film category like "film" does', () => {
  const movie = interpretQuery('dinner and a movie on Saturday night', '2026-12-01')
  assert.equal(movie.category, 'Arts & Culture')
  assert.equal(movie.subTag, 'Film')
  assert.equal(movie.timeOfDay, 'evening')
  assert.deepEqual(movie.keywords, ['dinner', 'movie'])
})

test('an unresolved place word after a preposition is dropped, not searched', () => {
  // "Central" is not a catalogue area. As a keyword it matched
  // "Central Coast" text and sent a Central Station ask to Gosford.
  const trucks = interpretQuery('food trucks near Central', '2026-12-01')
  assert.equal(trucks.suburb, '')
  assert.deepEqual(trucks.keywords, ['food', 'truck'])
  // Resolved places keep their handling: suburb, city, month.
  const newtown = interpretQuery('gigs in Newtown', '2026-12-01')
  assert.equal(newtown.suburb, 'Newtown')
  assert.deepEqual(newtown.keywords, ['gig'])
  assert.deepEqual(interpretQuery('concerts in December', '2026-12-01').keywords, ['concert'])
  assert.deepEqual(interpretQuery('gigs in Perth', '2026-12-01').keywords, ['gig'])
})

test('the category-word drop only fires when the category will filter', () => {
  // Date night deliberately leaves the category unassigned, so the word
  // is the ask's only topic signal and stays a keyword.
  const dateNight = interpretQuery('date night with comedy', '2026-12-01')
  assert.equal(dateNight.category, '')
  assert.deepEqual(dateNight.keywords, ['comedy'])
  // "Wellness retreat": with keywords remaining and no free/time signal
  // the category is a ranking hint, never a filter — dropping "wellness"
  // left any corporate "retreat" title ahead of actual wellness rows.
  const retreat = interpretQuery('wellness retreat', '2026-12-01')
  assert.equal(retreat.category, 'Wellness')
  assert.deepEqual(retreat.keywords, ['wellness', 'retreat'])
  // With a free signal the category does filter, and the word goes.
  const free = interpretQuery('free family picnic', '2026-12-01')
  assert.equal(free.category, 'Family')
  assert.deepEqual(free.keywords, ['picnic'])
})

test('a place word is kept when the sentence cannot spare it', () => {
  // A venue ask: the unresolved place word is the only locational
  // signal, and one topic word cannot carry the answer without it.
  const attica = interpretQuery('dinner at Attica', '2026-12-01')
  assert.deepEqual(attica.keywords, ['dinner', 'attica'])
  // Lowercase does not save the hijack when the topic can spare the word.
  assert.deepEqual(interpretQuery('food trucks near central', '2026-12-01').keywords, ['food', 'truck'])
  // The full region name goes too, not just its first word.
  assert.deepEqual(interpretQuery('food trucks near Central Coast', '2026-12-01').keywords, ['food', 'truck'])
})

test('the keyword-free fallback needs a real filter, never a keyword count', () => {
  const bare = { category: '', suburb: '', isFree: false, lgbtiq: false, timeOfDay: 'any' as const, soon: false, nearMe: false }
  // Gibberish or a bare browse with no filter signal stays an empty result.
  assert.equal(keywordFreeFallbackAllowed(bare), false)
  // A real filter is enough on its own — the pass exists for queries whose
  // words failed, so an empty keyword list cannot disqualify it (the old
  // route condition required exactly that and the pass never fired).
  assert.equal(keywordFreeFallbackAllowed({ ...bare, category: 'Music' }), true)
  assert.equal(keywordFreeFallbackAllowed({ ...bare, suburb: 'Newcastle' }), true)
  assert.equal(keywordFreeFallbackAllowed({ ...bare, isFree: true }), true)
  assert.equal(keywordFreeFallbackAllowed({ ...bare, timeOfDay: 'evening' }), true)
  assert.equal(keywordFreeFallbackAllowed({ ...bare, soon: true }), true)
  // A near-me ask needs the caller's location, not a word-free trawl.
  assert.equal(keywordFreeFallbackAllowed({ ...bare, category: 'Music', nearMe: true }), false)
  // End to end: "music in Newcastle" parses to a suburb focus with no
  // keywords at all, and the fallback is allowed for exactly that shape.
  const folded = interpretQuery('music in Newcastle', TODAY)
  assert.deepEqual(folded.keywords, [])
  assert.equal(keywordFreeFallbackAllowed(folded), true)
  const gibberish = interpretQuery('asdfgh', TODAY)
  assert.equal(keywordFreeFallbackAllowed(gibberish), false)
})

test('FB3: the audit query keeps its genre keyword, tag and evening intent', () => {
  const f = interpretQuery('live jazz on Friday night', FRIDAY)
  assert.deepEqual(f.keywords, ['jazz'])
  assert.equal(f.category, 'Music')
  assert.equal(f.subTag, 'Jazz')
  assert.equal(f.timeOfDay, 'evening')
  assert.equal(f.dateFrom, '2026-10-30')
  assert.equal(f.dateTo, '2026-10-30')
})

test('FB3: blues is a genre, not the plural of blue', () => {
  const f = interpretQuery('blues on Friday night', FRIDAY)
  assert.deepEqual(f.keywords, ['blues'])
  assert.equal(f.category, 'Music')
})

test('FB3: slashed genre tags are extracted from the side a person types', () => {
  const electronic = interpretQuery('electronic music on Saturday night', FRIDAY)
  assert.equal(electronic.category, 'Music')
  assert.equal(electronic.subTag, 'Electronic/EDM')
  assert.deepEqual(electronic.keywords, ['electronic'])

  const folk = interpretQuery('folk gigs this weekend', FRIDAY)
  assert.equal(folk.category, 'Music')
  assert.equal(folk.subTag, 'Folk/Acoustic')

  const acoustic = interpretQuery('acoustic music on Sunday', FRIDAY)
  assert.equal(acoustic.category, 'Music')
  assert.equal(acoustic.subTag, 'Folk/Acoustic')
})
