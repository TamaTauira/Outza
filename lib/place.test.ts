import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addressBesideVenue, cityCentreDistanceKm, collapseRepeatedWords, distanceKm, formatAddress, formatDistanceKm, formatVenueLine, looksLikeStreetAddress, normalisedAddressLine, placeLine, venueNameLine } from './place'

test('venue and suburb are not repeated', () => {
  assert.equal(formatVenueLine({ venueName: 'The Rocks', suburb: 'The Rocks', city: 'Sydney' }), 'The Rocks')
  assert.equal(formatVenueLine({ venueName: 'Martin Place', suburb: 'Martin Place', city: 'Sydney' }), 'Martin Place')
  assert.equal(formatVenueLine({ venueName: 'The Rocks', suburb: 'Dawes Point', city: 'Sydney' }), 'The Rocks · Dawes Point')
})

test('an address that already starts with the venue drops the copy', () => {
  assert.equal(
    formatAddress({
      venueName: 'Martin Place',
      venueAddress: 'Martin Place, Sydney NSW 2000',
      suburb: 'CBD',
      city: 'Sydney',
    }),
    'Martin Place, Sydney NSW 2000, CBD',
  )
  assert.equal(
    placeLine({
      venueName: 'The Rocks',
      venueAddress: 'The Rocks, 1 Hickson Rd, Dawes Point NSW 2000, The Rocks',
      suburb: 'The Rocks',
      city: 'Sydney',
    }),
    'The Rocks, 1 Hickson Rd, Dawes Point NSW 2000, Sydney',
  )
})

test('a detail address does not repeat the venue already shown', () => {
  assert.equal(addressBesideVenue('57 Denison St, Camperdown NSW 2050, Australia', '57 Denison St'), 'Camperdown NSW 2050, Australia')
  assert.equal(addressBesideVenue("St Joseph's College, Mark Street, Hunters Hill, 2110, NSW", "St Joseph's College, Mark Street"), 'Hunters Hill, 2110, NSW')
  assert.equal(addressBesideVenue('2/10 Brompton St, Marrickville NSW 2042', 'Heaps Normal Health Club'), '2/10 Brompton St, Marrickville NSW 2042')
  assert.equal(addressBesideVenue('Heaps Normal Health Club', 'Heaps Normal Health Club'), '')
})

test('a doubled city token in a venue name collapses', () => {
  assert.equal(collapseRepeatedWords('Hobart Hobart City High School'), 'Hobart City High School')
})

test('the normalised address line renders street, suburb, state and postcode once (H4)', () => {
  assert.equal(
    normalisedAddressLine({ venueName: 'Art Gallery', venueAddress: '3/323 Darling St', suburb: 'Balmain', city: 'Sydney', state: 'NSW' }),
    '3/323 Darling St, Balmain NSW',
  )
  assert.equal(
    normalisedAddressLine({ venueName: 'Art Gallery', venueAddress: '323 Darling Street #7, Balmain NSW 2041', suburb: 'Balmain', city: 'Sydney', state: 'NSW' }),
    '323 Darling Street #7, Balmain NSW 2041',
  )
  assert.equal(
    normalisedAddressLine({ venueName: 'Heaps Normal Health Club', venueAddress: '2/10 Brompton St, Marrickville NSW 2042', suburb: 'Marrickville', city: 'Sydney', state: 'NSW' }),
    '2/10 Brompton St, Marrickville NSW 2042',
  )
  assert.equal(normalisedAddressLine({ venueAddress: '', suburb: 'Balmain', city: 'Sydney', state: 'NSW' }), '')
})

test('a street address is not a followable venue name (H4)', () => {
  assert.equal(looksLikeStreetAddress('3/323 Darling St'), true)
  assert.equal(looksLikeStreetAddress('323 Darling Street #7'), true)
  assert.equal(looksLikeStreetAddress('Art Gallery of NSW'), false)
  assert.equal(looksLikeStreetAddress('The Enmore Theatre'), false)
  assert.equal(looksLikeStreetAddress(''), false)
})

test('real venues with street-flavoured names keep their follow chip (B09 fix, red Attack 5)', () => {
  // One half of an address is not an address: a street-type word alone,
  // or a number alone, is a venue name.
  assert.equal(looksLikeStreetAddress('Federation Square'), false)
  assert.equal(looksLikeStreetAddress('The Wharf Theatre'), false)
  assert.equal(looksLikeStreetAddress('The Street Theatre'), false)
  assert.equal(looksLikeStreetAddress('King Street Wharf'), false)
  assert.equal(looksLikeStreetAddress('The 606 Club'), false)
  assert.equal(looksLikeStreetAddress('Studio 54'), false)
  assert.equal(looksLikeStreetAddress('Bar 83'), false)
  // Both halves together still suppress.
  assert.equal(looksLikeStreetAddress('1 Wharf Street'), true)
  assert.equal(looksLikeStreetAddress('54 Pier Road'), true)
})

test('a 4-digit street number is not a postcode (B09 fix, red Attack 4)', () => {
  assert.equal(
    normalisedAddressLine({ venueName: 'Gallery', venueAddress: '1234 Darling St, Balmain', suburb: 'Balmain', city: 'Sydney', state: 'NSW' }),
    '1234 Darling St, Balmain NSW',
  )
  // A trailing postcode still lifts, and a state-anchored one still wins.
  assert.equal(
    normalisedAddressLine({ venueName: 'Gallery', venueAddress: '1234 Darling St, Balmain 2041', suburb: 'Balmain', city: 'Sydney', state: 'NSW' }),
    '1234 Darling St, Balmain NSW 2041',
  )
})

test('distance formats under and over 10 km (H4)', () => {
  assert.equal(formatDistanceKm(3.24), '3.2 km')
  assert.equal(formatDistanceKm(12.6), '13 km')
  const km = distanceKm({ lat: -33.8688, lng: 151.2093 }, { lat: -33.8568, lng: 151.2153 })
  assert.ok(km > 1 && km < 2, `Sydney CBD to Circular Quay should be ~1.4 km, got ${km}`)
})

test('a venue name that is a street address does not print above its own address (H4 fix round 2)', () => {
  // The BJWC case the rig caught: venue name "3/323 Darling St" rendered
  // as a name line directly above its own normalised address — the same
  // premises twice, in two forms.
  const address = normalisedAddressLine({ venueName: '3/323 Darling St', venueAddress: '323 Darling Street #7, Balmain NSW 2041', suburb: 'Balmain', city: 'Sydney', state: 'NSW' })
  assert.equal(address, '323 Darling Street #7, Balmain NSW 2041')
  assert.equal(venueNameLine('3/323 Darling St', address), '')
  // A genuine venue name still prints above its address.
  assert.equal(venueNameLine('Sydney Lyric Theatre', '55 Pirrama Rd, Pyrmont NSW 2009'), 'Sydney Lyric Theatre')
  // With no address line, an address-like name is the only location
  // information there is — it stands rather than leaving the card blank.
  assert.equal(venueNameLine('3/323 Darling St', ''), '3/323 Darling St')
  assert.equal(venueNameLine('', address), '')
  assert.equal(venueNameLine(null, address), '')
})

test('city-centre distance gate: a centre claim caps a contradictory pin (v4 H3)', () => {
  const sydneyCentre = { lat: -33.8688, lng: 151.2093 }
  // The poisoned Zephyr pin: ~38 km WSW of the centre, while the listing's
  // own address locality is the city itself. No distance may render.
  const zephyrPin = { lat: -33.9221625, lng: 150.8018332 }
  assert.equal(
    cityCentreDistanceKm({ pin: zephyrPin, centre: sydneyCentre, suburb: 'Sydney', venueAddress: 'Zephyr, Sussex Street, Sydney NSW, Australia', city: 'Sydney' }),
    null,
  )
  assert.equal(
    cityCentreDistanceKm({ pin: zephyrPin, centre: sydneyCentre, suburb: 'CBD', venueAddress: '161 Sussex Street, Sydney NSW 2000', city: 'Sydney' }),
    null,
  )
  // The record exactly as stored today: no usable suburb (it was the venue
  // name), but the address itself names Sydney as its locality — the claim
  // still holds and the 38 km pin is still suppressed.
  assert.equal(
    cityCentreDistanceKm({ pin: zephyrPin, centre: sydneyCentre, suburb: null, venueAddress: 'Zephyr, Sussex Street, Sydney NSW, Australia', city: 'Sydney', venueName: 'Zephyr' }),
    null,
  )
  // Fix round 2 (red): an inner suburb is a centre claim too. The MCA
  // record's own shape — suburb/locality "The Rocks", no bare city
  // segment in the address — carrying the same poisoned pin must also
  // suppress the distance, via The Rocks' known centroid (~1 km from
  // the anchor, inside the ~3 km inner-centre band).
  assert.equal(
    cityCentreDistanceKm({ pin: zephyrPin, centre: sydneyCentre, suburb: 'The Rocks', venueAddress: '140 George Street, The Rocks NSW 2000', city: 'Sydney', venueName: 'Museum of Contemporary Art' }),
    null,
  )
  // Fix round 2 (red): the address claim rests on the parsed locality,
  // not on any bare segment. A Parramatta feed-shape address ("…,
  // Parramatta NSW 2150, Sydney, Australia") parses to Parramatta, so a
  // true ~20 km pin is SHOWN, not suppressed by the trailing city segment.
  const parramatta = cityCentreDistanceKm({ pin: { lat: -33.815, lng: 151.001 }, centre: sydneyCentre, suburb: 'Parramatta', venueAddress: 'Some Venue, Church Street, Parramatta NSW 2150, Sydney, Australia', city: 'Sydney', venueName: 'Some Venue' })
  assert.ok(parramatta != null && parramatta > 19 && parramatta < 21.5, `expected ~20 km, got ${parramatta}`)
  // The same far pin with no centre claim keeps its truthful distance.
  const wilton = cityCentreDistanceKm({ pin: zephyrPin, centre: sydneyCentre, suburb: 'Wilton', venueAddress: '15 Church St, Wilton NSW 2571', city: 'Sydney' })
  assert.ok(wilton != null && wilton > 37 && wilton < 39, `expected ~38 km, got ${wilton}`)
  // Control (Ai Weiwei / MCA, The Rocks): ~1.0 km, unchanged.
  const mcaPin = { lat: -33.860064, lng: 151.208954 }
  const mca = cityCentreDistanceKm({ pin: mcaPin, centre: sydneyCentre, suburb: 'The Rocks', venueAddress: '140 George Street, The Rocks NSW 2000', city: 'Sydney' })
  assert.ok(mca != null && mca > 0.9 && mca < 1.1, `expected ~1.0 km, got ${mca}`)
  // Byte-identical: the gate returns the raw haversine untouched.
  assert.equal(mca, distanceKm(mcaPin, sydneyCentre))
  // A correct CBD pin under a centre claim renders its sub-1 km distance.
  const cbd = cityCentreDistanceKm({ pin: { lat: -33.8667, lng: 151.203 }, centre: sydneyCentre, suburb: 'CBD', venueAddress: '161 Sussex Street, Sydney NSW 2000', city: 'Sydney' })
  assert.ok(cbd != null && cbd < 1, `expected <1 km, got ${cbd}`)
  // No pin, no line.
  assert.equal(cityCentreDistanceKm({ pin: null, centre: sydneyCentre, suburb: 'CBD', city: 'Sydney' }), null)
})

test('a venue name that is the street address keeps the street in the details line (N3, Ruthless Audit v5)', () => {
  // The Curtains Jazz Festival shape: the record's venueName IS the street
  // address and the address opens with that same street segment. The
  // details line must keep the street — before the fix the name-prefix
  // strip consumed it and the card rendered suburb-only.
  const line = normalisedAddressLine({ venueName: '10 Phillip St', venueAddress: '10 Phillip St, Sydney NSW 2000, Australia', suburb: 'CBD', city: 'Sydney', state: 'NSW' })
  assert.equal(line, '10 Phillip St, CBD NSW 2000')
  // The address-like name line is still suppressed above its own address
  // (H4(c) / BJWC behaviour preserved) — the street prints once, as the
  // address, not twice.
  assert.equal(venueNameLine('10 Phillip St', line), '')
  // Street held only as the venue-name prefix of the address, no postcode
  // in the source: the street still survives.
  assert.equal(
    normalisedAddressLine({ venueName: '174 King St', venueAddress: '174 King St, Newtown NSW 2042', suburb: 'Newtown', city: 'Sydney', state: 'NSW' }),
    '174 King St, Newtown NSW 2042',
  )
})

test('full record renders venue name above street + suburb line; thin record fallback unchanged (N3)', () => {
  // VERÃO / Zephyr control (v4 B7 settled shape): genuine venue name,
  // full street address — name line and address line both render.
  const line = normalisedAddressLine({ venueName: 'Zephyr', venueAddress: '161 Sussex Street, Sydney NSW 2000', suburb: 'CBD', city: 'Sydney', state: 'NSW' })
  assert.equal(line, '161 Sussex Street, CBD NSW 2000')
  assert.equal(venueNameLine('Zephyr', line), 'Zephyr')
  // Genuinely thin records hold no street anywhere: the suburb-only /
  // empty fallback is byte-identical to before — nothing is fabricated.
  assert.equal(normalisedAddressLine({ venueName: 'Community Hall', venueAddress: '', suburb: 'Newtown', city: 'Sydney', state: 'NSW' }), '')
  assert.equal(
    normalisedAddressLine({ venueName: 'Community Hall', venueAddress: 'Newtown NSW 2042', suburb: 'Newtown', city: 'Sydney', state: 'NSW' }),
    'Newtown NSW 2042',
  )
})
