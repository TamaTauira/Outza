import assert from 'node:assert/strict'
import test from 'node:test'
import {
  heldBackTitle, looksLikeStreetAddress, publicAddressMatch, redactCommunityPublic,
  savedRowTombstoned, stripStreetAddresses, titleHeldBack,
} from './community-shared'
import { safeSocialUrl, safeWebsiteUrl } from './safe-url'
import { localSchoolTreatment, refineStoredSection, stripLocalSchoolFields } from './local-feed'
import { decodeCollectionLink, encodeCollectionLink } from './collections'

test('M7 held-back bypass spellings judge as plain', () => {
  for (const title of [
    'Private  Party', 'private_party', 'Private\u200b Party', 'Invites Only',
    'invite-only', 'INVITATION_ONLY', 'By  Invitation', 'School Formal',
    'graduation_dinner', 'QA Test — Gig',
  ]) assert.equal(titleHeldBack(title), true, title)
  assert.equal(heldBackTitle('Privateer Party Band'), false)
  assert.equal(titleHeldBack('Birthday Party Live'), false, 'public billing stays')
})

test('M7 street forms: 12A, PO Box, corner, Lot', () => {
  for (const text of [
    'Meet at 12A Smith Street', 'PO Box 123 Newtown', 'P.O. Box 45',
    'corner of Smith Street and Jones Road', 'cnr Smith St & Jones Rd',
    'Lot 4 Smith Road',
  ]) {
    assert.equal(looksLikeStreetAddress(text), true, text)
    assert.ok(!stripStreetAddresses(text).match(/Smith|Jones|Box \d/), stripStreetAddresses(text))
  }
})

test('M7 school venue name generalised where redacted', () => {
  const out = redactCommunityPublic({
    communityKey: 'school-fundraisers', locationVisibility: 'SUBURB',
    venueName: 'Riverside Public School', venueAddress: '1 King St', suburb: 'Newtown',
    latitude: -33.9, longitude: 151.18, description: 'Fete at 12A King Street',
    imageUrl: null, childrenInImage: false, imageKidSafe: true, communityFlags: ['SCHOOL'],
  })
  assert.equal(out.venueName, 'Newtown')
  assert.equal(out.venueAddress, null)
  assert.ok(!out.description?.includes('King'))
})

test('H3 cancelled/duplicate tombstone (declared)', () => {
  assert.equal(savedRowTombstoned({ title: 'Gig', status: 'CANCELLED' }), true)
  assert.equal(savedRowTombstoned({ title: 'Gig', duplicateOfId: 'x' }), true)
  assert.equal(savedRowTombstoned({ title: 'Gig', status: 'SCHEDULED', duplicateOfId: null }), false)
})

test('M5 publicAddressMatch excludes redacted rows', () => {
  const arm = publicAddressMatch('King') as { AND: unknown[] }
  assert.equal(arm.AND.length, 5)
})

test('H2 school treatment by content', () => {
  assert.equal(localSchoolTreatment({ section: 'kids-family', title: 'Kids disco', venueName: 'Riverside School Hall' }), true)
  assert.equal(localSchoolTreatment({ section: 'community-events', title: 'Trivia', description: 'Fundraiser for the local school' }), true)
  assert.equal(localSchoolTreatment({ section: 'kids-family', title: 'School holiday craft', venueName: 'City Library' }), false)
  assert.equal(localSchoolTreatment({ section: 'farmers-markets', title: 'Saturday market', address: '1 King St' }), false)
  assert.equal(refineStoredSection('community-events', 'Kids disco', '', 'Riverside School'), 'school-fundraisers')
  assert.equal(refineStoredSection('kids-family', 'School holiday craft', '', 'City Library'), 'kids-family')
  const stripped = stripLocalSchoolFields({
    address: '1 King St', postcode: '2042', organiserName: 'School P&C',
    websiteUrl: 'https://school.example', description: 'Meet at 12A King Street',
  })
  assert.deepEqual(
    [stripped.address, stripped.postcode, stripped.organiserName, stripped.websiteUrl],
    [null, null, null, null],
  )
  assert.ok(!stripped.description?.includes('King'))
})

test('M6 social shapes', () => {
  assert.equal(safeSocialUrl('https://youtu.be/abc123', 'youtube.com'), null, 'youtu.be is a video, not a channel')
  assert.equal(safeSocialUrl('https://youtube.com/@vibepeep?si=tracker', 'youtube.com'), 'https://youtube.com/@vibepeep', 'query stripped')
  assert.equal(safeSocialUrl('https://instagram.com/enmore/?igshid=x', 'instagram.com'), 'https://instagram.com/enmore/')
  assert.equal(safeSocialUrl('@enmore', 'threads.net'), 'https://threads.net/@enmore')
  assert.equal(safeSocialUrl('enmore', 'youtube.com'), 'https://youtube.com/@enmore')
  assert.equal(safeSocialUrl('enmore', 'linkedin.com'), null, 'bare handle cannot say in/ vs company/')
  assert.equal(safeSocialUrl('https://instagram.com/enmore/login', 'instagram.com'), null, 'reserved second segment')
  assert.equal(safeSocialUrl('https://x.com/enmore/status/123', 'x.com'), null)
  assert.equal(safeSocialUrl('https://threads.net/enmore', 'threads.net'), null, 'threads needs @handle')
  assert.equal(safeSocialUrl('https://instagram.com/@enmore', 'instagram.com'), null, 'instagram URL has no @')
  assert.equal(safeSocialUrl(`https://instagram.com/${'a'.repeat(65)}`, 'instagram.com'), null, 'length bound')
  assert.equal(safeSocialUrl('https://facebook.com/profile.php?id=123&ref=share', 'facebook.com'), 'https://facebook.com/profile.php?id=123')
})

test('H4 website write judgement', () => {
  assert.equal(safeWebsiteUrl('example.com'), 'https://example.com/')
  assert.equal(safeWebsiteUrl('javascript:alert(1)'), null)
  assert.equal(safeWebsiteUrl('https://user:pass@example.com'), null)
  assert.equal(safeWebsiteUrl('https://example.com:8443'), 'https://example.com:8443/')
  assert.equal(safeWebsiteUrl('http://example.com'), null)
  assert.equal(safeWebsiteUrl('//evil.example'), null)
})

test('M8 collection share sanitise', () => {
  const token = encodeCollectionLink({
    name: 'Picks',
    events: [{
      id: 'e1', title: 'Gig', date: '2027-01-02', time: null, venueName: 'Hall',
      suburb: null, imageUrl: 'javascript:alert(1)', href: 'javascript:alert(1)',
    }, {
      id: 'e2', title: 'Private Party', date: '2027-01-02', time: null, venueName: 'Home',
      suburb: null, imageUrl: 'https://img.example/p.jpg', href: '/events/gig-e2',
    }],
  })
  const decoded = decodeCollectionLink(token)
  assert.equal(decoded?.events.length, 1, 'held-back snapshot dropped on decode')
  assert.equal(decoded?.events[0].imageUrl, null)
  assert.equal(decoded?.events[0].href, null)
})
