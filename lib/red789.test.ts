import assert from 'node:assert/strict'
import test from 'node:test'
import {
  listingCta, publicAddressMatch, publicDescriptionMatch, publicVenueMatch,
  redactCommunityPublic, redactSchoolNames, schoolContentTreatment, titleHeldBack,
} from './community-shared'
import { localSchoolTreatment, stripLocalSchoolFields } from './local-feed'
import { isPrivateHost, safeHttpUrl, safeWebsiteUrl } from './safe-url'
import { judgeCollectionSnapshot } from './snapshot-judge'
import { decodeCollectionLink, encodeCollectionLink } from './collections'

test('H-B school content: Primary/College/Academy/preschool/kindergarten/PS sites', () => {
  for (const input of [
    { title: 'Fete', venueName: 'Riverside Primary School' },
    { title: 'Open day', venueName: 'Northcote College' },
    { title: 'Disco', venueName: 'Sunshine Academy' },
    { title: 'Market', venueName: 'Little Seeds Preschool' },
    { title: 'Working bee', venueName: 'Hilltop Kindergarten' },
    { title: 'Kids disco', venueName: 'Riverside PS' },
    { title: 'Riverside Primary Fete' },
    { title: 'Trivia night', description: 'Held at Riverside Primary School hall' },
    { title: 'Fete', organiserName: 'Riverside Primary School P&C' },
  ]) assert.equal(localSchoolTreatment(input), true, JSON.stringify(input))
})

test('H-B balance: old-school and fundraiser-at-a-pub keep their address', () => {
  assert.equal(localSchoolTreatment({ title: 'Old School Hip Hop Night', venueName: 'The Pub' }), false)
  assert.equal(localSchoolTreatment({
    title: 'Trivia fundraiser', venueName: 'The Corner Pub', address: '1 King St',
    description: 'Fundraiser for the local primary school',
  }), false)
  assert.equal(localSchoolTreatment({ title: 'School of Rock Live', venueName: 'Theatre' }), false)
  assert.equal(localSchoolTreatment({ title: 'Academy Awards Party', venueName: 'Cinema' }), false)
  assert.equal(localSchoolTreatment({ title: 'School holiday craft', venueName: 'City Library' }), false)
})

test('H-B content-school redaction: pin/address/organiser/image gated', () => {
  const out = redactCommunityPublic({
    title: 'Fete', communityKey: 'community-events', locationVisibility: 'PRECISE',
    venueName: 'Riverside Primary School', venueAddress: '1 King St', suburb: 'Newtown',
    latitude: -33.9, longitude: 151.18, description: 'At Riverside Primary School, 1 King Street',
    organiserName: 'Riverside Primary P&C', imageUrl: 'https://img.example/kids.jpg',
    childrenInImage: false, imageKidSafe: false, communityFlags: [],
  })
  assert.equal(out.venueName, 'Newtown')
  assert.equal(out.venueAddress, null)
  assert.equal(out.latitude, null)
  assert.equal(out.organiserName, null)
  assert.equal(out.imageUrl, null, 'kid-safe gate on content-school')
  assert.ok(!out.description?.includes('Riverside'))
  const stripped = stripLocalSchoolFields({
    address: '1 King St', postcode: '2042', organiserName: 'P&C',
    websiteUrl: 'https://x.example', imageUrl: 'https://img.example/k.jpg',
    description: 'Meet at Riverside Primary School',
  })
  assert.equal(stripped.imageUrl, null)
  assert.ok(!stripped.description?.includes('Riverside'))
  assert.equal(redactSchoolNames('Riverside Primary School Fete'), 'the school Fete')
})

test('M-C search arms carry every gate flag', () => {
  const address = JSON.stringify(publicAddressMatch('King'))
  for (const flag of ['SCHOOL', 'SCHOOL_ADDRESS', 'SCHOOL_IMAGE', 'CHILDREN_IMAGE']) assert.ok(address.includes(flag), flag)
  assert.ok(address.includes('childrenInImage'))
  assert.ok(JSON.stringify(publicDescriptionMatch('King')).includes('SCHOOL_IMAGE'))
  assert.ok(JSON.stringify(publicVenueMatch('Riverside')).includes('school-fundraisers'))
})

test('M-F listingCta: no raw http, no site-relative stored link', () => {
  assert.equal(listingCta({ id: 'a', title: 'Gig', ticketUrl: 'http://user:pass@example.com/x' }), null)
  assert.equal(listingCta({ id: 'a', title: 'Gig', ticketUrl: 'http://127.0.0.1/admin' }), null)
  assert.equal(listingCta({ id: 'a', title: 'Gig', ticketUrl: '/admin' }), null)
  assert.equal(listingCta({ id: 'a', title: 'Gig', organiserUrl: '/\\evil.example' }), null)
  assert.equal(listingCta({ id: 'a', title: 'Gig', ticketUrl: 'https://www.ticketmaster.com/event/1' })?.label, 'Get Tickets')
})

test('Low safeWebsite private hosts', () => {
  for (const url of ['https://localhost/x', 'https://127.0.0.1/x', 'https://10.0.0.5/x',
    'https://192.168.1.1/x', 'https://169.254.169.254/latest', 'https://[::1]/x',
    'https://foo.local/x', 'https://2130706433/x']) {
    assert.equal(safeWebsiteUrl(url), null, url)
    assert.equal(safeHttpUrl(url), null, url)
  }
  assert.equal(isPrivateHost('example.com'), false)
  assert.equal(safeWebsiteUrl('example.com'), 'https://example.com/')
})

test('Low SQL/JS parity separators', () => {
  for (const title of ['Private\tParty', 'Private   Party', 'By-Invitation Only', 'Private\u00a0Party', 'QA Test — Gig', 'Test Gig']) {
    assert.equal(titleHeldBack(title), true, title)
  }
})

test('M-D snapshot rebuilds from live row; unknown local fails closed', () => {
  const snapshot = {
    id: 'e1', title: 'Stale Private Party', date: '2027-01-02', time: null,
    venueName: 'Old Venue', suburb: null, city: null, category: null,
    imageUrl: 'https://img.example/old.jpg', isFree: false, price: null, href: '/events/stale-e1',
  }
  const live = {
    id: 'e1', title: 'Live Gig', date: new Date('2027-01-03T00:00:00Z'), time: '19:00',
    venueName: 'Hall', venueAddress: '1 King St', suburb: 'Newtown', city: 'Sydney',
    category: 'Music', isFree: true, price: null, imageUrl: 'https://img.example/live.jpg',
    description: null, organiserName: null, latitude: null, longitude: null,
    deletedAt: null, approvalState: null, hidden: false, moderationStatus: null,
    status: 'SCHEDULED', duplicateOfId: null, communityKey: null,
    locationVisibility: null, childrenInImage: false, imageKidSafe: true, communityFlags: [],
  }
  const judged = judgeCollectionSnapshot(snapshot, live as never)
  assert.equal(judged.title, 'Live Gig')
  assert.equal(judged.venueName, 'Hall')
  const unknownLocal = judgeCollectionSnapshot({ ...snapshot, href: '/local/fete-e1' }, null, null)
  assert.equal(unknownLocal.title, 'Listing no longer available')
  assert.equal(unknownLocal.href, null)
  const cancelled = judgeCollectionSnapshot(snapshot, { ...live, status: 'CANCELLED' } as never)
  assert.equal(cancelled.title, 'Listing no longer available')
})

test('M-D share link drops cancelled/hidden snapshots', () => {
  const token = encodeCollectionLink({
    name: 'Picks',
    events: [
      { id: 'e1', title: 'Gig', date: '2027-01-02', time: null, venueName: 'Hall', suburb: null },
      { id: 'e2', title: 'Off', date: '2027-01-02', time: null, venueName: 'Hall', suburb: null, status: 'CANCELLED' },
      { id: 'e3', title: 'Hidden', date: '2027-01-02', time: null, venueName: 'Hall', suburb: null, hidden: true },
    ],
  })
  assert.deepEqual(decodeCollectionLink(token)?.events.map((e) => e.id), ['e1'])
})

test('schoolContentTreatment is the shared predicate', () => {
  assert.equal(schoolContentTreatment({ venueName: 'Riverside PS' }), true)
})
