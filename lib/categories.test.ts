import assert from 'node:assert/strict'
import test from 'node:test'
import { presentListing, selectedSubTags, withCategories } from './categories'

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
  assert.equal(shown.suburb, null, 'an online listing carries no suburb')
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

// Idempotency across the refinement branches. The guide gather
// (PR #463) presents the displayed slice separately from the full
// set; for post-filter topics the slice rows have already been
// presented once by shapeLandingEvents, so the slice pass is a
// second application — the gather's output is unchanged only if a
// second pass is a no-op. Pin that here, over rows chosen to fire
// the refineStoredCategory branches (business networking,
// Wellness→Sports, Music→Family, photo-shoot tag surgery, Contiki,
// Dating reset, Arts tag pushes), the suburb/venue reconciliation,
// and the online nulling.
const idempotencyRows = [
  { title: 'Founders Networking Breakfast', description: 'Meet other founders and investors over coffee. Networking for startups and small business.', category: 'Community', subTags: [] as string[], venueName: 'WeWork', venueAddress: '1 Market Street, Sydney NSW 2000', suburb: 'Sydney', city: 'Sydney' },
  { title: 'Sunrise Run Club', description: 'A friendly 5k run along the harbour, all paces welcome.', category: 'Wellness', subTags: [] as string[], venueName: 'Hyde Park', venueAddress: 'Elizabeth Street, Sydney NSW 2000', suburb: 'Sydney', city: 'Sydney' },
  { title: 'Kids Dance Class — Beginners', description: 'A fun dance class for kids aged 5 to 8, no experience needed.', category: 'Music', subTags: [] as string[], venueName: 'Dance Studio', venueAddress: '10 King Street, Newtown NSW 2042', suburb: 'Newtown', city: 'Sydney' },
  { title: 'Spring Photo Shoot Day', description: 'Book a mini photo shoot session in the gardens.', category: 'Arts & Culture', subTags: ['Film'], venueName: 'Botanic Gardens', venueAddress: 'Mrs Macquaries Road, Sydney NSW 2000', suburb: 'Sydney', city: 'Sydney' },
  { title: 'Contiki Europe Trip Info Night', description: 'Plan your Europe trip with the Contiki team.', category: 'Arts & Culture', subTags: ['Film'], venueName: 'Travel Hub', venueAddress: '55 George Street, Sydney NSW 2000', suburb: 'Sydney', city: 'Sydney' },
  { title: 'Singles Dating Night', description: 'Speed dating for singles in their 30s, hosted drinks on arrival.', category: 'Nightlife', subTags: [] as string[], venueName: 'The Basement Bar', venueAddress: '29 Reiby Place, Sydney NSW 2000', suburb: 'Sydney', city: 'Sydney' },
  { title: 'Stand-Up Comedy at the Basement', description: 'A night of stand-up comedy with local comedians.', category: 'Arts & Culture', subTags: [] as string[], venueName: 'The Basement', venueAddress: '29 Reiby Place, Sydney NSW 2000', suburb: 'Sydney', city: 'Sydney' },
  { title: 'River Festival Opening', description: 'Live music and food stalls by the river.', category: 'Community', subTags: [] as string[], venueName: 'Riverside Theatre', venueAddress: '1 Market Street, Parramatta NSW 2150', suburb: 'Sydney', city: 'Sydney' },
  { title: 'Online Meditation Session', description: 'A guided meditation over video call.', category: 'Wellness', subTags: [] as string[], venueName: 'Some Studio', venueAddress: '1 Crown Street, Surry Hills NSW 2010', suburb: 'Surry Hills', city: 'Sydney', isOnline: true, latitude: -33.8688, longitude: 151.2093 },
]

test('presentListing is idempotent across the refinement branches', () => {
  for (const row of idempotencyRows) {
    const once = presentListing({ ...row })
    const twice = presentListing(once)
    assert.deepEqual(twice, once, `second presentation changed the row: ${row.title}`)
  }
})

test('withCategories keeps a style only while a category that lists it stays picked', () => {
  const start = { category: 'Music', categories: ['Music'], subTags: ['Jazz'] }
  const widened = withCategories(start, ['Music', 'Food & Drink'])
  assert.deepEqual(widened.subTags, ['Jazz'], 'adding a category keeps the style')
  const swapped = withCategories(widened, ['Food & Drink'])
  assert.deepEqual(swapped.subTags, [], 'dropping the owning category drops the style')
  const cleared = withCategories(start, [])
  assert.deepEqual(cleared.subTags, [], 'clearing every category clears the styles')
})

test('withCategories keeps Workshop while either of its two categories stays picked', () => {
  const start = { category: 'Business', categories: ['Business'], subTags: ['Workshop'] }
  assert.deepEqual(withCategories(start, ['Education']).subTags, ['Workshop'])
  assert.deepEqual(withCategories(start, ['Music']).subTags, [])
})

test('selectedSubTags reads a restored single-style set as the one-item list', () => {
  assert.deepEqual(selectedSubTags({ subTag: 'Jazz' } as never), ['Jazz'])
  assert.deepEqual(selectedSubTags({ subTags: ['Jazz'], subTag: 'Rock' } as never), ['Jazz'], 'the list wins once it exists')
  assert.deepEqual(selectedSubTags({ subTags: ['Jazz', 'Jazz', 'Nonsense'] }), ['Jazz'], 'dupes and junk drop out')
})
