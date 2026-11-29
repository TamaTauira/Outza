import assert from 'node:assert/strict'
import test from 'node:test'
import { presentListing } from './categories'

// The E2E-35 shape: an event the source states is online, whose record
// also carries the organiser's physical venue.
const base = {
  title: 'Healing Sanctuary',
  description: null,
  category: 'Community',
  subTags: [] as string[],
  venueName: 'The Conservatorium of Intuitive Music',
  venueAddress: '1 Example Street, Wangara WA 6065',
  suburb: 'Wangara',
  city: 'Perth',
}

test('an online event presents the Online label, not its physical venue', () => {
  const shown = presentListing({ ...base, isOnline: true })
  assert.equal(shown.venueName, 'Online')
  assert.equal(shown.venueAddress, null)
  assert.equal(shown.suburb, null, 'an online listing is not in the venue's suburb')
  const pinned = presentListing({ ...base, isOnline: true, latitude: -31.9505, longitude: 115.8605 })
  assert.equal(pinned.latitude, null, 'an online listing carries no map pin')
  assert.equal(pinned.longitude, null)
})

test('online presentation is idempotent', () => {
  const once = presentListing({ ...base, isOnline: true })
  const twice = presentListing(once)
  assert.equal(twice.venueName, 'Online')
  assert.equal(twice.venueAddress, null)
})

test('a physical event keeps its venue and address', () => {
  const shown = presentListing({ ...base, isOnline: false })
  assert.equal(shown.venueName, 'The Conservatorium of Intuitive Music')
  assert.equal(shown.venueAddress, '1 Example Street, Wangara WA 6065')
  const legacy = presentListing({ ...base })
  assert.equal(legacy.venueName, 'The Conservatorium of Intuitive Music')
  assert.equal(legacy.venueAddress, '1 Example Street, Wangara WA 6065')
})
