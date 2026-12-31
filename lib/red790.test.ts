import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isSchoolTreatmentRow, listingCta, publicSearchWordsMatch,
  redactCommunityPublic, redactSchoolNames, schoolContentTreatment, titleHeldBack,
} from './community-shared'
import { isPrivateHost, safeHttpUrl } from './safe-url'
import { eventPictureFrom, publicDisplayManifest, sanitisePublicImage } from './images/display-spec'
import { publicImageAsset } from './images/spec'
import { displayIsReady, shouldBackfill } from './images/display-backfill'
import { judgeCollectionSnapshot } from './snapshot-judge'
import { decodeCollectionLink, encodeCollectionLink, snapshotStatusHeld } from './collection-link'
import { listingProvenance } from './listing-provenance'

test('H1 lowercase school spellings judge as school', () => {
  for (const input of [
    { title: 'riverside primary fete' },
    { title: 'Fete', venueName: 'riverside ps' },
    { title: 'Fete', venueName: 'sunshine kinder' },
    { title: 'Fete', venueName: 'little seeds ELC' },
    { title: 'Fete', venueName: 'riverside HS' },
    { title: 'Fete', venueName: 'Riverside P.S.' },
    { title: 'Fete', venueName: 'RiversidePrimarySchool' },
    { title: 'Fete', organiserName: 'riverside p&c' },
    { title: 'Primary fete', venueName: 'Primary' },
    { title: 'Kinder disco', venueName: 'Kinder' },
  ]) assert.equal(schoolContentTreatment(input), true, JSON.stringify(input))
  assert.equal(isSchoolTreatmentRow({ title: 'Gig', communityFlags: ['SCHOOL'] }), true)
})

test('H1 false positives stay public', () => {
  for (const input of [
    { title: 'Old School Hip Hop', venueName: 'Pub' },
    { title: 'School of Rock Live', venueName: 'Theatre' },
    { title: 'Academy Awards Party', venueName: 'Cinema' },
    { title: 'Primary Colours Exhibition', venueName: 'Gallery' },
    { title: 'High School Musical Singalong', venueName: 'Cinema' },
    { title: 'Trivia fundraiser', venueName: 'Corner Pub', description: 'Fundraiser for the local primary school' },
    { title: 'College Street Markets', venueName: 'College Street' },
    { title: 'Kinder Surprise Party', venueName: 'Bar' },
  ]) assert.equal(schoolContentTreatment(input), false, JSON.stringify(input))
})

test('H1 redactSchoolNames case-insensitive and full redaction', () => {
  assert.ok(!redactSchoolNames('riverside primary fete').includes('riverside'))
  assert.ok(!redactSchoolNames("Riverside Primary School's fete").includes('Riverside'))
  const out = redactCommunityPublic({
    title: 'riverside primary fete', description: 'At riverside primary, 1 King St',
    venueName: 'riverside primary', venueAddress: '1 King St', suburb: 'Newtown',
    organiserName: 'riverside p&c', organiserUrl: 'https://riverside.example',
    ticketUrl: 'https://tickets.example/riverside', sourceUrl: 'https://source.example/riverside',
    source: 'riverside-feed', sources: ['riverside-feed'], orgName: 'Riverside P&C',
    price: 'Gold coin at riverside primary', communityKey: 'community-events',
    locationVisibility: 'PRECISE', latitude: 1, longitude: 2,
    imageUrl: 'https://img.example/kids.jpg', childrenInImage: false,
    imageKidSafe: false, communityFlags: [],
  })
  assert.equal(out.venueName, 'Newtown')
  assert.equal(out.organiserName, null)
  assert.equal(out.organiserUrl, null)
  assert.equal(out.ticketUrl, null)
  assert.equal(out.sourceUrl, null)
  assert.equal(out.orgName, null)
  assert.ok(!out.title?.includes('riverside'))
  assert.ok(!out.price?.includes('riverside'))
})

test('H2 presented-row search oracle hold', () => {
  const presented = { title: 'the school fete', suburb: 'Newtown', city: 'Sydney', category: 'Community', venueName: 'Newtown', venueAddress: null, description: 'Fun day' }
  assert.equal(publicSearchWordsMatch(presented, ['riverside']), false)
  assert.equal(publicSearchWordsMatch(presented, ['king']), false)
  assert.equal(publicSearchWordsMatch(presented, ['fete', 'newtown']), true)
})

test('M7 titleHeldBack separators', () => {
  for (const title of ['Test\tGig', 'Test\u00a0Gig', 'Test_Gig', 'Test\u2003Gig', 'Test\u2013Gig', 'Test\u00adGig', 'Test\u200bGig', 'Test-Gig', 'QA-Test', 'QA\u00adTest', 'Private\u200bParty']) {
    assert.equal(titleHeldBack(title), true, JSON.stringify(title))
  }
})

test('M8 private hosts and ticket host exactness', () => {
  for (const host of ['100.64.0.1', '224.0.0.1', '192.0.2.1', '198.51.100.1', '203.0.113.1',
    '::ffff:7f00:1', '::ffff:127.0.0.1', '64:ff9b::a00:1', '2002:7f00:1::', 'ff02::1', '2001:db8::1']) {
    assert.equal(isPrivateHost(host), true, host)
  }
  assert.equal(isPrivateHost('example.com'), false)
  assert.equal(safeHttpUrl('https://[::ffff:7f00:1]/x'), null)
  assert.equal(listingCta({ id: 'a', title: 'Gig', ticketUrl: 'https://evil-ticketmaster.com/x' })?.label, 'More Info', 'non-seller host never earns Get Tickets (RED 796 M6)')
  // Non-ticket host still links as tickets for non-community, but
  // community label must not claim Get Tickets for a lookalike.
  assert.equal(listingCta({ id: 'a', title: 'Gig', communityKey: 'community-events', ticketUrl: 'https://evil-ticketmaster.com/x' })?.label, 'More Info')
  assert.equal(listingCta({ id: 'a', title: 'Gig', communityKey: 'community-events', ticketUrl: 'https://ticketmaster.evil.com/x' })?.label, 'More Info')
  assert.equal(listingCta({ id: 'a', title: 'Gig', communityKey: 'community-events', ticketUrl: 'https://www.ticketmaster.com.au/event/1' })?.label, 'Get Tickets')
})

test('M8 provenance judged URL and school withholding', () => {
  const bad = listingProvenance({ source: 'x', sourceUrl: 'https://user:pass@example.com/x', organiserName: 'Org', venueName: 'Hall' })
  assert.equal(bad.sourceUrl, null)
  const school = listingProvenance({
    source: 'riverside-feed', sourceUrl: 'https://riverside.example', organiserName: 'Riverside P&C',
    venueName: 'riverside primary', title: 'riverside primary fete',
  })
  assert.equal(school.sourceUrl, null)
  assert.equal(school.organiserName, null)
  assert.equal(school.venueName, null)
})

test('M2 manifest/asset binding fail closed', () => {
  const manifest = { v: 1, hash: 'abc', base: 'https://cdn.example/abc', widths: [480] }
  assert.equal(eventPictureFrom({ imageDisplay: manifest, imageWidth: 480 }), null, 'legacy unbound')
  assert.equal(eventPictureFrom({ imageDisplay: manifest }), null, 'omitted imageUrl')
  const bound = { ...manifest, sourceUrl: ' https://img.example/a.jpg ' }
  assert.ok(eventPictureFrom({ imageUrl: 'https://img.example/a.jpg', imageDisplay: bound, imageWidth: 480 }))
  assert.equal(eventPictureFrom({ imageUrl: 'https://img.example/b.jpg', imageDisplay: bound }), null)
  assert.equal(publicDisplayManifest(manifest, 'https://img.example/a.jpg'), null)
  const asset = { status: 'OK', width: 800, height: 600, sourceUrl: 'https://img.example/a.jpg', variants: { base: 'https://cdn.example/x', sizes: { card: [400] } } }
  assert.ok(publicImageAsset(asset, ' https://img.example/a.jpg '))
  assert.equal(publicImageAsset(asset, 'https://img.example/b.jpg'), null)
  assert.equal(publicImageAsset({ ...asset, sourceUrl: null }, 'https://img.example/a.jpg'), null)
  assert.equal(sanitisePublicImage({ imageUrl: 'https://img.example/a.jpg', imageDisplay: manifest, imageAsset: asset }).imageDisplay, null)
  const today = new Date('2027-01-01T00:00:00Z')
  assert.equal(displayIsReady({ imageUrl: 'https://img.example/a.jpg', imageWidth: 480, imageDisplay: manifest }), false)
  assert.equal(shouldBackfill({ imageUrl: 'https://img.example/a.jpg', imageWidth: 480, imageDisplay: manifest, date: new Date('2027-02-01') }, today), true)
})

test('M3 local snapshot rebuilds live fields', () => {
  const snapshot = {
    id: 'l1', title: 'Stale', date: '2027-01-04', time: null, venueName: 'Old',
    suburb: null, city: null, category: null, imageUrl: 'https://evil.example/x.jpg',
    isFree: false, price: null, href: '/local/evil-l1',
  }
  const local = {
    id: 'l1', title: 'riverside primary fete', description: 'Fun', category: 'COMMUNITY',
    address: '1 King St', suburb: 'Newtown', city: 'Sydney', startDate: '2027-01-03',
    endDate: null, startTime: '10:00', recurrence: 'NONE', recurUntil: null,
    priceNote: 'Gold coin', organiserName: 'riverside p&c', websiteUrl: 'https://riverside.example',
    sourceName: 'riverside', imagePath: null, sourceImageUrl: 'https://img.example/live.jpg',
    imageLocked: false, status: 'APPROVED', duplicateOfId: null, expiresAt: new Date('2027-02-01'),
  }
  const judged = judgeCollectionSnapshot(snapshot, null, local as never, new Date('2027-01-01'))
  assert.ok(!judged.title.includes('riverside'))
  assert.equal(judged.date, '2027-01-03', 'non-occurrence snapshot date replaced by live start')
  assert.equal(judged.venueName, 'Newtown')
  assert.equal(judged.imageUrl, null, 'school local image withheld')
  assert.ok(judged.href?.startsWith('/local/'))
  assert.ok(!judged.href?.includes('riverside'))
})

test('M4 status variants held in share links', () => {
  for (const raw of [{ status: 'cancelled' }, { hidden: 'true' }, { hidden: 1 }, { duplicateOfId: 123 }, { approvalState: 'pending' }, { moderationStatus: 'in-review' }, { deletedAt: '2027-01-01' }]) {
    assert.equal(snapshotStatusHeld(raw), true, JSON.stringify(raw))
  }
  const token = encodeCollectionLink({ name: 'Picks', events: [
    { id: 'e1', title: 'Gig', date: '2027-01-02', time: null, venueName: 'Hall', suburb: null },
    { id: 'e2', title: 'Off', date: '2027-01-02', time: null, venueName: 'Hall', suburb: null, status: 'cancelled' },
  ] })
  assert.deepEqual(decodeCollectionLink(token)?.events.map((e) => e.id), ['e1'])
})
