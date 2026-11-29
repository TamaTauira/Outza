import assert from 'node:assert/strict'
import test from 'node:test'
import { redactCommunityPublic } from './community-shared'

/**
 * The public /api/local feed passes community venue fields through to the
 * client, so these redaction guarantees are load-bearing: a listing whose
 * organiser did not opt into a precise location — and every school listing —
 * must reach the public payload with no street address. If redaction ever
 * weakens, the feed would leak home and school street addresses.
 */
test('redactCommunityPublic hides the street for a SUBURB community listing', () => {
  const out = redactCommunityPublic({
    communityKey: 'community-events',
    locationVisibility: 'SUBURB',
    venueName: '12 Smith Street',
    venueAddress: '12 Smith Street, Coogee NSW 2034',
    suburb: 'Coogee',
    latitude: -33.92,
    longitude: 151.25,
    description: 'Meet at 12 Smith Street from 9am.',
  })
  assert.equal(out.venueAddress, null)
  assert.equal(out.venueName, 'Coogee')
  assert.equal(out.latitude, null)
  assert.equal(out.longitude, null)
  assert.equal(out.description?.includes('Smith Street'), false)
})

test('redactCommunityPublic hides the street for a school listing even at PRECISE', () => {
  const out = redactCommunityPublic({
    communityKey: 'school-fundraisers',
    locationVisibility: 'PRECISE',
    venueName: '5 Park Road Hall',
    venueAddress: '5 Park Road, Randwick NSW 2031',
    suburb: 'Randwick',
    latitude: -33.91,
    longitude: 151.24,
    description: null,
  })
  assert.equal(out.venueAddress, null)
  assert.equal(out.venueName, 'Randwick')
  assert.equal(out.latitude, null)
  assert.equal(out.locationVisibility, 'SUBURB')
})

test('redactCommunityPublic keeps the address only for a PRECISE non-school listing', () => {
  const out = redactCommunityPublic({
    communityKey: 'community-events',
    locationVisibility: 'PRECISE',
    venueName: 'Coogee Pavilion',
    venueAddress: '169 Dolphin Street, Coogee NSW 2034',
    suburb: 'Coogee',
    latitude: -33.92,
    longitude: 151.25,
    description: null,
  })
  assert.equal(out.venueAddress, '169 Dolphin Street, Coogee NSW 2034')
  assert.equal(out.venueName, 'Coogee Pavilion')
})

test('redactCommunityPublic leaves non-community events untouched', () => {
  const ev = { communityKey: null, venueName: 'The Enmore Theatre', venueAddress: '118-132 Enmore Road, Enmore NSW 2042', suburb: 'Enmore' }
  assert.equal(redactCommunityPublic(ev), ev)
})
