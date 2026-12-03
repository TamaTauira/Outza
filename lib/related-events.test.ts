import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isServiceListingTitle, relatedWindow, sameVenueSignal, scoreRelated, selectRelated, subTagVariants, type RelatedSource } from './related-events'

function ev(over: Partial<RelatedSource> & { title: string }): RelatedSource {
  return {
    venueName: 'Some Venue',
    category: 'Community',
    suburb: null,
    subTags: [],
    date: new Date('2026-12-03T00:00:00.000Z'),
    latitude: null,
    longitude: null,
    ...over,
  }
}

// The live case from audit v2 C7: a Community warehouse sale in Alexandria
// was served the same five unrelated listings as every other Community event.
const warehouse = ev({
  title: 'BEAUTY WAREHOUSE SALE',
  venueName: 'Pix on Location - Studio 7',
  category: 'Community',
  suburb: 'Alexandria',
  date: new Date('2026-12-03T00:00:00.000Z'),
  latitude: -33.9029744,
  longitude: 151.1993347,
})

const junk = [
  ev({ title: 'Maintaining Our National Existence: Effects of Advancs in Assyrian Language Development & Education', venueName: 'ANCA Head Office', suburb: 'Fairfield', subTags: ['Cultural'], latitude: -33.872539, longitude: 150.953604 }),
  ev({ title: 'Thermal Camera Borrowing Service', venueName: 'Petersham Service Centre', suburb: 'Petersham', latitude: -33.8947249, longitude: 151.1564323 }),
  ev({ title: 'Taller de CV y Cover letter en espanol', venueName: 'Centro Cultural Latinoamericano', suburb: 'Marrickville', subTags: ['Cultural'], latitude: -33.9028795, longitude: 151.1622781 }),
  ev({ title: 'North Shore Mikvah - Booking System', venueName: 'North Shore Mikvah', suburb: 'North Shore', latitude: -33.7312199, longitude: 151.1680854 }),
  ev({ title: 'Mera Peak Expedition 2027 – Conquer the Himalayas at 6,476m', venueName: 'Montbell Australia Sydney CBD', suburb: 'CBD', latitude: -33.873755, longitude: 151.2056289 }),
]

test('the audit junk set never reaches the rail', () => {
  assert.deepEqual(selectRelated(warehouse, junk), [])
})

test('the full live warehouse rail replays honestly: five junk out, one disclosed survivor', () => {
  // The sixth item on the live rail was NOT one of the audit's named junk
  // items: a real club night, same (broad) category, same evening, 2.3 km
  // away. It ticks every signal the audit's fix direction names, so it
  // survives — disclosed here rather than silently dropped from the set.
  // Genuine matches out-rank it (see the ranking test below).
  const houseThursdays = ev({ title: 'HOUSE THURSDAYS | BELOW AT HOUSE OF BUNGALOW', venueName: '65-67 Foveaux St', suburb: 'Surry Hills', latitude: -33.8845341, longitude: 151.2105566 })
  assert.deepEqual(selectRelated(warehouse, [...junk, houseThursdays]).map((r) => r.title), ['HOUSE THURSDAYS | BELOW AT HOUSE OF BUNGALOW'])
})

test('proximity alone does not carry a far-future listing (Mera Peak vs the November V8 event)', () => {
  const v8 = ev({
    title: 'V8 Superboats: Membership & Licenses',
    venueName: 'V8 Superboats',
    suburb: 'Multiple Locations',
    date: new Date('2026-11-01T00:00:00.000Z'),
    latitude: -33.87084579467773,
    longitude: 151.2073364257812,
  })
  const mera = ev({ title: 'Mera Peak Expedition 2027 – Conquer the Himalayas at 6,476m', venueName: 'Montbell Australia Sydney CBD', suburb: 'CBD', latitude: -33.873755, longitude: 151.2056289 })
  // ~0.36 km away but 32 days from the viewed event: score reaches the bar
  // on category + proximity points, yet proximity is not affinity across
  // that date gap, so it is excluded.
  const { score, affinity } = scoreRelated(v8, mera)
  assert.ok(score >= 5)
  assert.equal(affinity, false)
  assert.deepEqual(selectRelated(v8, [mera]), [])
})

test('relatedWindow centres on the viewed date but never inverts for ended events', () => {
  const today = new Date('2026-12-03T00:00:00.000Z')
  const ended = relatedWindow(new Date('2026-11-01T00:00:00.000Z'), today)
  assert.equal(ended.start.toISOString(), '2026-12-03T00:00:00.000Z')
  assert.equal(ended.end.toISOString(), '2026-12-17T00:00:00.000Z')
  const future = relatedWindow(new Date('2026-12-20T00:00:00.000Z'), today)
  assert.equal(future.start.toISOString(), '2026-12-17T00:00:00.000Z')
  assert.equal(future.end.toISOString(), '2027-01-03T00:00:00.000Z')
  const tonight = relatedWindow(today, today)
  assert.equal(tonight.start.toISOString(), '2026-12-03T00:00:00.000Z')
  assert.equal(tonight.end.toISOString(), '2026-12-17T00:00:00.000Z')
})

test('category + same day alone is not relatedness (the evergreen-service signature)', () => {
  const far = ev({ title: 'Distant Community Gathering', venueName: 'Far Hall', suburb: 'Penrith', latitude: -33.7511, longitude: 150.6942 })
  const { score, affinity } = scoreRelated(warehouse, far)
  assert.ok(score >= 5, 'category + same-day points are not the gate on their own')
  assert.equal(affinity, false)
  assert.deepEqual(selectRelated(warehouse, [far]), [])
})

test('genuinely related events are picked and ranked venue > nearby > same suburb', () => {
  const sameVenue = ev({ title: 'Designer Sample Sale', venueName: 'Pix on Location - Studio 7', suburb: 'Alexandria', date: new Date('2026-12-10T00:00:00.000Z'), latitude: -33.9029744, longitude: 151.1993347 })
  const nearby = ev({ title: 'Redfern Night Markets', venueName: 'Carriageworks', suburb: 'Redfern', latitude: -33.894, longitude: 151.192 })
  const sameSuburb = ev({ title: 'Alexandria Vintage & Makers Market', venueName: 'Alexandria Town Hall', suburb: 'Alexandria', date: new Date('2026-12-05T00:00:00.000Z'), latitude: -33.905, longitude: 151.201 })
  const picked = selectRelated(warehouse, [...junk, sameSuburb, nearby, sameVenue])
  assert.deepEqual(picked.map((r) => r.title), ['Designer Sample Sale', 'Redfern Night Markets', 'Alexandria Vintage & Makers Market'])
})

test('a short honest rail: fewer than the limit when fewer qualify', () => {
  const one = ev({ title: 'Alexandria Vintage & Makers Market', venueName: 'Alexandria Town Hall', suburb: 'Alexandria', latitude: -33.905, longitude: 151.201 })
  assert.equal(selectRelated(warehouse, [...junk, one]).length, 1)
  assert.equal(selectRelated(warehouse, []).length, 0)
})

test('same venue qualifies even across categories', () => {
  const gig = ev({ title: 'Velvet Sax Live', venueName: 'Barangaroo House', category: 'Music', suburb: 'Barangaroo', subTags: ['Live Music'], latitude: -33.862, longitude: 151.202 })
  const quiz = ev({ title: 'Harbour Trivia Night', venueName: 'Barangaroo House', category: 'Business', suburb: 'Barangaroo', date: new Date('2026-12-04T00:00:00.000Z'), latitude: -33.862, longitude: 151.202 })
  assert.deepEqual(selectRelated(gig, [quiz]).map((r) => r.title), ['Harbour Trivia Night'])
})

test('a shared sub-tag carries a same-category event across town; without it, it does not qualify', () => {
  const gig = ev({ title: 'Velvet Sax Live', venueName: 'Barangaroo House', category: 'Music', suburb: 'Barangaroo', subTags: ['Live Music'], latitude: -33.862, longitude: 151.202 })
  const farPlain = ev({ title: 'Jazz Quartet Night', venueName: 'Chatswood Club', category: 'Music', suburb: 'Chatswood', latitude: -33.797, longitude: 151.183 })
  const farTagged = ev({ title: 'Jazz Quartet Night', venueName: 'Chatswood Club', category: 'Music', suburb: 'Chatswood', subTags: ['Live Music'], latitude: -33.797, longitude: 151.183 })
  assert.deepEqual(selectRelated(gig, [farPlain]), [])
  assert.equal(selectRelated(gig, [farTagged]).length, 1)
})

test('near-duplicates of the viewed event stay excluded', () => {
  const dupe = ev({ title: 'BEAUTY WAREHOUSE SALE', venueName: 'Pix on Location - Studio 7', suburb: 'Alexandria', latitude: -33.9029744, longitude: 151.1993347 })
  assert.deepEqual(selectRelated(warehouse, [dupe]), [])
})

test('generic venue names never count as the same venue', () => {
  const a = ev({ title: 'Online Jazz Night', venueName: 'Online', category: 'Music', suburb: 'Surry Hills' })
  const b = ev({ title: 'Online Tax Webinar', venueName: 'Online', category: 'Business', suburb: 'Chatswood' })
  assert.equal(sameVenueSignal(a, b), false)
  assert.deepEqual(selectRelated(a, [b]), [])
  const tba = ev({ title: 'Secret Gig', venueName: 'TBA', category: 'Music', suburb: 'Newtown' })
  const tba2 = ev({ title: 'Warehouse Party', venueName: 'TBA', category: 'Music', suburb: 'Newtown' })
  assert.equal(sameVenueSignal(tba, tba2), false)
})

test('namesake venues across the city do not count as the same venue', () => {
  const viewed = ev({ title: 'Harbour Gala', venueName: 'Sydney Opera House', category: 'Arts & Culture', suburb: 'Circular Quay', latitude: -33.8568, longitude: 151.2153 })
  const namesake = ev({ title: 'Suburban Pantomime', venueName: 'Opera House', category: 'Family', suburb: 'Parramatta', latitude: -33.815, longitude: 151.0 })
  assert.equal(sameVenueSignal(viewed, namesake), false)
  const real = ev({ title: 'Harbour Gala — Encore', venueName: 'Sydney Opera House', category: 'Arts & Culture', suburb: 'Circular Quay', latitude: -33.8569, longitude: 151.2154 })
  assert.equal(sameVenueSignal(viewed, real), true)
})

test('generic venue variants cannot be smuggled past the stoplist with a suffix', () => {
  for (const venueName of ['Online Only', 'Zoom Meeting', 'Secret Venue', 'Webinar', 'To Be Confirmed', 'TBA Location', 'Online via Zoom', 'Remote', 'Livestream Event', 'Community Hall', 'Town Hall']) {
    const a = ev({ title: 'Online Jazz Workshop', venueName, category: 'Music' })
    const b = ev({ title: 'Online Tax Help', venueName, category: 'Business', date: new Date('2026-12-15T00:00:00.000Z') })
    assert.equal(sameVenueSignal(a, b), false, venueName)
    assert.deepEqual(selectRelated(a, [b]), [], venueName)
  }
})

test('venue corroboration fails closed when the only evidence is generic or missing', () => {
  // The V8 configuration: a non-distinctive venue name, a generic suburb
  // on the viewed side, a contradicting real suburb on the other.
  const a = ev({ title: 'Expo Day', venueName: 'Community Hall', category: 'Community', suburb: 'Multiple Locations' })
  const b = ev({ title: 'Tax Help Desk', venueName: 'Community Hall', category: 'Business', suburb: 'Penrith', date: new Date('2026-12-16T00:00:00.000Z') })
  assert.equal(sameVenueSignal(a, b), false)
  // A distinctive name with contradicting suburbs and no coordinates.
  const c = ev({ title: 'Gig', venueName: 'Enmore Theatre', category: 'Music', suburb: 'Enmore' })
  const d = ev({ title: 'Talk', venueName: 'Enmore Theatre', category: 'Business', suburb: 'Penrith' })
  assert.equal(sameVenueSignal(c, d), false)
  // A distinctive name with NO evidence either way no longer stands:
  // the evidence-free fall-through is what every placeholder spelling
  // walked through, so it was removed — a name alone is never enough.
  const e = ev({ title: 'Gig 2', venueName: 'Riverside Theatre', category: 'Music' })
  const f = ev({ title: 'Play', venueName: 'Riverside Theatre', category: 'Arts & Culture' })
  assert.equal(sameVenueSignal(e, f), false)
  // Agreeing suburbs + identical street addresses no longer corroborate
  // either (the red-rounds 3–5 escalation): a shared suburb or address
  // string proves nothing for a venue that doesn't exist yet. Only a
  // pin within 5 km corroborates now.
  const g = ev({ title: 'Gig 3', venueName: 'Riverside Theatre', category: 'Music', suburb: 'Newtown' })
  const h = ev({ title: 'Play 2', venueName: 'Riverside Theatre', category: 'Arts & Culture', suburb: 'Newtown' })
  assert.equal(sameVenueSignal(g, h), false)
  const pinned = ev({ title: 'Gig 4', venueName: 'Riverside Theatre', category: 'Music', latitude: -33.901, longitude: 151.179 })
  const pinned2 = ev({ title: 'Play 4', venueName: 'Riverside Theatre', category: 'Arts & Culture', latitude: -33.9015, longitude: 151.1795 })
  assert.equal(sameVenueSignal(pinned, pinned2), true)
})

test('the round-5 placeholder family is dead even on a shared centroid pin', () => {
  // The strongest remaining path: both rows geocoded to the identical
  // pin. The generic-name check is the only defence left there, and it
  // carries these canonical feed values.
  for (const venueName of ['N/A', 'Not Specified', 'Not Disclosed', 'No Venue', 'Not Yet Announced', 'Details To Follow', 'Address TBC', 'GoToWebinar', 'GoToMeeting', 'Crowdcast', 'LinkedIn Live', 'Adobe Connect', 'Webcast', 'In Person', 'Hybrid Event', 'See Website', 'Your Place', 'Work From Home']) {
    const a = ev({ title: 'Streamed Choir', venueName, category: 'Music', latitude: -33.856, longitude: 151.215 })
    const b = ev({ title: 'Tax Help Desk', venueName, category: 'Business', latitude: -33.856, longitude: 151.215 })
    assert.equal(sameVenueSignal(a, b), false, venueName)
    assert.deepEqual(selectRelated(a, [b]), [], venueName)
  }
})

test('the round-3 placeholder spellings name no venue either', () => {
  for (const venueName of ['TBD', 'Google Meet', 'Microsoft Teams', 'Facebook Live', 'Live Streaming', 'Digital', 'Your Home', 'T.B.A.', 'On Line', 'The Office']) {
    const a = ev({ title: 'Streamed Choir', venueName, category: 'Music' })
    const b = ev({ title: 'Sales Pitch', venueName, category: 'Business', date: new Date('2026-12-13T00:00:00.000Z') })
    assert.equal(sameVenueSignal(a, b), false, venueName)
    assert.deepEqual(selectRelated(a, [b]), [], venueName)
  }
})

test('the round-4 placeholder family is dead on the suburb path too', () => {
  // Red round 4's exhibit: the placeholder is the SOLE link, corroborated
  // by nothing more than a shared suburb — the weakest corroboration.
  for (const venueName of ['To Be Determined', 'To Be Advised', 'Undisclosed Location', 'Private Residence', 'Discord', 'Twitch', 'Vimeo', 'Anywhere', 'Worldwide', 'The Internet', 'At Home', 'My Home', 'Coming Soon', 'Hopin', 'Whereby', 'Jitsi', 'Google Hangouts', 'WebinarJam', 'Streamyard', 'T.B.A. Location', 'T.B.A. Theatre', 'Venue To Be Determined']) {
    const a = ev({ title: 'Community Choir Night', venueName, category: 'Music', suburb: 'Enmore' })
    const b = ev({ title: 'Small Business Tax Help Desk', venueName, category: 'Business', suburb: 'Enmore' })
    assert.equal(sameVenueSignal(a, b), false, venueName)
    assert.deepEqual(selectRelated(a, [b]), [], venueName)
  }
})

test('online rows never share a venue on name alone; a hybrid pin can corroborate', () => {
  const a = ev({ title: 'Streamed Gig', venueName: 'Enmore Theatre', category: 'Music', suburb: 'Enmore', isOnline: true })
  const b = ev({ title: 'Streamed Talk', venueName: 'Enmore Theatre', category: 'Business', suburb: 'Enmore' })
  assert.equal(sameVenueSignal(a, b), false)
  const hybridA = ev({ title: 'Hybrid Gig', venueName: 'Enmore Theatre', category: 'Music', suburb: 'Enmore', isOnline: true, latitude: -33.901, longitude: 151.179 })
  const hybridB = ev({ title: 'Gig', venueName: 'Enmore Theatre', category: 'Music', suburb: 'Enmore', latitude: -33.9015, longitude: 151.1795 })
  assert.equal(sameVenueSignal(hybridA, hybridB), true)
})

test('rail order is deterministic when every scored key ties', () => {
  const viewed = ev({ title: 'Anchor', venueName: 'Anchor Venue', category: 'Music', suburb: 'Enmore', latitude: -33.901, longitude: 151.179 })
  const mk = (id: string) => ({ ...ev({ title: 'Same Night Gig', venueName: 'Other Venue', category: 'Music', suburb: 'Enmore', latitude: -33.901, longitude: 151.179 }), id })
  assert.deepEqual(selectRelated(viewed, [mk('b-id'), mk('a-id')]).map((r) => r.id), ['a-id', 'b-id'])
})

test('empty categories do not match each other', () => {
  const a = ev({ title: 'Thing One', category: '', suburb: 'Newtown', latitude: -33.897, longitude: 151.179 })
  const b = ev({ title: 'Thing Two', category: '', suburb: 'Newtown', latitude: -33.897, longitude: 151.179 })
  assert.equal(scoreRelated(a, b).categoryMatch, false)
})

test('generic suburb values do not count as same-suburb affinity', () => {
  const a = ev({ title: 'Roving Expo', venueName: 'Expo Centre', suburb: 'Multiple Locations' })
  const b = ev({ title: 'Travelling Workshop', venueName: 'Workshop Rooms', suburb: 'Multiple Locations' })
  const { score, affinity } = scoreRelated(a, b)
  assert.ok(score < 5 || !affinity)
  assert.deepEqual(selectRelated(a, [b]), [])
})

test('a distinct showing is not swallowed as a duplicate at a namesake hall', () => {
  // Same activity family (run vs walk variants), venues sharing only the
  // generic "Community Hall" tokens (venue similarity 0.5): the historical
  // 0.34 activity-rule threshold excluded this; 0.6 does not.
  const run = ev({ title: 'Fun Run in the Park', venueName: 'Marrickville Community Hall', category: 'Sports', suburb: 'Marrickville', latitude: -33.911, longitude: 151.155 })
  const walk = ev({ title: 'Fun Walk in the Park', venueName: 'Petersham Community Hall', category: 'Sports', suburb: 'Petersham', latitude: -33.895, longitude: 151.156 })
  assert.deepEqual(selectRelated(run, [walk]).map((r) => r.title), ['Fun Walk in the Park'])
  // But the same activity at the same hall under a reordered venue string
  // is a duplicate filing and stays excluded.
  const dupe = ev({ title: 'Fun Walk in the Park', venueName: 'Community Hall, Marrickville', category: 'Sports', suburb: 'Marrickville', latitude: -33.911, longitude: 151.155 })
  assert.deepEqual(selectRelated(run, [dupe]), [])
})

test('a shared generic tag is not affinity (the Cultural-tag trap)', () => {
  // Both live listings carry the tag "Cultural" and the category
  // Community and a same-day date — and nothing else in common.
  const lecture = ev({ title: 'Maintaining Our National Existence: Effects of Advancs in Assyrian Language Development & Education', venueName: 'ANCA Head Office', suburb: 'Fairfield', subTags: ['Cultural'], latitude: -33.872539, longitude: 150.953604 })
  const cvWorkshop = ev({ title: 'Taller de CV y Cover letter en espanol', venueName: 'Centro Cultural Latinoamericano', suburb: 'Marrickville', subTags: ['Cultural'], latitude: -33.9028795, longitude: 151.1622781 })
  assert.equal(scoreRelated(lecture, cvWorkshop).affinity, false)
  assert.deepEqual(selectRelated(lecture, [cvWorkshop]), [])
})

test('two independent affinity signals can carry a cross-category match (categories are noisy)', () => {
  const gig = ev({ title: 'Velvet Sax Live', venueName: 'Barangaroo House', category: 'Music', suburb: 'Barangaroo', subTags: ['Live Music'], latitude: -33.862, longitude: 151.202 })
  const clubNight = ev({ title: 'Harbour Beats', venueName: 'The Baxter Inn', category: 'Nightlife', suburb: 'Barangaroo', subTags: ['Live Music'], latitude: -33.862, longitude: 151.202 })
  // Different venue AND different category — carried by three independent
  // signals (same suburb + proximity + a shared specific tag).
  assert.deepEqual(selectRelated(gig, [clubNight]).map((r) => r.title), ['Harbour Beats'])
  // A lone weak signal cross-category still fails the score bar.
  const farTagged = ev({ title: 'Quiz Night', venueName: 'Chatswood Club', category: 'Business', suburb: 'Chatswood', subTags: ['Live Music'], latitude: -33.797, longitude: 151.183 })
  assert.deepEqual(selectRelated(gig, [farTagged]), [])
})

test('service patterns catch rephrasings without eating real events', () => {
  for (const title of [
    'Justice of Peace Signing Service',
    'Thermal Camera Loan Service',
    'Membership Renewals & Licence Desk',
    'Community Hall Room Booking',
    'Equipment Loans — Library of Things',
  ]) assert.equal(isServiceListingTitle(title), true, title)
  for (const title of [
    'The Justice of the Peace — A Comic Opera',
    'Equipment Hire Expo 2026',
    'Club Membership & Licences Sign-On Day',
  ]) assert.equal(isServiceListingTitle(title), false, title)
})

test('subTagVariants covers the casings the pool query can meet in storage', () => {
  const variants = subTagVariants(['Live Music', 'jazz'])
  assert.ok(variants.includes('Live Music'))
  assert.ok(variants.includes('live music'))
  assert.ok(variants.includes('Jazz'))
  assert.ok(variants.includes('jazz'))
})

test('service titles are recognised narrowly', () => {
  for (const title of [
    'North Shore Mikvah - Booking System',
    'Thermal Camera Borrowing Service',
    'Justice of the Peace (JP) Service',
    'Library Membership & Licence Desk',
    'Camera Equipment Hire Service',
  ]) assert.equal(isServiceListingTitle(title), true, title)
  for (const title of [
    'The Book Club Social',
    'Book Binding Workshop',
    'Costume Hire Party Night',
    'Himalaya Expedition Information Night',
    'Assyrian Language Lecture',
  ]) assert.equal(isServiceListingTitle(title), false, title)
})
