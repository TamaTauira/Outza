import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { areaGroupsFor, areasForCity, classifyCategory, compareAreasAZ, presentListing, refineStoredCategory, selectedSubTags, sortAreasAZ, withCategories } from './categories'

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

// The suburb/area presentation order (owner directive, 2026-12-03):
// every suburb list a person reads is plain A–Z — case-insensitive,
// en-AU — whatever order the catalogue or the feed holds it in.

test('sortAreasAZ presents a city catalogue in plain A–Z', () => {
  assert.deepEqual(sortAreasAZ(areasForCity('Melbourne')), [
    'Brighton', 'Brunswick', 'Carlton', 'CBD', 'Collingwood', 'Docklands', 'Fitzroy', 'Footscray',
    'Hawthorn', 'Northcote', 'Parkville', 'Port Melbourne', 'Prahran', 'Richmond', 'South Melbourne',
    'South Yarra', 'Southbank', 'St Kilda', 'Williamstown', 'Windsor',
  ])
  assert.deepEqual(sortAreasAZ(areasForCity('Brisbane')), [
    'CBD', 'Fortitude Valley', 'Kangaroo Point', 'New Farm', 'Paddington',
    'South Bank', 'South Brisbane', 'Spring Hill', 'West End', 'Woolloongabba',
  ])
  const sydney = sortAreasAZ(areasForCity('Sydney'))
  assert.equal(sydney[0], 'Balmain')
  assert.equal(sydney[sydney.length - 1], 'Woolloomooloo')
})

test('sortAreasAZ is case-insensitive and never mutates its input', () => {
  assert.deepEqual(sortAreasAZ(['zebra', 'Apple', 'mango', 'Bondi', 'balmain']), ['Apple', 'balmain', 'Bondi', 'mango', 'zebra'])
  const input = ['Newtown', 'Bondi', 'Manly']
  assert.deepEqual(sortAreasAZ(input), ['Bondi', 'Manly', 'Newtown'])
  assert.deepEqual(input, ['Newtown', 'Bondi', 'Manly'], 'the input list is left exactly as it was')
})

test('the catalogues keep their curated order — only presentation sorts', () => {
  // Matching and reconcile read these arrays as curated; the sort lives
  // at the render, so the source lists must come back untouched.
  sortAreasAZ(areasForCity('Melbourne'))
  assert.deepEqual(areasForCity('Melbourne').slice(0, 3), ['CBD', 'Carlton', 'Parkville'])
  assert.deepEqual(areasForCity('Sydney').slice(0, 2), ['CBD', 'Inner West'])
})

test('every board area group sorts A–Z under the one comparator, set unchanged', () => {
  for (const group of areaGroupsFor('Sydney')) {
    const sorted = sortAreasAZ(group.suburbs)
    assert.equal(sorted.length, group.suburbs.length)
    assert.deepEqual(new Set(sorted), new Set(group.suburbs))
    for (let i = 1; i < sorted.length; i++) {
      assert.ok(compareAreasAZ(sorted[i - 1], sorted[i]) <= 0, `${group.label}: ${sorted[i - 1]} must not follow ${sorted[i]}`)
    }
  }
})

test('every suburb list surface presents through sortAreasAZ', () => {
  const menu = readFileSync(new URL('../components/filter-menu.tsx', import.meta.url), 'utf8')
  const panel = readFileSync(new URL('../components/filter-panel.tsx', import.meta.url), 'utf8')
  const community = readFileSync(new URL('../components/community-board.tsx', import.meta.url), 'utf8')
  const route = readFileSync(new URL('../app/api/local/route.ts', import.meta.url), 'utf8')
  // The board Area menu sorts each section's suburbs, groups untouched.
  assert.match(menu, /suburbs: sortAreasAZ\(/)
  assert.match(menu, /suburbs: sortAreasAZ\(all\)/)
  // The Local panel's Area chips render the sorted copy of the feed list.
  assert.match(menu, /const orderedSuburbs = sortAreasAZ\(suburbs\)/)
  assert.match(menu, /orderedSuburbs\.map/)
  // The filter drawer's suburb options sort, in the grouped and flat forms.
  assert.match(panel, /sortAreasAZ\(areas\.filter\(/)
  assert.match(panel, /sortAreasAZ\(areas\)\.map/)
  // The community pages' suburb nav and the Local feed's choices too.
  assert.match(community, /sortAreasAZ\(\[/)
  assert.match(route, /sortAreasAZ\(\[\.\.\.suburbByLower\.values\(\)\]\)/)
  // And no unsorted suburb render survives beside the sorted ones — a
  // regression that re-added a bare list render must fail here, not pass
  // on the presence pins alone (red review, PR #563).
  assert.doesNotMatch(menu, /suburbs\.map\(/)
  assert.doesNotMatch(panel, /areas\.map\(/)
  assert.doesNotMatch(panel, /areas\.filter\(\(s\) => !groups\.includes\(s\)\)\.map/)
  assert.doesNotMatch(route, /suburbByLower\.values\(\)\]\.sort\(/)
})

test('selectedSubTags reads a restored single-style set as the one-item list', () => {
  assert.deepEqual(selectedSubTags({ subTag: 'Jazz' } as never), ['Jazz'])
  assert.deepEqual(selectedSubTags({ subTags: ['Jazz'], subTag: 'Rock' } as never), ['Jazz'], 'the list wins once it exists')
  assert.deepEqual(selectedSubTags({ subTags: ['Jazz', 'Jazz', 'Nonsense'] }), ['Jazz'], 'dupes and junk drop out')
})

test('the audit title: "Emotions Run High" is an idiom, not a footrace — never Sports', () => {
  const title = 'Staying Connected When Emotions Run High'
  const description = 'For better mental health. An intervention for families and carers.'
  const classified = classifyCategory(title, description, [])
  assert.notEqual(classified.category, 'Sports')
  assert.ok(!classified.subTags.includes('Running'))
  // A stored Sports row carrying only the idiom's Running tag is
  // rescued at read time: the tag's evidence is misleading, the tag
  // drops, and with no other sport evidence the category reclassifies.
  const rescued = refineStoredCategory({ title, description, category: 'Sports', subTags: ['Running'] })
  assert.ok(rescued)
  assert.notEqual(rescued.category, 'Sports')
  assert.ok(!rescued.subTags.includes('Running'))
})

test('genuine runs keep their Sports classification, including "run by" phrasing', () => {
  // The activity phrase is tested on the full text before any idiom
  // frame is read, so "Fun Run by the River" is never dismantled by
  // the "run by" frame.
  const funRun = classifyCategory('Fun Run by the River', '', [])
  assert.equal(funRun.category, 'Sports')
  assert.ok(funRun.subTags.includes('Running'))
  const trailRun = classifyCategory('Trail Run by Moonlight', '', [])
  assert.equal(trailRun.category, 'Sports')
})
