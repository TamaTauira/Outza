import assert from 'node:assert/strict'
import { test } from 'node:test'
import { localDisplayTitle, titleIsVenueName, venueNameFromAddress } from './local-display'
import { freshNearYou, isFollowed, nearYouItemKey, recordSeen, toggleFollow, type NearYouItem } from './local-follows'

test('a mixed-shout title is title-cased for display', () => {
  assert.equal(localDisplayTitle('FREE monthly community MEDITATION'), 'Free Monthly Community Meditation')
})

test('an ordinary mixed-case title is left alone', () => {
  assert.equal(localDisplayTitle('Run Club for Her - Trail Run'), 'Run Club for Her - Trail Run')
  assert.equal(localDisplayTitle('Carriageworks Farmers Market'), 'Carriageworks Farmers Market')
  assert.equal(localDisplayTitle('MeditationHQ community sunrise meditations - AVALON BEACH'), 'MeditationHQ community sunrise meditations - AVALON BEACH')
})

test('short acronyms never trigger or suffer a re-case', () => {
  assert.equal(localDisplayTitle('NSW SES Open Day'), 'NSW SES Open Day')
  assert.equal(localDisplayTitle('RSPCA Garage Sale'), 'RSPCA Garage Sale')
})

test('acronyms and institutions survive a re-case they did not trigger', () => {
  assert.equal(localDisplayTitle('FREE yoga in the park with NSW HEALTH DEPARTMENT'), 'Free Yoga In The Park With NSW Health Department')
  assert.equal(localDisplayTitle('Join the SES FLOOD RECOVERY APPEAL BBQ lunch'), 'Join The SES Flood Recovery Appeal BBQ Lunch')
  assert.equal(localDisplayTitle('TAFE open day - FREE COURSES INFORMATION SESSION'), 'TAFE Open Day - Free Courses Information Session')
  assert.equal(localDisplayTitle('NAIDOC Week family day - FREE ENTRY ALL DAY'), 'NAIDOC Week Family Day - Free Entry All Day')
})

test('acronyms survive the fully-caps path too', () => {
  assert.equal(localDisplayTitle('RSPCA NSW ADOPTION DAY EVENT'), 'RSPCA NSW Adoption Day Event')
  assert.equal(localDisplayTitle('UNSW OPEN DAY CAMPUS TOURS'), 'UNSW Open Day Campus Tours')
  assert.equal(localDisplayTitle('IKEA TEMPE FAMILY WORKSHOP DAY'), 'IKEA Tempe Family Workshop Day')
  assert.equal(localDisplayTitle('CSIRO DISCOVERY CENTRE OPEN DAY'), 'CSIRO Discovery Centre Open Day')
  assert.equal(localDisplayTitle('UTS OPEN DAY CITY CAMPUS TOURS'), 'UTS Open Day City Campus Tours')
  assert.equal(localDisplayTitle('ANU OPEN DAY CAMPUS TOURS AND TALKS'), 'ANU Open Day Campus Tours And Talks')
  assert.equal(localDisplayTitle('RMIT OPEN DAY MELBOURNE CITY CAMPUS'), 'RMIT Open Day Melbourne City Campus')
  assert.equal(localDisplayTitle('QUT OPEN DAY GARDENS POINT CAMPUS BRISBANE'), 'QUT Open Day Gardens Point Campus Brisbane')
  assert.equal(localDisplayTitle('NRMA OPEN DAY AND MEMBER APPRECIATION EVENT'), 'NRMA Open Day And Member Appreciation Event')
  assert.equal(localDisplayTitle('RACQ FREE CAR CHECK DAY FOR MEMBERS'), 'RACQ Free Car Check Day For Members')
  assert.equal(localDisplayTitle('AFL AUSKICK COME AND TRY DAY AT THE SCG'), 'AFL Auskick Come And Try Day At The SCG')
  assert.equal(localDisplayTitle('Vinnies CEO Sleepout FUNDRAISER DINNER NIGHT'), 'Vinnies CEO Sleepout Fundraiser Dinner Night')
  assert.equal(localDisplayTitle('FREE community BBQ with MYGOV AND CENTRELINK help'), 'Free Community BBQ With myGov And Centrelink Help')
})

test('sector initialisms survive the mixed path', () => {
  assert.equal(localDisplayTitle('NDIS Community EXPO and INFO DAY'), 'NDIS Community Expo And Info Day')
  assert.equal(localDisplayTitle('LGBT community PICNIC DAY OUT'), 'LGBT Community Picnic Day Out')
  // One shouted word in an otherwise normal title is below the re-case
  // ratio: the title stays as stored (WSU itself is never flattened).
  assert.equal(localDisplayTitle('WSU Open Day at PARRAMATTA Campus'), 'WSU Open Day at PARRAMATTA Campus')
})

test('emphasis words are re-cased, not preserved as acronyms', () => {
  assert.equal(localDisplayTitle('WE ARE OPEN - community HUB launch day'), 'We Are Open - Community Hub Launch Day')
  assert.equal(localDisplayTitle('Join US for COMMUNITY BBQ DAY'), 'Join Us For Community BBQ Day')
  assert.equal(localDisplayTitle('TRY IT FREE - dance CLASSES for beginners'), 'Try It Free - Dance Classes For Beginners')
  assert.equal(localDisplayTitle('LEVEL UP GAMING EXPO - tickets available'), 'Level Up Gaming Expo - Tickets Available')
  assert.equal(localDisplayTitle('Community GARAGE SALE - BUY BARGAINS galore'), 'Community Garage Sale - Buy Bargains Galore')
  assert.equal(localDisplayTitle('BOOK NOW - pottery WORKSHOP places limited'), 'Book Now - Pottery Workshop Places Limited')
})

test('deliberate internal casing blocks the re-case (brands stay as written)', () => {
  assert.equal(localDisplayTitle('myGov help desk - COMMUNITY EXPO AND INFO DAY'), 'myGov help desk - COMMUNITY EXPO AND INFO DAY')
  assert.equal(localDisplayTitle('MeditationHQ SUNRISE MEDITATION AND BREATHWORK SESSION'), 'MeditationHQ SUNRISE MEDITATION AND BREATHWORK SESSION')
  assert.equal(localDisplayTitle('YouTube CREATORS WORKSHOP AND NETWORKING DAY'), 'YouTube CREATORS WORKSHOP AND NETWORKING DAY')
  assert.equal(localDisplayTitle('iPad SKILLS WORKSHOP FOR SENIORS DAY'), 'iPad SKILLS WORKSHOP FOR SENIORS DAY')
})

test('Mc and O\' surnames are restored, not flattened', () => {
  assert.equal(localDisplayTitle('MCCARTHY community CELEBRATION GATHERING morning'), 'McCarthy Community Celebration Gathering Morning')
  assert.equal(localDisplayTitle("O'BRIEN community CELEBRATION GATHERING morning"), "O'Brien Community Celebration Gathering Morning")
  assert.equal(localDisplayTitle("MCDONALD'S community CELEBRATION GATHERING morning"), "McDonald's Community Celebration Gathering Morning")
  assert.equal(localDisplayTitle('ACT FAST - FREE COMMUNITY FUN DAY EVENT'), 'Act Fast - Free Community Fun Day Event')
})

test('apostrophe- and ampersand-split deliberate casing blocks the re-case too', () => {
  assert.equal(localDisplayTitle("O'Brien COMMUNITY CELEBRATION GATHERING morning"), "O'Brien COMMUNITY CELEBRATION GATHERING morning")
  assert.equal(localDisplayTitle("D'Angelo COMMUNITY CELEBRATION GATHERING morning"), "D'Angelo COMMUNITY CELEBRATION GATHERING morning")
  assert.equal(localDisplayTitle("L'Oreal COMMUNITY BEAUTY EXPO AND INFO DAY"), "L'Oreal COMMUNITY BEAUTY EXPO AND INFO DAY")
  assert.equal(localDisplayTitle("Toys'R'Us COMMUNITY EXPO AND INFO DAY"), "Toys'R'Us COMMUNITY EXPO AND INFO DAY")
  // All-caps AT&T takes the fully-caps path; the token is restored
  // verbatim like an acronym (the platform alone would print "At&t").
  assert.equal(localDisplayTitle('AT&T COMMUNITY EXPO AND INFO DAY SESSION'), 'AT&T Community Expo And Info Day Session')
  // An ordinary possessive is not deliberate casing: the title re-cases.
  assert.equal(localDisplayTitle("Smith's FAMILY FUN DAY CELEBRATION"), "Smith's Family Fun Day Celebration")
  // Curly-apostrophe all-caps O' names restore like straight ones.
  assert.equal(localDisplayTitle('O’BRIEN community CELEBRATION GATHERING morning'), 'O’Brien Community Celebration Gathering Morning')
  // Shouted apostrophe surnames with any prefix restore their X'Name form.
  assert.equal(localDisplayTitle("D'ANGELO community CELEBRATION GATHERING morning"), "D'Angelo Community Celebration Gathering Morning")
  assert.equal(localDisplayTitle('D’ANGELO community CELEBRATION GATHERING morning'), 'D’Angelo Community Celebration Gathering Morning')
  assert.equal(localDisplayTitle("L'AMOUR community CELEBRATION GATHERING morning"), "L'Amour Community Celebration Gathering Morning")
  assert.equal(localDisplayTitle("M'ALISTER community CELEBRATION GATHERING morning"), "M'Alister Community Celebration Gathering Morning")
  // Contractions are not names: their tails stay lowercase.
  assert.equal(localDisplayTitle("I'LL SEE YOU AT THE COMMUNITY FETE DAY EVENT"), "I'll See You At The Community Fete Day Event")
  assert.equal(localDisplayTitle("I'VE GOT A FEELING COMMUNITY PARTY NIGHT EVENT"), "I've Got A Feeling Community Party Night Event")
})

test('an unrecognised short caps token blocks the re-case entirely (fail safe)', () => {
  // ACME is nobody's listed acronym: the title stays exactly as stored
  // rather than being flattened to "Acme" — never worse than the source.
  assert.equal(localDisplayTitle('ACME Community EXPO and INFO DAY'), 'ACME Community EXPO and INFO DAY')
})

test('a fully-caps title still re-cases (displayTitle parity)', () => {
  assert.equal(localDisplayTitle('BIGGEST GARAGE SALE EVER'), 'Biggest Garage Sale Ever')
})

test('the venue name is read out of a stored address only when a street follows it', () => {
  assert.equal(venueNameFromAddress('Beare Park, 16 Esplanade'), 'Beare Park')
  assert.equal(venueNameFromAddress('The Grounds of Alexandria, 7a/2 Huntley St'), 'The Grounds of Alexandria')
  assert.equal(venueNameFromAddress('1 Ross St,'), null)
  assert.equal(venueNameFromAddress('Avalon Beach Surf Life Saving Club'), null)
  assert.equal(venueNameFromAddress('Campbell Parade'), null)
})

test('a listing titled exactly as its venue is a venue listing', () => {
  assert.equal(titleIsVenueName('The Grounds of Alexandria', 'The Grounds of Alexandria'), true)
  assert.equal(titleIsVenueName('Carriageworks Farmers Market', 'Carriageworks'), false)
  assert.equal(titleIsVenueName('Bondi Markets', 'Bondi Beach Public School'), false)
})

const item = (extra: Partial<NearYouItem>): NearYouItem => ({ id: 'a', kind: 'local', date: '2026-12-05', suburb: 'Eveleigh', city: 'Sydney', ...extra })
const follows = [{ city: 'Sydney', suburb: 'Eveleigh' }]

test('suburb follows toggle by city + suburb, case-insensitively', () => {
  assert.equal(isFollowed(follows, 'sydney', 'eveleigh'), true)
  assert.equal(isFollowed(follows, 'Sydney', 'Newtown'), false)
  assert.deepEqual(toggleFollow(follows, 'Sydney', 'Eveleigh'), [])
  assert.equal(toggleFollow(follows, 'Sydney', 'Newtown').length, 2)
})

test('nothing is called new before a baseline exists', () => {
  const items = [item({})]
  assert.deepEqual(freshNearYou(items, follows, {}), [])
  const seen = recordSeen(items, follows, {})
  assert.deepEqual(seen['sydney|eveleigh'], [nearYouItemKey(items[0])])
  assert.deepEqual(freshNearYou(items, follows, seen), [])
})

test('a listing that arrives after the baseline is new near you', () => {
  const first = item({})
  const seen = recordSeen([first], follows, {})
  const later = item({ id: 'b', date: '2026-12-06' })
  assert.deepEqual(freshNearYou([first, later], follows, seen), [later])
  // Other suburbs and other cities never leak in.
  assert.deepEqual(freshNearYou([item({ id: 'c', suburb: 'Newtown' })], follows, seen), [])
  assert.deepEqual(freshNearYou([item({ id: 'd', city: 'Melbourne', suburb: 'Eveleigh' })], follows, seen), [])
})

test('a recurring listing is new once, not every week', () => {
  const first = item({})
  const seen = recordSeen([first], follows, {})
  // Same listing, next week's date: the identity is the listing, not the date.
  assert.deepEqual(freshNearYou([item({ date: '2026-12-12' })], follows, seen), [])
})

test('a venue series keys on the series, so its next date is not new either', () => {
  const first = item({ id: 'g1', seriesKey: 'venue:the grounds of alexandria|alexandria', suburb: 'Alexandria' })
  const alexandria = [{ city: 'Sydney', suburb: 'Alexandria' }]
  const seen = recordSeen([first], alexandria, {})
  const nextDate = item({ id: 'g2', date: '2026-12-12', seriesKey: 'venue:the grounds of alexandria|alexandria', suburb: 'Alexandria' })
  assert.deepEqual(freshNearYou([nextDate], alexandria, seen), [])
})

test('a corrupt baseline value is ignored, never thrown on', () => {
  const seen = { 'sydney|eveleigh': 'oops' } as unknown as Record<string, string[]>
  assert.deepEqual(freshNearYou([item({})], follows, seen), [])
  assert.deepEqual(recordSeen([item({})], follows, seen)['sydney|eveleigh'], [nearYouItemKey(item({}))])
})
