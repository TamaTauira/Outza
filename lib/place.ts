import { knownSuburbCentroid, suburbFromAddress, suburbIsVenueName } from '@/lib/cities'

/** One place formatter for cards, itinerary stops, maps, event pages and email. */

export type PlaceParts = {
  venueName?: string | null
  venueAddress?: string | null
  suburb?: string | null
  city?: string | null
}

function tidy(value?: string | null): string {
  return (value ?? '').replace(/\s+/g, ' ').trim()
}

function same(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase()
}

function has(hay: string, needle: string): boolean {
  return !!needle && hay.toLowerCase().includes(needle.toLowerCase())
}

/** "Hobart Hobart High" → "Hobart High". */
export function collapseRepeatedWords(value: string): string {
  return tidy(value).replace(/\b([A-Za-z][A-Za-z'’-]*)\s+\1\b/gi, '$1')
}

function stripName(address: string, name: string): string {
  let next = tidy(address)
  const token = tidy(name)
  if (!next || !token) return next
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  next = next.replace(new RegExp(`^${escaped}\\b[\\s,·\\-–]*`, 'i'), '')
  next = next.replace(new RegExp(`[\\s,·\\-–]*\\b${escaped}\\b`, 'gi'), '')
  return tidy(next.replace(/(?:,\s*){2,}/g, ', ').replace(/^,\s*|,\s*$/g, ''))
}

/** "The Rocks · The Rocks" → "The Rocks". */
export function formatVenueLine(parts: PlaceParts): string {
  const city = tidy(parts.city)
  const venue = collapseRepeatedWords(parts.venueName ?? '')
  const suburb = collapseRepeatedWords(parts.suburb ?? '')
  const venueOk = !!venue && !same(venue, city)
  const suburbOk = !!suburb && !same(suburb, city) && !(venueOk && (same(suburb, venue) || has(venue, suburb)))
  return [venueOk ? venue : '', suburbOk ? suburb : ''].filter(Boolean).join(' · ')
}

/**
 * One postal line. A venue the address already starts with is not repeated,
 * and a suburb equal to the venue is dropped.
 */
export function formatAddress(parts: PlaceParts): string {
  const city = tidy(parts.city)
  const venue = collapseRepeatedWords(parts.venueName ?? '')
  const suburb = collapseRepeatedWords(parts.suburb ?? '')
  const address = stripName(collapseRepeatedWords(parts.venueAddress ?? ''), venue)
  const bits: string[] = []
  const push = (value: string) => {
    const v = tidy(value)
    if (!v) return
    if (bits.some((b) => same(b, v) || has(b, v))) return
    bits.push(v)
  }
  if (venue && !same(venue, city)) push(venue)
  push(address)
  if (suburb && !same(suburb, venue) && !same(suburb, city)) push(suburb)
  if (city) push(city)
  return bits.join(', ')
}

/** One address line, without repeating the venue, suburb or city. */
export function placeLine(parts: PlaceParts): string {
  return formatAddress(parts)
}

/** The street line under a venue name. A copy of that name at the start is dropped. */
export function addressBesideVenue(address?: string | null, venue?: string | null): string {
  const line = tidy(address)
  const name = tidy(venue)
  if (!line || !name) return line
  if (same(line, name)) return ''
  if (line.toLowerCase().startsWith(name.toLowerCase())) {
    return tidy(line.slice(name.length).replace(/^[\s,·\-–]+/, ''))
  }
  return line
}

const NOT_A_PLACE = /^(?:online|virtual|zoom|livestream|live[\s-]?stream|webinar|tba|tbc|to be announced|to be confirmed)(?:\b|[,])/i
const STREETISH = /\d|\b(?:st|street|rd|road|ave|avenue|dr|drive|ln|lane|pl|place|pde|parade|way|hwy|highway|cct|circuit|tce|terrace|cres|crescent|court|ct|blvd|boulevard|esplanade|wharf|pier|square)\b/i

export function mapsDirectionsUrl(input: {
  latitude?: number | null
  longitude?: number | null
  venueAddress?: string | null
  venueName?: string | null
  suburb?: string | null
  city?: string | null
}): string | null {
  const address = (input.venueAddress ?? '').trim()
  const name = (input.venueName ?? '').trim()
  if (NOT_A_PLACE.test(address) || (!address && NOT_A_PLACE.test(name))) return null
  const lat = input.latitude
  const lng = input.longitude
  const pinOk = typeof lat === 'number' && typeof lng === 'number' && Number.isFinite(lat) && Number.isFinite(lng)
    && lat < -9 && lat > -45 && lng > 110 && lng < 160
    && !(Math.abs(lat + 33.6) < 0.02 && Math.abs(lng - 150.75) < 0.02)
  const withCity = (line: string) => {
    const bits = [line]
    if (input.suburb && !line.toLowerCase().includes(input.suburb.toLowerCase())) bits.push(input.suburb)
    if (input.city && !line.toLowerCase().includes(input.city.toLowerCase())) bits.push(input.city)
    return bits.join(', ')
  }
  let destination = ''
  if (address && STREETISH.test(address)) destination = withCity(address)
  else if (pinOk && lat != null && lng != null) destination = `${lat},${lng}`
  else if (address) destination = withCity(address)
  if (!destination) return null
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`
}

const AU_STATES = ['NSW', 'VIC', 'QLD', 'SA', 'WA', 'TAS', 'NT', 'ACT'] as const

/**
 * H4 (Ruthless Audit v3): the one normalised address line for the event
 * page's details card — "<street>, <Suburb> <STATE> <postcode>". The raw
 * source address is cleaned (venue name stripped, state/postcode lifted
 * out of the street segments, suburb/city segments dropped) and the
 * suburb, state and postcode are appended exactly once, in that order.
 * A postcode is only ever shown when the source address carried one;
 * the state falls back to the caller-supplied state for the event's city.
 */
export function normalisedAddressLine(parts: PlaceParts & { state?: string | null }): string {
  const suburb = collapseRepeatedWords(parts.suburb ?? '')
  const city = tidy(parts.city)
  // N3 (Ruthless Audit v5): when the "venue name" is itself a street
  // address ("10 Phillip St"), it is not a name prefix to strip from the
  // address — it IS the street segment. Stripping it consumed the only
  // street segment in the address, and venueNameLine then suppressed the
  // name line as a duplicate of the (now suburb-only) address line, so
  // the details card fell back to suburb-only ("CBD NSW 2000") while the
  // record held the full street address all along. A street-like name is
  // therefore never stripped here; venueNameLine still suppresses the
  // duplicate name line above the surviving address line (H4(c) intact).
  const raw = addressBesideVenue(parts.venueAddress, looksLikeStreetAddress(parts.venueName) ? null : parts.venueName)
  if (!raw) return ''
  // The postcode is anchored to its real position — directly after the
  // state, or trailing at the very end of the address (red Attack 4). A
  // 4-digit street number ("1234 Darling St") is never a postcode, and
  // the segment cleaner below strips only the state+postcode tail and a
  // trailing postcode, never a 4-digit number mid-address.
  const postcode = raw.match(/\b(?:NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\s+(\d{4})\b/i)?.[1] ?? raw.match(/\b(\d{4})\s*$/)?.[1] ?? ''
  const stateInRaw = raw.match(new RegExp(`\\b(${AU_STATES.join('|')})\\b`))?.[1] ?? ''
  const state = stateInRaw || tidy(parts.state ?? '')
  const segments = raw
    .replace(/\b(?:NSW|VIC|QLD|SA|WA|TAS|NT|ACT)\b\s*\d{0,4}/gi, ' ')
    .replace(/\b\d{4}\b\s*$/, ' ')
    .replace(/\bAustralia\b/gi, ' ')
    .split(',')
    .map((segment) => collapseRepeatedWords(segment))
    .filter((segment) => {
      if (!segment) return false
      if (suburb && same(segment, suburb)) return false
      if (city && same(segment, city)) return false
      return true
    })
  const locality = suburb || city
  const tail = [locality, state, postcode].filter(Boolean).join(' ')
  return [...segments, tail].filter(Boolean).join(', ')
}

const STREET_TYPE = /\b(?:st|street|rd|road|ave|avenue|dr|drive|ln|lane|pl|place|pde|parade|way|hwy|highway|cct|circuit|tce|terrace|cres|crescent|court|ct|blvd|boulevard|esplanade|wharf|pier|square)\b/i

/**
 * True when a "venue name" is really a street address. Tightened in the
 * B09 fix round (red Attack 5): the raw STREETISH pattern fires on any
 * digit OR any street-type word, which silently stripped the follow chip
 * from real venues — Federation Square (square), The Wharf Theatre
 * (wharf), The Street Theatre (street), The 606 Club (a bare digit). An
 * address needs BOTH halves of an address: a number AND a street-type
 * word ("3/323 Darling St", "323 Darling Street #7"). A name with only
 * one half is a venue name, however street-flavoured it sounds.
 */
export function looksLikeStreetAddress(value?: string | null): boolean {
  const text = tidy(value ?? '')
  if (!text) return false
  return /\d/.test(text) && STREET_TYPE.test(text)
}

/**
 * H4(c), fix round 2: the venue NAME line for the details card. When the
 * "venue name" is itself a street address AND a normalised address line
 * exists, the name line is suppressed — otherwise the premises print
 * twice, once as the name and once as its own address ("3/323 Darling St"
 * above "323 Darling Street #7, Balmain NSW 2041", the BJWC case the rig
 * caught). A genuine venue name always survives, and an address-like name
 * still stands when there is no address line to stand in for it.
 */
export function venueNameLine(venueName?: string | null, addressLine?: string | null): string {
  const name = tidy(venueName ?? '')
  if (!name) return ''
  if (tidy(addressLine ?? '') && looksLikeStreetAddress(name)) return ''
  return name
}

/** Great-circle distance in kilometres between two coordinate pairs. */
export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (deg: number) => (deg * Math.PI) / 180
  const dLat = rad(b.lat - a.lat)
  const dLng = rad(b.lng - a.lng)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2
  return 6371 * 2 * Math.asin(Math.sqrt(h))
}

/** "3.2 km" under 10 km, whole kilometres above. */
export function formatDistanceKm(km: number): string {
  if (!Number.isFinite(km) || km < 0) return ''
  return km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`
}

/**
 * A listing whose own stated place is the city centre (suburb "CBD" or the
 * city itself, or an address whose locality is the city / CBD) cannot be
 * further than this from the centre anchor. A pin beyond it contradicts
 * the listing's own geography — a bad geocode, not a real distance
 * (Ruthless Audit v4 H3: a Sussex Street rooftop rendering "38 km from the
 * Sydney city centre" off a pin 38 km WSW of the CBD).
 */
export const CENTRE_CLAIM_MAX_KM = 10

/**
 * The one decision behind the "distance from the city centre" line.
 * Returns the haversine distance from the pin to the city centre anchor,
 * or null when there is no pin — or when the pin contradicts the
 * listing's own stated centre place, in which case the line must not
 * render a distance at all. Listings that claim no centre place keep
 * their true distance, however far out they are.
 */
export function cityCentreDistanceKm(input: {
  pin?: { lat: number; lng: number } | null
  centre: { lat: number; lng: number }
  suburb?: string | null
  venueAddress?: string | null
  city?: string | null
  venueName?: string | null
}): number | null {
  const pin = input.pin
  if (!pin || !Number.isFinite(pin.lat) || !Number.isFinite(pin.lng)) return null
  const km = distanceKm(pin, input.centre)
  const city = (input.city ?? '').trim().toLowerCase()
  const suburb = (input.suburb ?? '').trim()
  const locality = suburbFromAddress(input.venueAddress) ?? ''
  const isCentrePlace = (name: string) => /^cbd$/i.test(name) || (!!city && name.toLowerCase() === city)
  // The address-side claim rests on the address's parsed locality — the
  // segment suburbFromAddress returns — never on any bare segment: a
  // Parramatta feed address in the shape "…, Parramatta NSW 2150,
  // Sydney, Australia" parses to Parramatta and claims nothing, so its
  // true ~20 km distance still renders (v4 H3 fix round 2).
  let addressClaims = isCentrePlace(locality)
  if (!addressClaims && suburbIsVenueName(locality, input.venueName)) {
    // The parsed locality was discarded as the venue's own name (the
    // as-stored Zephyr record: "Zephyr, Sussex Street, Sydney NSW,
    // Australia" parses to "Zephyr"). The address's remaining locality
    // segment is the city itself, so the centre claim survives through
    // the venueName-discarded path.
    const segments = (input.venueAddress ?? '')
      .split(',')
      .map((segment) => segment.replace(/\b\d{4}\b/g, ' ').replace(/\b(?:NSW|VIC|QLD|SA|WA|TAS|ACT|NT|Australia)\b/gi, ' ').replace(/\s+/g, ' ').trim().toLowerCase())
    addressClaims = segments.some((segment) => segment === 'cbd' || (!!city && segment === city))
  }
  // Inner suburbs are centre claims too: a stated place whose known
  // centroid (lib/cities knownSuburbCentroid, the same known places
  // lib/venue-place carries) sits within ~3 km of the city anchor
  // cannot be tens of kilometres from the centre — a pin that says
  // otherwise is the same bad geocode, whatever the suburb is called.
  const nearCentre = (name: string) => {
    const centroid = knownSuburbCentroid(input.city, name)
    return !!centroid && distanceKm(centroid, input.centre) <= 3
  }
  const claimsCentre =
    isCentrePlace(suburb) ||
    addressClaims ||
    nearCentre(suburb) ||
    nearCentre(locality)
  if (claimsCentre && km > CENTRE_CLAIM_MAX_KM) return null
  return km
}
