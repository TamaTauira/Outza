export interface CityDef {
  name: string
  state: string
  lat: number
  lng: number
  tz: string
  radiusKm: number
  eventbrite: string
  humanitix: string
  /** Matches venue/location text from national feeds (e.g. Frontier Touring) */
  match: RegExp
  /** Traditional Custodians of the land the city sits on */
  custodians: string
}

export const CITIES: CityDef[] = [
  { name: 'Sydney', state: 'NSW', lat: -33.8688, lng: 151.2093, tz: 'Australia/Sydney', radiusKm: 60, eventbrite: 'australia--sydney', humanitix: 'au--nsw--sydney', match: /sydney/i, custodians: 'Gadigal people of the Eora Nation' },
  { name: 'Melbourne', state: 'VIC', lat: -37.8136, lng: 144.9631, tz: 'Australia/Melbourne', radiusKm: 50, eventbrite: 'australia--melbourne', humanitix: 'au--vic--melbourne', match: /melbourne|naarm/i, custodians: 'Wurundjeri Woi-wurrung and Bunurong peoples of the Kulin Nation' },
  { name: 'Brisbane', state: 'QLD', lat: -27.4698, lng: 153.0251, tz: 'Australia/Brisbane', radiusKm: 40, eventbrite: 'australia--brisbane', humanitix: 'au--qld--brisbane', match: /brisbane|meanjin/i, custodians: 'Turrbal and Yuggera peoples' },
  { name: 'Gold Coast', state: 'QLD', lat: -28.0167, lng: 153.4, tz: 'Australia/Brisbane', radiusKm: 35, eventbrite: 'australia--gold-coast', humanitix: 'au--qld--gold-coast', match: /gold coast|surfers paradise|southport|broadbeach/i, custodians: 'Yugambeh language peoples, including the Kombumerri' },
  { name: 'Perth', state: 'WA', lat: -31.9523, lng: 115.8613, tz: 'Australia/Perth', radiusKm: 50, eventbrite: 'australia--perth', humanitix: 'au--wa--perth', match: /perth|boorloo|fremantle/i, custodians: 'Whadjuk Noongar people' },
  { name: 'Adelaide', state: 'SA', lat: -34.9285, lng: 138.6007, tz: 'Australia/Adelaide', radiusKm: 40, eventbrite: 'australia--adelaide', humanitix: 'au--sa--adelaide', match: /adelaide|tarntanya/i, custodians: 'Kaurna people' },
  { name: 'Canberra', state: 'ACT', lat: -35.2809, lng: 149.13, tz: 'Australia/Sydney', radiusKm: 35, eventbrite: 'australia--canberra', humanitix: 'au--act--canberra', match: /canberra|austl\.?\s*cap\.?\s*terr|australian capital territory/i, custodians: 'Ngunnawal and Ngambri peoples' },
  { name: 'Hobart', state: 'TAS', lat: -42.8821, lng: 147.3272, tz: 'Australia/Hobart', radiusKm: 35, eventbrite: 'australia--hobart', humanitix: 'au--tas--hobart', match: /hobart|nipaluna/i, custodians: 'muwinina people of lutruwita (Tasmania)' },
  { name: 'Darwin', state: 'NT', lat: -12.4634, lng: 130.8456, tz: 'Australia/Darwin', radiusKm: 35, eventbrite: 'australia--darwin', humanitix: 'au--nt--darwin', match: /darwin|garramilla/i, custodians: 'Larrakia people' },
]

export const CITY_NAMES = CITIES.map((c) => c.name)
export const DEFAULT_CITY = 'Sydney'
/** Empty string means "All of Australia" */
export const ALL_CITIES = ''

export const cityDef = (name: string | null | undefined): CityDef =>
  CITIES.find((c) => c.name === name) ?? CITIES[0]

export const cityLabel = (name: string) => (name ? name : 'All of Australia')

/**
 * Places the product knows how to file that are NOT selectable cities: they have
 * no route, no picker entry of their own, no footer link and no home-city option.
 * Newcastle is ingest-only: feeds collect it again and its events are filed as
 * 'Newcastle', but they surface on the Sydney board, which is the NSW Coast
 * region board (see REGION_MEMBERS). Wollongong is area-only: since the city
 * removal its listings file to Sydney, so the def survives purely as the centre
 * of the Illawarra area filter on that board.
 */
const NEWCASTLE_DEF: CityDef = { name: 'Newcastle', state: 'NSW', lat: -32.9283, lng: 151.7817, tz: 'Australia/Sydney', radiusKm: 35, eventbrite: 'australia--newcastle', humanitix: 'au--nsw--newcastle', match: /newcastle/i, custodians: 'Awabakal and Worimi peoples' }
const WOLLONGONG_DEF: CityDef = { name: 'Wollongong', state: 'NSW', lat: -34.4278, lng: 150.8931, tz: 'Australia/Sydney', radiusKm: 20, eventbrite: 'australia--wollongong', humanitix: 'au--nsw--wollongong', match: /\bwollongong\b|\billawarra\b(?!\s+(?:rd|road|st|street|hwy|highway|pde|parade|dr|drive)\b)/i, custodians: 'Dharawal people' }

/** Non-catalogue places whose listings are collected and filed under their own name. */
export const INGEST_ONLY_CITIES: CityDef[] = [NEWCASTLE_DEF]
/** Non-catalogue places kept only as the centre of a board area filter. */
export const AREA_ONLY_CITIES: CityDef[] = [WOLLONGONG_DEF]
/** Every place feeds iterate: the catalogue plus the ingest-only places. */
export const INGEST_CITIES: CityDef[] = [...CITIES, ...INGEST_ONLY_CITIES]
/** Every place def the product can name, catalogue or not. */
export const KNOWN_CITY_DEFS: CityDef[] = [...INGEST_CITIES, ...AREA_ONLY_CITIES]

/** Def for any filed city name, catalogue or not. Falls back to Sydney like cityDef. */
export const knownCityDef = (name: string | null | undefined): CityDef =>
  KNOWN_CITY_DEFS.find((c) => c.name === name) ?? CITIES[0]

/**
 * Region boards: a selectable city whose board also carries events filed under
 * the listed ingest-only cities. Sydney's board is the NSW Coast region board.
 */
export const REGION_MEMBERS: Record<string, string[]> = { Sydney: ['Newcastle'] }

/** The stored city names a city's board covers: itself plus its region members. */
export const boardCitiesFor = (cityName: string): string[] => [cityName, ...(REGION_MEMBERS[cityName] ?? [])]

/** Area-only places and the board their listings file to. Wollongong's have
 * filed to Sydney since the city removal; it is not a region member because
 * no rows carry its name. */
const AREA_ONLY_BOARDS: Record<string, string> = { Wollongong: 'Sydney' }

/**
 * The selectable board a known place belongs to: a catalogue city is its own
 * board, a region member rides its board city's board (Newcastle → Sydney),
 * and an area-only place files to its board above. Null for a name the
 * product does not know, so callers can tell "not a place" from a place.
 */
export function boardCityForPlace(name: string | null | undefined): string | null {
  if (!name) return null
  if (CITY_NAMES.includes(name)) return name
  for (const [board, members] of Object.entries(REGION_MEMBERS)) {
    if (members.includes(name)) return board
  }
  return AREA_ONLY_BOARDS[name] ?? null
}

/** Picker wording for one catalogue city: state eyebrow, display label, optional coverage line. */
export interface CityLabel {
  eyebrow: string
  label: string
  coverage?: string
}

export const CITY_LABELS: Record<string, CityLabel> = {
  Sydney: { eyebrow: 'NSW · THE HARBOUR STATE', label: 'Sydney & the NSW Coast', coverage: 'Includes Wollongong, the Illawarra, Newcastle & the Hunter' },
  Melbourne: { eyebrow: 'VIC · THE GARDEN STATE', label: 'Melbourne' },
  Brisbane: { eyebrow: 'QLD · THE SUNSHINE STATE', label: 'Brisbane' },
  'Gold Coast': { eyebrow: 'QLD · THE SUNSHINE STATE', label: 'Gold Coast' },
  Perth: { eyebrow: 'WA · THE WILDFLOWER STATE', label: 'Perth' },
  Adelaide: { eyebrow: 'SA · THE FESTIVAL STATE', label: 'Adelaide' },
  Canberra: { eyebrow: 'ACT · THE BUSH CAPITAL', label: 'Canberra' },
  Hobart: { eyebrow: 'TAS · THE APPLE ISLE', label: 'Hobart' },
  Darwin: { eyebrow: 'NT · THE TOP END', label: 'Darwin' },
}

/**
 * Display name for board and guide headings: the picker's display label for
 * the city, which for Sydney is its region name ('Sydney & the NSW Coast').
 * Every other catalogue city's label is its plain name, so only region
 * boards read differently.
 */
export const boardDisplayName = (name: string): string => CITY_LABELS[name]?.label ?? name

export const ACKNOWLEDGEMENT_OF_COUNTRY =
  'We acknowledge the Traditional Custodians of the lands across Australia on which the events listed here take place, and pay our respects to Elders past and present. Always was, always will be Aboriginal land.'

/** Short acknowledgement for a single city, or a national one when no city is selected. */
export function custodiansLine(name: string | null | undefined): string {
  const c = name ? KNOWN_CITY_DEFS.find((x) => x.name === name) : undefined
  return c
    ? `${c.name} events take place on the lands of the ${c.custodians}, the Traditional Custodians. We pay our respects to their Elders past and present.`
    : 'Events across Australia take place on the lands of many Aboriginal and Torres Strait Islander nations. We pay our respects to their Elders past and present.'
}

function placeNamePattern(extra: string[]): RegExp {
  const words = ['australia', 'cbd', 'city', 'inner city', 'online', 'virtual', ...CITIES.map((c) => c.name.toLowerCase()), ...extra]
  return new RegExp(`^(${words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})$`, 'i')
}

/** A venue or suburb that is only a catalogue city, a state, or a generic word. Built from CITIES. */
const GENERIC_PLACE = placeNamePattern(['nsw', 'vic', 'qld', 'wa', 'sa', 'tas', 'act', 'nt'])
const GENERIC_SUBURB = placeNamePattern([])

export function isGenericPlaceName(value: string | null | undefined): boolean {
  const text = value?.trim() ?? ''
  return !!text && GENERIC_PLACE.test(text)
}

export function isGenericSuburbName(value: string | null | undefined): boolean {
  const text = value?.trim() ?? ''
  return !!text && GENERIC_SUBURB.test(text)
}

/** Satellite city maps have to name every catalogue city. A new city fails here until its row exists. */
export function requireEveryCity(label: string, names: readonly string[]): void {
  const have = new Set(names)
  const missing = CITIES.map((city) => city.name).filter((name) => !have.has(name))
  if (missing.length) throw new Error(`${label} is missing ${missing.join(', ')}`)
}
/** True when the text actually points at the Sydney CBD, not merely "somewhere in Sydney". */
const CBD_EVIDENCE = /\b(cbd|town hall|martin place|wynyard|pitt street mall|hyde park)\b|\b2000\b/i
const STREET = /\b(st|rd|dr|ave|hwy|pde|ln|lane|cres|cct|blvd|street|road|drive|terrace|place|avenue|parade|way|court|close)\b\.?$/i

/** Best-effort suburb from an address like "12 Smith St, Coogee NSW 2034" or "Fitzroy, VIC 3065". */
export function suburbFromAddress(address: string | null | undefined): string | null {
  if (!address) return null
  const parts = address.split(',').map((p) => p.trim()).filter(Boolean)
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i].replace(/\b\d{4}\b/g, ' ').replace(/\b(NSW|VIC|QLD|WA|SA|TAS|ACT|NT|Australia)\b/ig, ' ').replace(/\s+/g, ' ').trim()
    if (!p || /\d/.test(p) || GENERIC_PLACE.test(p) || STREET.test(p)) continue
    return p
  }
  return null
}

function placeKey(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/^the\s+/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * True when a "suburb" value is really the venue's own name. A thin source
 * record (venue name + street name, nothing else) can file the venue name
 * as the suburb at ingest — suburbFromAddress returns a lone venue-name
 * segment as if it were a locality — and no surface may render it as one
 * (Ruthless Audit v4 H3: suburb "Zephyr" for the venue "Zephyr").
 */
export function suburbIsVenueName(suburb: string | null | undefined, venueName: string | null | undefined): boolean {
  const s = placeKey(suburb)
  const v = placeKey(venueName)
  return !!s && !!v && s === v
}

/**
 * Known suburb centroids for inner-city suburbs — the same known places
 * whose centroids lib/venue-place.ts carries in its POSTCODE / SUBURB
 * tables (plus the inner suburbs named in Ruthless Audit v4 H3: The
 * Rocks, Chippendale, Ultimo, Pyrmont). This table lives here, not in
 * lib/venue-place, because lib/place (its consumer, via the distance
 * gate) is bundled into client components while lib/venue-place pulls
 * in the server-only geocoder; lib/venue-place re-exports this lookup so
 * both modules agree on the one set of known centroids. Only suburbs
 * whose centroid sits within ~3 km of their city anchor are listed: a
 * stated place here IS a city-centre claim for distance purposes.
 */
const SUBURB_CENTROIDS: Record<string, { lat: number; lng: number }> = {
  'sydney|rocks': { lat: -33.86, lng: 151.209 },
  'sydney|surry hills': { lat: -33.886, lng: 151.211 },
  'sydney|darlinghurst': { lat: -33.878, lng: 151.219 },
  'sydney|potts point': { lat: -33.873, lng: 151.221 },
  'sydney|redfern': { lat: -33.893, lng: 151.204 },
  'sydney|glebe': { lat: -33.879, lng: 151.185 },
  'sydney|paddington': { lat: -33.884, lng: 151.226 },
  'sydney|chippendale': { lat: -33.886, lng: 151.201 },
  'sydney|ultimo': { lat: -33.879, lng: 151.196 },
  'sydney|pyrmont': { lat: -33.87, lng: 151.196 },
  'sydney|woolloomooloo': { lat: -33.874, lng: 151.221 },
  'sydney|haymarket': { lat: -33.879, lng: 151.205 },
  'melbourne|east melbourne': { lat: -37.816, lng: 144.986 },
  'melbourne|southbank': { lat: -37.823, lng: 144.962 },
  'melbourne|docklands': { lat: -37.815, lng: 144.946 },
  'melbourne|carlton': { lat: -37.795, lng: 144.967 },
  'melbourne|fitzroy': { lat: -37.799, lng: 144.978 },
  'melbourne|collingwood': { lat: -37.802, lng: 144.988 },
  'melbourne|south melbourne': { lat: -37.831, lng: 144.96 },
  'brisbane|brisbane city': { lat: -27.4698, lng: 153.0251 },
  'brisbane|fortitude valley': { lat: -27.457, lng: 153.035 },
  'brisbane|south brisbane': { lat: -27.475, lng: 153.017 },
  'brisbane|woolloongabba': { lat: -27.494, lng: 153.036 },
  'brisbane|west end': { lat: -27.482, lng: 153.01 },
  'perth|northbridge': { lat: -31.946, lng: 115.858 },
  'adelaide|north adelaide': { lat: -34.908, lng: 138.595 },
  'canberra|civic': { lat: -35.279, lng: 149.13 },
  'darwin|darwin city': { lat: -12.4634, lng: 130.8456 },
}

/** The known centroid for a suburb, or null when the codebase has none. */
export function knownSuburbCentroid(city: string | null | undefined, suburb: string | null | undefined): { lat: number; lng: number } | null {
  const c = (city ?? '').trim().toLowerCase()
  const k = placeKey(suburb)
  if (!c || !k) return null
  return SUBURB_CENTROIDS[`${c}|${k}`] ?? null
}

/**
 * Suburb to show. Stored "CBD" / the city name is a bad default when the address names a real suburb
 * (Coogee, Bankstown, …). A stored suburb equal to the venue name is not a
 * suburb at all: fall back to the suburb parsed from the structured
 * address, or null (callers then fall back to the city — the Venue record
 * carries no suburb field of its own).
 */
export function displaySuburb(suburb: string | null | undefined, address: string | null | undefined, city?: string | null, venueName?: string | null): string | null {
  const parsedRaw = suburbFromAddress(address)
  const parsed = parsedRaw && !suburbIsVenueName(parsedRaw, venueName) ? parsedRaw : null
  const storedRaw = suburb?.trim() || ''
  const stored = /austl\.?\s*cap\.?\s*terr|australian capital territory/i.test(storedRaw) ? 'Canberra' : storedRaw
  const generic = !stored || GENERIC_PLACE.test(stored) || (!!city && stored.toLowerCase() === city.trim().toLowerCase())
  const venueNamed = suburbIsVenueName(stored, venueName)
  if (parsed && (generic || /^cbd$/i.test(stored) || venueNamed)) return parsed
  // Stored "CBD" with a non-CBD address (Cronulla, Coogee, Bankstown, …) is a bad default.
  if (/^cbd$/i.test(stored) && !CBD_EVIDENCE.test(address ?? '')) return parsed
  if (venueNamed) return parsed
  return stored || null
}

/**
 * A venue named only after the city ("Sydney") is not a place. Prefer the suburb parsed
 * from the address, otherwise TBA, so the city name is not shown as the venue.
 */
const MEETING_POINT = /meet(?:ing)? point|please (?:meet|arrive)|in front of|outside the|corner of/i

export function tidyVenueName(venueName: string | null | undefined, address: string | null | undefined, city?: string | null): string {
  const venue = (venueName ?? '').replace(/\s+/g, ' ').trim().replace(/\b([A-Za-z][A-Za-z'’-]*)\s+\1\b/gi, '$1')
  const cityName = (city ?? '').trim()
  // The listing said the event is online. That is not the same as an unknown venue.
  if (/^(online|virtual)$/i.test(venue)) return venue.slice(0, 200)
  if (MEETING_POINT.test(venue) || venue.split(/\s+/).length > 12) {
    const suburb = suburbFromAddress(address)
    return (suburb || 'Meeting point').slice(0, 200)
  }
  const generic = !venue || /^(tba|tbc)$/i.test(venue) || GENERIC_PLACE.test(venue) || (!!cityName && venue.toLowerCase() === cityName.toLowerCase())
  if (!generic) return venue.slice(0, 200)
  const suburb = suburbFromAddress(address)
  if (suburb && (!cityName || suburb.toLowerCase() !== cityName.toLowerCase())) return suburb.slice(0, 200)
  return 'TBA'
}
