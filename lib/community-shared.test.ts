import assert from 'node:assert/strict'
import test from 'node:test'
import { COMMUNITY_SECTIONS, HELD_BACK_TITLE_ARMS, HELD_BACK_TITLE_NOT, PUBLIC_EVENT_AND, hasStoredImage, heldBackTitle, isPublicEventRow, publicImageAllowed, redactCommunityPublic, stripCommunityGateFields } from './community-shared'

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

test('the section list carries the 2026-12 renames and new sections, keys stable', () => {
  const byKey = new Map(COMMUNITY_SECTIONS.map((section) => [section.key, section.label]))
  assert.equal(byKey.get('community-sport'), 'Run clubs & sport')
  assert.equal(byKey.get('warehouse-sales'), 'Warehouse sales')
  assert.equal(byKey.get('local-art'), 'Art & exhibitions')
  assert.equal(byKey.get('workshops-classes'), 'Workshops & classes')
  assert.equal(byKey.get('fairs-festivals'), 'Fairs & festivals')
  assert.equal(byKey.get('trivia-games'), 'Trivia & games nights')
  assert.equal(byKey.get('kids-family'), 'Kids & family')
  assert.equal(COMMUNITY_SECTIONS.length, 14)
})

test('heldBackTitle holds back private and institutional gatherings (R-45)', () => {
  // The audit's exemplar class, and the closed-room forms around it.
  for (const title of [
    'Loreto Year 6 Graduation Dinner - Class of 2026',
    'Riverside College Graduation Ball',
    'St Mary\u2019s School Formal 2026',
    'Invite-Only Gala Opening',
    'An Invitation Only Evening',
    'Warehouse Tour (By Invitation)',
    'Smith Family Private Party',
    'End of Year Private Function',
    'School Formals 2026',
    'Private Parties — Venue Hire',
    'Graduation-Dinner 2026',
    'School-Formal Night',
  ]) {
    assert.equal(heldBackTitle(title), true, `expected held back: ${title}`)
  }
})

test('heldBackTitle leaves public inventory alone (R-45)', () => {
  // Substring lookalikes and publicly ticketed forms must survive: the
  // query layer's contains arms could not tell these apart, which is why
  // the rule is a word-boundary predicate instead.
  for (const title of [
    'A Very Merry Unbirthday Party',
    'The Birthday Party by Harold Pinter',
    'Baby Shower Expo 2026',
    'Hens Night Package \u2014 Group Tickets',
    'Bucks Night at the Races',
    'Wedding Reception Expo',
    'Graduation Exhibition \u2014 Class of 2026',
    'Formal Fridays: Jazz & Wine Night',
    'School of Rock \u2014 The Musical',
  ]) {
    assert.equal(heldBackTitle(title), false, `expected public: ${title}`)
  }
})

test('the public event queries still hold back test/QA and private-event titles', () => {
  const arms = ({ NOT: { OR: HELD_BACK_TITLE_ARMS } } as { NOT: { OR: { title?: Record<string, string> }[] } }).NOT.OR
  const contains = arms.map((a) => a.title?.contains).filter(Boolean)
  assert.ok(contains.includes('private event'))
  assert.ok(PUBLIC_EVENT_AND.includes(HELD_BACK_TITLE_NOT))
})

test('public image gate: non-public and redacted rows never serve a picture', () => {
  const base = {
    title: 'Gig', deletedAt: null, approvalState: null, hidden: false, moderationStatus: null,
    communityKey: null, locationVisibility: null, childrenInImage: false, imageKidSafe: false,
    communityFlags: [] as string[], venueName: 'Hall', venueAddress: '1 King St', suburb: 'Newtown',
    latitude: -33.9, longitude: 151.18, description: 'A gig.', imageUrl: 'https://img.example/p.jpg',
  }
  assert.equal(publicImageAllowed(base), true, 'truly public imaged')
  assert.equal(publicImageAllowed({ ...base, deletedAt: new Date() }), false, 'deleted')
  assert.equal(publicImageAllowed({ ...base, hidden: true }), false, 'hidden')
  assert.equal(publicImageAllowed({ ...base, moderationStatus: 'review' }), false, 'in review')
  assert.equal(publicImageAllowed({ ...base, moderationStatus: 'hidden' }), false, 'moderation hidden')
  assert.equal(publicImageAllowed({ ...base, approvalState: 'PENDING' }), false, 'unapproved')
  assert.equal(publicImageAllowed({ ...base, title: 'QA Test — Gig' }), false, 'held-back title')
  assert.equal(publicImageAllowed({ ...base, title: 'Private Party' }), false, 'private gathering')
  assert.equal(publicImageAllowed({ ...base, imageUrl: null }), false, 'asset-only is imageless')
  assert.equal(publicImageAllowed({ ...base, imageUrl: '   ' }), false, 'whitespace image is absent')
  assert.equal(publicImageAllowed({ ...base, communityKey: 'school-fundraisers', imageKidSafe: false }), false, 'school picture withheld')
  assert.equal(publicImageAllowed({ ...base, communityKey: 'school-fundraisers', imageKidSafe: true }), true, 'kid-safe school picture')
  assert.equal(publicImageAllowed({ ...base, communityKey: 'community-events', childrenInImage: true }), false, 'children in image')
  assert.equal(publicImageAllowed({ ...base, communityKey: 'community-events', communityFlags: ['SCHOOL_IMAGE'] }), false, 'flagged school image')
  assert.equal(publicImageAllowed(null), false, 'absent row')
  assert.equal(isPublicEventRow({ ...base, approvalState: 'APPROVED' }), true)
  assert.equal(hasStoredImage(' x '), true)
  assert.equal(hasStoredImage(' '), false)
})

test('stripCommunityGateFields removes gate fields, keeps the public section key', () => {
  const out = stripCommunityGateFields({
    id: 'e1', communityKey: 'school-fundraisers', locationVisibility: 'SUBURB',
    childrenInImage: true, imageKidSafe: false, communityFlags: ['SCHOOL_IMAGE'],
  })
  assert.deepEqual(out, { id: 'e1', communityKey: 'school-fundraisers' })
})

test('shared discovery judgement: cancelled/duplicate/held-back shape out, saver tombstone differs', async () => {
  const { PUBLIC_DISCOVERY_AND, filterPublicEventRows, savedRowTombstoned } = await import('./community-shared')
  assert.ok(JSON.stringify(PUBLIC_DISCOVERY_AND).includes('"statusSqlHidden":false'), 'compound-cancelled judgement rides discovery as the materialised flag (RED 796 H-B, saturation fix-forward)')
  assert.ok(PUBLIC_DISCOVERY_AND.some((arm: any) => arm.duplicateOfId === null))
  const rows = [
    { title: 'Gig', status: 'SCHEDULED', duplicateOfId: null },
    { title: 'Private Party', status: 'SCHEDULED', duplicateOfId: null },
    { title: 'Gig', status: 'CANCELLED', duplicateOfId: null },
    { title: 'Gig', status: 'SCHEDULED', duplicateOfId: 'x' },
    { title: 'QA Test — Gig', status: 'SCHEDULED', duplicateOfId: null },
  ]
  assert.equal(filterPublicEventRows(rows).length, 1)
  assert.equal(savedRowTombstoned({ title: 'Gig', deletedAt: new Date() }), true, 'deleted tombstones')
  assert.equal(savedRowTombstoned({ title: 'Gig', approvalState: 'PENDING' }), true, 'unapproved tombstones')
  assert.equal(savedRowTombstoned({ title: 'Private Party' }), true, 'held-back tombstones')
  assert.equal(savedRowTombstoned({ title: 'Gig', approvalState: 'APPROVED' }), false, 'public stays full')
})

test('flags redact without a communityKey', () => {
  const base = {
    communityKey: null, locationVisibility: 'PRECISE', venueName: '1 King St', venueAddress: '1 King St',
    suburb: 'Newtown', latitude: -33.9, longitude: 151.18, description: 'Meet at 1 King St please',
    imageUrl: 'https://img.example/p.jpg', childrenInImage: false, imageKidSafe: false, communityFlags: [] as string[],
  }
  const school = redactCommunityPublic({ ...base, communityFlags: ['SCHOOL'] })
  assert.equal(school.venueAddress, null)
  assert.equal(school.latitude, null)
  assert.equal(school.imageUrl, null, 'school picture withheld without kid-safe')
  const children = redactCommunityPublic({ ...base, communityFlags: ['CHILDREN_IMAGE'] })
  assert.equal(children.imageUrl, null)
  const flagged = redactCommunityPublic({ ...base, communityKey: null, childrenInImage: true })
  assert.equal(flagged.imageUrl, null)
  assert.equal(publicImageAllowed({ title: 'Gig', ...base, communityFlags: ['SCHOOL_IMAGE'] }), false)
  assert.equal(publicImageAllowed({ title: 'Gig', status: 'CANCELLED', ...base }), false, 'cancelled image refused')
  assert.equal(publicImageAllowed({ title: 'Gig', duplicateOfId: 'x', ...base }), false, 'duplicate image refused')
})
