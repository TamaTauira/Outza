/**
 * Which city a venue string files to: a catalogue city, or an ingest-only place
 * (Newcastle) whose events surface on its region board.
 * City words ("Sydney", "Fremantle", "Naarm") win when the feed states them.
 * Venues whose names leave the city out (Afterpay Arena, Riverstage, Optus Stadium)
 * fall back to this alias list. A postcode or pin is used when the feed has one.
 * Two different cities in one string is left unresolved.
 */
import { INGEST_CITIES, requireEveryCity, type CityDef } from '@/lib/cities'

export type PlaceCityInput = {
  name?: string | null
  address?: string | null
  locality?: string | null
  region?: string | null
  postcode?: string | number | null
  lat?: number | string | null
  lng?: number | string | null
}

/**
 * Metro postcode ranges. A feed that gives a postcode and no city name still lands
 * in the right city. Ranges do not overlap: 4207 is Brisbane, 4208 is the Gold Coast.
 */
export const CITY_POSTCODES: Record<string, [number, number][]> = {
  Sydney: [[2000, 2249], [2500, 2534], [2555, 2574], [2740, 2786]],
  Newcastle: [[2280, 2310], [2318, 2324]],
  Canberra: [[2600, 2620], [2900, 2914]],
  Melbourne: [[3000, 3210], [3335, 3341], [3427, 3438], [3750, 3810], [3910, 3944], [3975, 3978]],
  Brisbane: [[4000, 4207], [4300, 4306], [4500, 4521]],
  'Gold Coast': [[4208, 4230]],
  Adelaide: [[5000, 5199]],
  Perth: [[6000, 6199]],
  Hobart: [[7000, 7055]],
  Darwin: [[800, 832]],
}

type VenueCityAlias = {
  city: string
  /** Distinctive venue, former, and precinct names. Matched as whole words. */
  names: string[]
}

/**
 * Names that identify a city without saying it.
 * Former names stay so a renamed room still files. Ambiguous names
 * (State Theatre, Festival Hall, Princess Theatre, Astor, Town Hall, Luna Park)
 * are left out: those need the feed to say which city.
 */
export const VENUE_CITY_ALIASES: VenueCityAlias[] = [
  {
    city: 'Sydney',
    names: [
      'Afterpay Arena',
      'Qudos Bank Arena',
      'Qudos Arena',
      'Qudos',
      'Allphones Arena',
      'Acer Arena',
      'SuperDome',
      'Super Dome',
      'Accor Stadium',
      'Stadium Australia',
      'ANZ Stadium',
      'Telstra Stadium',
      'Allianz Stadium',
      'Sydney Football Stadium',
      'CommBank Stadium',
      'Bankwest Stadium',
      'Western Sydney Stadium',
      'SCG',
      'Sydney Cricket Ground',
      'Hordern Pavilion',
      'The Hordern',
      'Hordern',
      'Enmore Theatre',
      'The Enmore Theatre',
      'The Enmore',
      'Enmore',
      'Factory Theatre',
      'The Factory Theatre',
      'Metro Theatre',
      'ICC Sydney',
      'ICC',
      'International Convention Centre Sydney',
      'International Convention Centre',
      'Sydney Olympic Park',
      'Homebush',
      'Moore Park',
      'Edwin Flack',
      'Darling Harbour Theatre',
      'Darling Harbour',
      'Pyrmont Theatre',
      'Pyrmont',
      'Aware Super Theatre',
      'First State Super Theatre',
      'TikTok Entertainment Centre',
      'Opera House',
      'Bennelong Point',
      'Bennelong',
      'Carriageworks',
      'City Recital Hall',
      'Oxford Art Factory',
      'Roundhouse',
      'Tumbalong Park',
      'Tumbalong',
      'Barangaroo',
      'Parramatta',
      'UNSW',
    ],
  },
  {
    city: 'Melbourne',
    names: [
      'Rod Laver Arena',
      'Rod Laver',
      'John Cain Arena',
      'Hisense Arena',
      'Vodafone Arena',
      'Margaret Court Arena',
      'Marvel Stadium',
      'Etihad Stadium',
      'Telstra Dome',
      'Docklands Stadium',
      'Colonial Stadium',
      'AAMI Park',
      'MCG',
      'Hamer Hall',
      'Palais Theatre',
      'Sidney Myer Music Bowl',
      'Myer Music Bowl',
      'Forum Theatre',
      'The Forum',
      'Forum',
      '170 Russell',
      'Corner Hotel',
      'Northcote Theatre',
      'The Night Cat',
    ],
  },
  {
    city: 'Brisbane',
    names: [
      'Riverstage',
      'Suncorp Stadium',
      'Lang Park',
      'The Gabba',
      'Gabba',
      'The Tivoli',
      'The Triffid',
      'Fortitude Music Hall',
      'The Fortitude Music Hall',
      'QPAC',
      'Queensland Performing Arts Centre',
      'Crowbar',
    ],
  },
  {
    city: 'Perth',
    names: [
      'Optus Stadium',
      'RAC Arena',
      'HBF Park',
      'HBF Stadium',
      'nib Stadium',
      'Challenge Stadium',
      'Red Hill Auditorium',
      'Ice Cream Factory',
      'Freo.Social',
      'Freo',
      'Kings Park',
    ],
  },
  {
    city: 'Adelaide',
    names: [
      'Thebarton Theatre',
      'Thebby',
      'Coopers Stadium',
      'Hindmarsh Stadium',
      'AAMI Stadium',
      'Hindley Street Music Hall',
      'Lion Arts Factory',
      'Lion Arts',
      'The Gov',
      'Governor Hindmarsh',
    ],
  },
  {
    city: 'Gold Coast',
    names: [
      'HOTA',
      'Home of the Arts',
      'Cbus Super Stadium',
      'Metricon Stadium',
      'Heritage Bank Stadium',
      'Robina Stadium',
    ],
  },
  {
    city: 'Sydney',
    names: [
      'WIN Stadium',
      'WIN Entertainment Centre',
      'Wollongong Stadium',
    ],
  },
  {
    city: 'Newcastle',
    names: [
      'McDonald Jones Stadium',
      'Hunter Stadium',
      'EnergyAustralia Stadium',
      'Ausgrid Stadium',
      'King Street Bandroom',
    ],
  },
  {
    city: 'Canberra',
    names: [
      'GIO Stadium',
      'AIS Arena',
      'Manuka Oval',
      'The Baso',
    ],
  },
  {
    city: 'Hobart',
    names: [
      'MyState Bank Arena',
      'Derwent Entertainment Centre',
      'Blundstone Arena',
      'Ninja Stadium',
      'Bellerive Oval',
      'Wrest Point',
      'Odeon Theatre',
    ],
  },
  {
    city: 'Darwin',
    names: [
      'TIO Stadium',
      'Marrara Oval',
      'Mindil Beach',
    ],
  },
]

function clean(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text || /^null$/i.test(text)) return ''
  return text
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value)
    if (Number.isFinite(n)) return n
  }
  return null
}

/** Equirectangular kilometres. Same check the ticket feeds used before this map existed. */
function km(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const r = Math.PI / 180
  const x = (bLng - aLng) * r * Math.cos(((aLat + bLat) / 2) * r)
  const y = (bLat - aLat) * r
  return Math.sqrt(x * x + y * y) * 6371
}

function fold(text: string): string {
  const inner = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()
  return inner ? ` ${inner} ` : ''
}

function hasPhrase(folded: string, phrase: string): boolean {
  const inner = phrase.toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (inner.length < 3) return false
  return folded.includes(` ${inner} `)
}

/** The city word that sits latest in the text. "Venue, Melbourne" beats an earlier "Sydney". */
export function cityMentioned(text: string | null | undefined): CityDef | null {
  const hay = clean(text)
  if (!hay) return null
  let best: { city: CityDef; at: number } | null = null
  for (const city of INGEST_CITIES) {
    const found = hay.match(city.match)
    if (!found || found.index == null) continue
    if (!best || found.index >= best.at) best = { city, at: found.index }
  }
  return best?.city ?? null
}

export function cityFromPostcode(postcode: string | number | null | undefined): CityDef | null {
  const raw = clean(postcode)
  const match = raw.match(/^0?(\d{3,4})$/)
  if (!match) return null
  const pc = parseInt(match[1], 10)
  if (!Number.isFinite(pc)) return null
  const name = Object.keys(CITY_POSTCODES).find((city) => CITY_POSTCODES[city].some(([a, b]) => pc >= a && pc <= b))
  return name ? INGEST_CITIES.find((c) => c.name === name) ?? null : null
}

function nearestCity(lat: number, lng: number, accept: (city: CityDef, distanceKm: number) => boolean): CityDef | null {
  let best: { city: CityDef; distanceKm: number } | null = null
  for (const city of INGEST_CITIES) {
    const distanceKm = km(lat, lng, city.lat, city.lng)
    if (!accept(city, distanceKm)) continue
    if (!best || distanceKm < best.distanceKm) best = { city, distanceKm }
  }
  return best?.city ?? null
}

/** The nearest filed city (catalogue or ingest-only) whose radius contains the pin. One pin is one city. */
export function cityFromCoords(lat: unknown, lng: unknown): CityDef | null {
  const a = numberOrNull(lat)
  const b = numberOrNull(lng)
  if (a == null || b == null || !(a || b)) return null
  return nearestCity(a, b, (city, distanceKm) => distanceKm <= city.radiusKm)
}

/**
 * Feeds keep a listing that sits just outside the query radius.
 * When two queries could both see it, the nearer centre wins, so it is not stored twice.
 */
export const INGEST_RADIUS_SLACK_KM = 40

export function cityForIngest(lat: number, lng: number): CityDef | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !(lat || lng)) return null
  return cityFromCoords(lat, lng) ?? nearestCity(lat, lng, (city, distanceKm) => distanceKm <= city.radiusKm + INGEST_RADIUS_SLACK_KM)
}

// A country (or foreign city) word counts only in country position —
// at the end of the text, before a comma, or before a postcode — which
// is where an address puts its country. That is what keeps Australian
// street and place names that contain the same words (France Street,
// Canada Bay, Canada Boulevard, China Square) from reading as foreign,
// while "…, Wellington 6011, New Zealand" and "Auckland 1010" still do.
// "Wales" is deliberately absent (New South Wales), and "England" is
// matched only when it is not the New England region of NSW.
// A country or foreign-city word is evidence only in COUNTRY POSITION:
// it OPENS a segment of the place text (the text start, or right after
// a comma) and is followed by the segment's end, the text's end
// (optionally past one continent segment), or a postcode. Opening a
// segment is what separates a stated country from a street or precinct
// word: "Port of France, Sydney", "Little India, Dixon Street" and
// "China Square" never qualify, while "…, Wellington 6011, New
// Zealand", "Paris, France, Europe" and a region of "Hong Kong" do.
const FOREIGN_PLACE = /(?:^|,\s*)(new zealand|aotearoa|united states|united kingdom|scotland|hong kong|ireland|france|germany|italy|spain|portugal|netherlands|japan|china|canada|india|singapore|malaysia|indonesia|thailand|vietnam|philippines|fiji|south africa|brazil|mexico|argentina|chile|auckland|christchurch|dunedin)\b(?=\s*(?:,\s*$|$|\d|,\s*(europe|asia|africa|oceania|north america|south america|middle east)\s*$|,\s*\d{4,5}\s*$))/i
const FOREIGN_ABBR = /\b(NZ|USA|UK)\b(?=\s*(?:,\s*$|$|\d|[A-Z]{1,2}\d))/
const FOREIGN_ABBR_END = /\b(nz|usa|uk)\s*$/i

// England counts only as a segment of its own and never as the back
// half of "New England" (the NSW region — spelling variants are
// normalised before this runs).
function englandForeign(text: string): boolean {
  for (const match of text.matchAll(/england\b/gi)) {
    const before = text.slice(0, match.index).replace(/\s+$/, '')
    if (/new$/i.test(before)) continue
    if (before !== '' && !before.endsWith(',')) continue
    // And the word must close its segment (or precede a postcode):
    // "England Street" is a street, not a country.
    const after = text.slice(match.index + 'england'.length).trim()
    if (after === '' || after.startsWith(',') || /^\d/.test(after)) return true
  }
  return false
}

// New Zealand cities, matched in LOCALITY POSITION: the city opens a
// segment of the place text and its postcode follows in that segment
// (or as the whole next segment — "Auckland, 1010"), or the city is a
// locality/region field of its own and a postcode in range appears
// anywhere in the text. Street names never qualify ("700 Wellington
// Street, Perth" is RAC Arena; "Napier Street, Fitzroy" is Melbourne).
// Ranges guard the Australian namesakes: Wellington NSW 2820 and
// Wellington SA 5259, Queenstown TAS 7467, Gisborne VIC 3437 and
// Hamilton VIC 3300 all sit outside their city's NZ range (Wellington
// city is 6xxx; the 5xxx Wellington-region towns file under their own
// names — Lower Hutt, Porirua).
const NZ_CITY_POSTCODE: [RegExp, RegExp][] = [
  // Wellington CITY postcodes only (6011–6199): WA's Wellington Forest
  // and Wellington Mills (6236) and the 5xxx Wellington-region towns
  // sit outside it, as do Wellington NSW 2820 and Wellington SA 5259.
  [/wellington/i, /^6[01]\d{2}$/],
  [/nelson/i, /^70\d{2}$/],
  [/queenstown/i, /^93\d{2}$/],
  [/gisborne/i, /^40\d{2}$/],
  [/hamilton/i, /^32\d{2}$/],
  // Napier NZ is 41xx; Napier WA (near Albany) is 6330.
  [/napier/i, /^41\d{2}$/],
  [/(auckland|christchurch|dunedin|tauranga|palmerston north|whangārei|whangarei|invercargill|rotorua|new plymouth|whanganui)/i, /^\d{4}$/],
]

function nzCityPostcode(fields: string[], segments: string[]): boolean {
  for (const [city, range] of NZ_CITY_POSTCODE) {
    for (let i = 0; i < segments.length; i++) {
      const at = segments[i].search(city)
      if (at < 0 || segments[i].slice(0, at).trim() !== '') continue
      const inSegment = segments[i].slice(at).match(/\b(\d{4})\b/)?.[1]
      const nextSegment = /^\d{4}$/.test(segments[i + 1] ?? '') ? segments[i + 1] : null
      const postcode = inSegment ?? nextSegment
      if (postcode && range.test(postcode)) return true
    }
    // The city as a whole locality/region field, postcode elsewhere.
    const wholeField = new RegExp(`^(?:${city.source})$`, 'i')
    if (fields.some((field) => wholeField.test(field.trim()))) {
      const anyPostcode = segments.join(' ').match(/\b(\d{4})\b/)?.[1]
      if (anyPostcode && range.test(anyPostcode)) return true
    }
  }
  return false
}

/**
 * Positive evidence that a place is outside Australia, from the address
 * words a feed gives when there is no pin to file by. The venue name is
 * never evidence (a touring company is not a place), and an Australian
 * town the catalogue cannot resolve stays unproven, never foreign. This
 * can only veto a fallback filing — never create one.
 */
export function placeLooksForeign(input: PlaceCityInput = {}): boolean {
  const fields = [input.address, input.locality, input.region].filter(Boolean) as string[]
  // A field that IS a country abbreviation ("region: nz") is decisive.
  if (fields.some((field) => /^(nz|usa|uk)$/i.test(field.trim()))) return true
  // Normalise before matching: parentheses and hyphen/space variants of
  // "New England" must not change the answer.
  const text = fields
    .join(', ')
    .replace(/[()]/g, ' ')
    .replace(/new\s*-?\s*england/gi, 'new england')
    .replace(/\s+/g, ' ')
  const segments = text.split(',').map((segment) => segment.trim()).filter(Boolean)
  return FOREIGN_PLACE.test(text) || englandForeign(text) || FOREIGN_ABBR.test(text) || FOREIGN_ABBR_END.test(text) || nzCityPostcode(fields, segments)
}

requireEveryCity('postcode ranges', Object.keys(CITY_POSTCODES))

function labelledPostcode(text: string): string | null {
  const matches = [...text.matchAll(/\b(?:NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\s+(0?\d{3,4})\b/gi)]
  return matches.length ? matches[matches.length - 1][1] : null
}

/** Cities whose venue aliases appear in the text. One entry per city. */
export function aliasCities(text: string | null | undefined): string[] {
  const folded = fold(clean(text))
  if (!folded) return []
  const found: string[] = []
  for (const group of VENUE_CITY_ALIASES) {
    if (group.names.some((name) => hasPhrase(folded, name))) found.push(group.city)
  }
  return found
}

/**
 * Resolve a feed place to the city it files under (a catalogue city, or an
 * ingest-only place such as Newcastle).
 * Order matches the ticket feeds: pin, then postcode, then a stated city, then the venue alias.
 * A stated city beats an alias, so "Hordern Pavilion, Melbourne" stays Melbourne.
 */
export function cityFromPlace(input: PlaceCityInput = {}): CityDef | null {
  const name = clean(input.name)
  const address = clean(input.address)
  const locality = clean(input.locality)
  const region = clean(input.region)
  const pinned = cityFromCoords(input.lat, input.lng)
  if (pinned) return pinned
  const coded = cityFromPostcode(input.postcode)
    ?? cityFromPostcode(labelledPostcode([address, locality, region, name, clean(input.postcode)].filter(Boolean).join(' ')))
  if (coded) return coded
  const stated = cityMentioned([locality, region, address].filter(Boolean).join(' ')) ?? cityMentioned(name)
  if (stated) return stated
  const aliased = aliasCities([name, address, locality, region].filter(Boolean).join(' '))
  if (aliased.length !== 1) return null
  return INGEST_CITIES.find((c) => c.name === aliased[0]) ?? null
}
