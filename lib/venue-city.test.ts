import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { CITIES, INGEST_CITIES } from './cities'
import { addressStateTail } from './seo'
import { aliasCities, cityForIngest, cityFromPlace, cityFromPostcode, placeLooksForeign, VENUE_CITY_ALIASES } from './venue-city'

const GENERIC = /^(arena|stadium|theatre|theater|park|hotel|hall|oval|centre|center|pavilion|house|garden|gardens|bowl|civic|star|gov)$/

test('every venue alias maps to one filed city and is not a generic word', () => {
  const seen = new Map<string, string>()
  for (const group of VENUE_CITY_ALIASES) {
    assert.ok(INGEST_CITIES.some((city) => city.name === group.city), group.city)
    for (const name of group.names) {
      const key = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()
      assert.equal(GENERIC.test(key), false, name)
      assert.equal(seen.get(key), undefined, `${name} is listed twice`)
      seen.set(key, group.city)
      assert.equal(cityFromPlace({ name })?.name, group.city, name)
    }
  }
})

test('Sydney arenas and precincts match without the word Sydney', () => {
  for (const name of [
    'Afterpay Arena, Formerly known as Qudos Bank Arena |',
    'Qudos Bank Arena',
    'Allphones Arena',
    'Acer Arena',
    'SuperDome',
    'Accor Stadium',
    'Stadium Australia',
    'ANZ Stadium',
    'Telstra Stadium',
    'Allianz Stadium',
    'Hordern Pavilion',
    'The Hordern',
    'Enmore',
    'Enmore Theatre',
    'Factory Theatre',
    'ICC',
    'International Convention Centre',
    'Sydney Olympic Park',
    'Homebush',
    'Moore Park',
    'CommBank Stadium',
    'Bankwest Stadium',
    'SCG',
    'TikTok Entertainment Centre',
    'Opera House',
    'Carriageworks',
    'Metro Theatre',
    'Darling Harbour',
    'Barangaroo',
    'Parramatta',
    '19 Edwin Flack Avenue',
  ]) {
    assert.equal(cityFromPlace({ name })?.name, 'Sydney', name)
  }
})

test('Melbourne, Brisbane, Perth and Adelaide venues match without the city', () => {
  const cases: [string, string][] = [
    ['Rod Laver Arena', 'Melbourne'],
    ['John Cain Arena', 'Melbourne'],
    ['Hisense Arena', 'Melbourne'],
    ['Margaret Court Arena', 'Melbourne'],
    ['Marvel Stadium', 'Melbourne'],
    ['Etihad Stadium', 'Melbourne'],
    ['Telstra Dome', 'Melbourne'],
    ['AAMI Park', 'Melbourne'],
    ['MCG', 'Melbourne'],
    ['Hamer Hall', 'Melbourne'],
    ['Palais Theatre', 'Melbourne'],
    ['Sidney Myer Music Bowl', 'Melbourne'],
    ['Forum', 'Melbourne'],
    ['The Forum', 'Melbourne'],
    ['170 Russell', 'Melbourne'],
    ['Corner Hotel', 'Melbourne'],
    ['Riverstage', 'Brisbane'],
    ['Suncorp Stadium', 'Brisbane'],
    ['Lang Park', 'Brisbane'],
    ['The Gabba', 'Brisbane'],
    ['The Tivoli', 'Brisbane'],
    ['The Triffid', 'Brisbane'],
    ['The Fortitude Music Hall', 'Brisbane'],
    ['QPAC', 'Brisbane'],
    ['Optus Stadium', 'Perth'],
    ['RAC Arena', 'Perth'],
    ['HBF Park', 'Perth'],
    ['Red Hill Auditorium', 'Perth'],
    ['Freo.Social', 'Perth'],
    ['Kings Park', 'Perth'],
    ['Thebarton Theatre', 'Adelaide'],
    ['Coopers Stadium', 'Adelaide'],
    ['Hindmarsh Stadium', 'Adelaide'],
    ['AAMI Stadium', 'Adelaide'],
    ['Hindley Street Music Hall', 'Adelaide'],
    ['The Gov', 'Adelaide'],
  ]
  for (const [name, city] of cases) assert.equal(cityFromPlace({ name })?.name, city, name)
})

test('the other capitals match their venues and renamed stadiums', () => {
  const cases: [string, string][] = [
    ['HOTA', 'Gold Coast'],
    ['Home of the Arts', 'Gold Coast'],
    ['Cbus Super Stadium', 'Gold Coast'],
    ['Metricon Stadium', 'Gold Coast'],
    ['GIO Stadium', 'Canberra'],
    ['AIS Arena', 'Canberra'],
    ['The Baso', 'Canberra'],
    ['MyState Bank Arena', 'Hobart'],
    ['Blundstone Arena', 'Hobart'],
    ['Bellerive Oval', 'Hobart'],
    ['Odeon Theatre', 'Hobart'],
    ['TIO Stadium', 'Darwin'],
    ['Marrara Oval', 'Darwin'],
    ['Mindil Beach', 'Darwin'],
  ]
  for (const [name, city] of cases) assert.equal(cityFromPlace({ name })?.name, city, name)
})

test('a stated city beats a venue alias, and two cities are not guessed', () => {
  assert.equal(cityFromPlace({ name: 'Hordern Pavilion, Melbourne' })?.name, 'Melbourne')
  assert.equal(cityFromPlace({ name: 'Show in Sydney then Melbourne' })?.name, 'Melbourne')
  assert.equal(cityFromPlace({ locality: 'Melbourne', name: 'Hordern Pavilion' })?.name, 'Melbourne')
  assert.equal(cityFromPlace({ name: 'Afterpay Arena / Marvel Stadium' }), null)
  assert.equal(aliasCities('ICC World Cup, MCG').length, 2)
  assert.equal(cityFromPlace({ name: 'ICC World Cup, MCG' }), null)
})

test('names that are not one catalogue city stay unresolved', () => {
  for (const name of [
    'Festival Hall',
    'State Theatre',
    'Princess Theatre',
    'Astor Theatre',
    "Max Watt's",
    'Town Hall',
    'Civic Hall',
    'Luna Park',
    'The Star',
    'Spark Arena, Auckland',
    'Powerstation, Auckland',
    'Costa Hall, Geelong',
    'Civic Hall , Ballarat',
    "Anita's Theatre, Thirroul",
    'Queensland Country Bank Stadium, Townsville',
    'Torquay Hotel, Torquay',
    'Barwon Heads Hotel, Barwon Heads',
    'Eden Park, Auckland',
    'Hall',
    'Australia',
  ]) {
    assert.equal(cityFromPlace({ name }), null, name)
  }
  assert.equal(cityFromPlace({ name: 'Town Hall', region: 'NSW' }), null)
  assert.equal(cityFromPlace({ name: 'Town Hall', region: 'VIC' }), null)
  assert.equal(cityFromPlace({ name: 'Benson Boone 2026' }), null)
})

test('address, locality and postcode fields identify the city when the venue name does not', () => {
  assert.equal(cityFromPlace({ name: 'Hall', locality: 'Sydney Olympic Park' })?.name, 'Sydney')
  assert.equal(cityFromPlace({ name: 'Hall', locality: 'Enmore' })?.name, 'Sydney')
  assert.equal(cityFromPlace({ name: 'Arena', address: '19 Edwin Flack Avenue' })?.name, 'Sydney')
  assert.equal(cityFromPlace({ name: 'Hall', address: '19 Edwin Flack Ave, NSW 2127' })?.name, 'Sydney')
  assert.equal(cityFromPlace({ name: 'Hall', postcode: '2127' })?.name, 'Sydney')
  assert.equal(cityFromPlace({ name: 'Hall', postcode: 2127 })?.name, 'Sydney')
  assert.equal(cityFromPlace({ name: 'Hall', postcode: 'NSW 2127' })?.name, 'Sydney')
  assert.equal(cityFromPlace({ name: 'Hall', address: 'St Kilda Rd, VIC 3004' })?.name, 'Melbourne')
  assert.equal(cityFromPostcode('4207')?.name, 'Brisbane')
  assert.equal(cityFromPostcode('4208')?.name, 'Gold Coast')
  assert.equal(cityFromPostcode('4217')?.name, 'Gold Coast')
  assert.equal(cityFromPostcode('2300')?.name, 'Newcastle')
  assert.equal(cityFromPostcode('0800')?.name, 'Darwin')
  assert.equal(cityFromPostcode('800')?.name, 'Darwin')
  assert.equal(cityFromPostcode('6000')?.name, 'Perth')
  assert.equal(cityFromPostcode('5000')?.name, 'Adelaide')
  assert.equal(cityFromPostcode('2600')?.name, 'Canberra')
  assert.equal(cityFromPostcode('7000')?.name, 'Hobart')
  assert.equal(cityFromPostcode('3220'), null)
  assert.equal(cityFromPostcode('3350'), null)
  assert.equal(cityFromPostcode('4810'), null)
  assert.equal(cityFromPostcode('2500')?.name, 'Sydney')
  assert.equal(cityFromPostcode('2515')?.name, 'Sydney')
  assert.equal(cityFromPostcode('2534')?.name, 'Sydney')
  assert.equal(cityFromPostcode('2499'), null)
  assert.equal(cityFromPostcode('2535'), null)
  assert.equal(cityFromPlace({ name: 'Afterpay Arena', postcode: '3000' })?.name, 'Melbourne')
})

test('a pin inside a city radius wins, and a pin outside every city does not', () => {
  assert.equal(cityFromPlace({ name: 'Hall', lat: -33.847, lng: 151.066 })?.name, 'Sydney')
  assert.equal(cityFromPlace({ name: 'Marvel Stadium', lat: -33.847, lng: 151.066 })?.name, 'Sydney')
  assert.equal(cityFromPlace({ name: 'Hall', lat: '-37.82', lng: '144.98' })?.name, 'Melbourne')
  assert.equal(cityFromPlace({ name: 'Costa Hall', lat: -38.15, lng: 144.36 }), null)
  assert.equal(cityFromPlace({ name: 'Spark Arena', lat: -36.85, lng: 174.76 }), null)
  assert.equal(cityFromPlace({ lat: 0, lng: 0 }), null)
})

test('existing city words still match, including traditional names', () => {
  assert.equal(cityFromPlace({ name: 'Rod Laver Arena, Melbourne' })?.name, 'Melbourne')
  assert.equal(cityFromPlace({ name: 'Riverstage , Brisbane' })?.name, 'Brisbane')
  assert.equal(cityFromPlace({ name: 'Metropolis Fremantle' })?.name, 'Perth')
  assert.equal(cityFromPlace({ name: 'The Star Gold Coast' })?.name, 'Gold Coast')
  assert.equal(cityFromPlace({ name: 'Boorloo' })?.name, 'Perth')
  assert.equal(cityFromPlace({ name: 'Naarm' })?.name, 'Melbourne')
  assert.equal(cityFromPlace({ name: 'Meanjin' })?.name, 'Brisbane')
  assert.equal(cityFromPlace({ locality: 'Tarntanya' })?.name, 'Adelaide')
})

test('ticket and Moshtix feeds use the same place matcher and do not scrape Ticketek', () => {
  const src = readFileSync(new URL('./sources/ticketing.ts', import.meta.url), 'utf8')
  assert.match(src, /cityFromPlace\(\{/)
  assert.equal(src.match(/cityFromPlace\(\{/g)?.length, 3)
  assert.doesNotMatch(src, /toLowerCase\(\) === cityName/)
  assert.doesNotMatch(src, /fetch\(\s*[`'"]https?:\/\/[^`'"]*ticketek\.com/i)
  assert.match(src, /no licensed feed configured/)
})

test('Wollongong is not a catalogue city and its listings fold into Sydney', () => {
  assert.equal(CITIES.some((city) => city.name === 'Wollongong'), false)
  assert.equal(CITIES.some((city) => city.name === 'Newcastle'), false)
  // The WIN venues are aliased to Sydney, so a named Wollongong stadium still files.
  assert.equal(cityFromPlace({ name: 'WIN Stadium' })?.name, 'Sydney')
  assert.equal(cityFromPlace({ name: 'WIN Entertainment Centre' })?.name, 'Sydney')
  // The word Wollongong on its own no longer resolves to a city.
  assert.equal(cityFromPlace({ name: 'Hall', locality: 'Wollongong' }), null)
  assert.equal(cityFromPlace({ name: 'Hall', address: '12 Illawarra Rd, Marrickville' }), null)
  assert.equal(cityFromPlace({ name: 'Hall', address: '12 Illawarra Rd, Marrickville NSW 2204' })?.name, 'Sydney')
  // Bulli sits inside Sydney's 60km radius, so the pin alone now files it to Sydney.
  assert.equal(cityFromPlace({ lat: -34.338, lng: 150.922 })?.name, 'Sydney')
  assert.equal(cityForIngest(-34.338, 150.922)?.name, 'Sydney')
  // Helensburgh is inside Sydney's 60km too.
  assert.equal(cityFromPlace({ lat: -34.178, lng: 150.983 })?.name, 'Sydney')
  assert.equal(cityForIngest(-34.178, 150.983)?.name, 'Sydney')
  // The WIN Stadium pin is about 68km from the Sydney centre: outside the strict
  // radius, so the strict matcher leaves it unresolved, but ingest slack files it to Sydney.
  assert.equal(cityFromPlace({ name: 'Somewhere', lat: -34.4254, lng: 150.9015 }), null)
  assert.equal(cityForIngest(-34.4254, 150.9015)?.name, 'Sydney')
  const ranges = Object.values(
    Object.fromEntries(
      // Re-read through the public postcode helper so a shared range fails the test.
      ['2000', '2249', '2500', '2534', '2555'].map((postcode) => [postcode, cityFromPostcode(postcode)?.name ?? '']),
    ),
  )
  assert.deepEqual(ranges, ['Sydney', 'Sydney', 'Sydney', 'Sydney', 'Sydney'])
})

test('Newcastle files again as an ingest-only city, never a catalogue city', () => {
  assert.equal(CITIES.some((city) => city.name === 'Newcastle'), false)
  assert.equal(INGEST_CITIES.some((city) => city.name === 'Newcastle'), true)
  // Its stadiums and rooms file without the word Newcastle.
  for (const name of ['McDonald Jones Stadium', 'Hunter Stadium', 'EnergyAustralia Stadium', 'Ausgrid Stadium', 'King Street Bandroom']) {
    assert.equal(cityFromPlace({ name })?.name, 'Newcastle', name)
  }
  // Its postcode ranges are its own again; the gap between them stays unresolved.
  assert.equal(cityFromPostcode('2280')?.name, 'Newcastle')
  assert.equal(cityFromPostcode('2292')?.name, 'Newcastle')
  assert.equal(cityFromPostcode('2310')?.name, 'Newcastle')
  assert.equal(cityFromPostcode('2311'), null)
  assert.equal(cityFromPostcode('2318')?.name, 'Newcastle')
  assert.equal(cityFromPostcode('2324')?.name, 'Newcastle')
  // The stated word and a CBD pin file it too.
  assert.equal(cityFromPlace({ name: 'Gig', locality: 'Newcastle' })?.name, 'Newcastle')
  assert.equal(cityFromPlace({ name: 'Hall', lat: -32.9267, lng: 151.7789 })?.name, 'Newcastle')
  assert.equal(cityForIngest(-32.9267, 151.7789)?.name, 'Newcastle')
  // A Newcastle pin is far outside Sydney's ingest slack, so it never falls back there.
  assert.notEqual(cityForIngest(-32.9267, 151.7789)?.name, 'Sydney')
})

test('a place is foreign only on positive evidence', () => {
  assert.equal(placeLooksForeign({ address: '54 Courtenay Place, Te Aro, Wellington 6011, New Zealand' }), true)
  assert.equal(placeLooksForeign({ locality: 'Auckland', region: 'New Zealand' }), true)
  assert.equal(placeLooksForeign({ name: 'Spark Arena, Auckland' }), false)
  assert.equal(placeLooksForeign({ address: '12 Illawarra Rd, Marrickville NSW 2204' }), false)
  assert.equal(placeLooksForeign({ locality: 'Wellington' }), false)
  assert.equal(placeLooksForeign({ address: '1 Queen Street, Brisbane QLD 4000' }), false)
  assert.equal(placeLooksForeign({}), false)
  // Country words that are also Australian venue, street and place words
  // are not evidence: the venue name is never read, and a country word
  // only counts in country position (end of text, before a comma, or
  // before a postcode) — never mid-address where a street name sits.
  assert.equal(placeLooksForeign({ name: 'China Doll', locality: 'Woolloomooloo' }), false)
  assert.equal(placeLooksForeign({ locality: 'Canada Bay' }), false)
  assert.equal(placeLooksForeign({ address: '10 France Street, Auburn NSW 2144' }), false)
  assert.equal(placeLooksForeign({ address: '2 Canada Bay, Concord NSW 2137' }), false)
  assert.equal(placeLooksForeign({ address: '8 Canada Boulevard, Smithfield NSW 2164' }), false)
  assert.equal(placeLooksForeign({ address: 'China Square, Dixon Street, Sydney NSW 2000' }), false)
  assert.equal(placeLooksForeign({ locality: 'New England' }), false)
  // The forms feeds actually use: abbreviations and foreign cities.
  assert.equal(placeLooksForeign({ address: '54 Courtenay Place, Wellington 6011, NZ' }), true)
  assert.equal(placeLooksForeign({ address: '1 Broadway, New York, USA' }), true)
  assert.equal(placeLooksForeign({ address: '12 France Street, Auckland 1010' }), true)
  assert.equal(placeLooksForeign({ region: 'Hong Kong' }), true)
  // NZ cities are caught by their postcodes even with no country word:
  // Wellington 6011 would otherwise resolve inside Perth's range.
  assert.equal(placeLooksForeign({ address: '1 Lambton Quay, Wellington 6011' }), true)
  assert.equal(placeLooksForeign({ address: '1 Trafalgar Street, Nelson 7010' }), true)
  assert.equal(placeLooksForeign({ address: '54 Courtenay Place, Wellington 6011, nz' }), true)
  assert.equal(placeLooksForeign({ region: 'nz' }), true)
  assert.equal(placeLooksForeign({ address: '10 Downing Street, London, UK SW1A 2AA' }), true)
  assert.equal(placeLooksForeign({ address: '1 Lambton Quay, Wellington (NZ)' }), true)
  // Australian namesakes and country-named streets stay Australian.
  assert.equal(placeLooksForeign({ address: 'Port of France, Sydney NSW 2000' }), false)
  assert.equal(placeLooksForeign({ address: 'Little India, Dixon Street, Sydney NSW 2000' }), false)
  assert.equal(placeLooksForeign({ locality: 'Little India' }), false)
  assert.equal(placeLooksForeign({ address: 'Glen Innes, New-England NSW 2370' }), false)
  assert.equal(placeLooksForeign({ address: 'Wellington Point, QLD 4160' }), false)
  assert.equal(placeLooksForeign({ address: 'Queenstown TAS 7467' }), false)
  assert.equal(placeLooksForeign({ address: 'Gisborne VIC 3437' }), false)
  // NZ names in street position are not foreign evidence either, and
  // the Australian Wellingtons sit outside the NZ city range.
  assert.equal(placeLooksForeign({ address: '700 Wellington Street, Perth WA 6000' }), false)
  assert.equal(placeLooksForeign({ address: '12 Napier Street, Fitzroy VIC 3065' }), false)
  assert.equal(placeLooksForeign({ address: '1 Smith Street, Wellington SA 5259' }), false)
  assert.equal(placeLooksForeign({ address: '5 Nelson Street, Hobart TAS 7000' }), false)
  // The comma-postcode format and a continent tail still read foreign.
  assert.equal(placeLooksForeign({ address: '99 Albert Street, Auckland, 1010' }), true)
  assert.equal(placeLooksForeign({ address: '1 Victoria Street, Hamilton 3204' }), true)
  assert.equal(placeLooksForeign({ address: '8 Rue de la Paix, Paris, France, Europe' }), true)
  // WA localities sharing NZ names, in their own postcode ranges.
  assert.equal(placeLooksForeign({ address: '1 Forest Road, Wellington Forest 6236' }), false)
  assert.equal(placeLooksForeign({ address: '1 Mill Road, Wellington Mills 6236' }), false)
  assert.equal(placeLooksForeign({ address: '1 River Road, Napier 6330' }), false)
  // A country segment followed by a bare postcode segment is foreign.
  assert.equal(placeLooksForeign({ address: 'Hauptstrasse 1, Berlin, Germany, 10115' }), true)
  assert.equal(placeLooksForeign({ address: '1 Rue de Rivoli, Paris, France, 75001' }), true)
})

test('the address state tail is the trailing state token, in code or full name', () => {
  assert.equal(addressStateTail('123 Pitt Street, Sydney NSW 2000'), 'NSW 2000')
  assert.equal(addressStateTail('1 Exhibition Street, Melbourne, Victoria 3000'), 'Victoria 3000')
  assert.equal(addressStateTail('Sydney, NSW, 2000'), 'NSW, 2000')
  // A street name containing a state word cannot fake the tail.
  assert.equal(addressStateTail('1 Victoria Road, Gladesville NSW 2061'), 'NSW 2061')
  assert.equal(addressStateTail('Victoria Park, WA 6100'), 'WA 6100')
  assert.equal(addressStateTail('Canberra, Australian Capital Territory 2601'), 'Australian Capital Territory 2601')
  assert.equal(addressStateTail('12 Smith Street'), null)
  assert.equal(addressStateTail(null), null)
})

test('query-city fallbacks refuse a venue that is positively elsewhere', () => {
  const eb = readFileSync(new URL('./sources/eventbrite.ts', import.meta.url), 'utf8')
  assert.match(eb, /placeLooksForeign/)
  assert.match(eb, /addressInOtherState\(addressStateTail\(address\), search\)/)
  const hx = readFileSync(new URL('./sources/humanitix.ts', import.meta.url), 'utf8')
  assert.match(hx, /placeLooksForeign\(placeInput\)/)
  // The foreign check must run before resolution in saveVertical, or a
  // foreign postcode inside an AU range files the listing first.
  assert.ok(hx.indexOf('placeLooksForeign(placeInput)') < hx.indexOf('cityFromPlace(placeInput)'))
  assert.match(hx, /addressStateTail\(loc\?\.address\)/)
  const oz = readFileSync(new URL('./sources/ticketing.ts', import.meta.url), 'utf8')
  // The Oztix state veto reads the feed's State field, never the locality.
  assert.match(oz, /addressInOtherState\(\[v\.State, v\.Postcode\]/)
  const tm = readFileSync(new URL('./ticketmaster.ts', import.meta.url), 'utf8')
  assert.match(tm, /toUpperCase\(\) !== 'AU'/)
})
