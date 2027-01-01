import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { NextRequest } from 'next/server'
import {
  HELD_BACK_TITLE_ARMS, listingCta, publicSearchWordsMatch, redactSchoolNames,
  schoolContentTreatment, titleHeldBack,
} from './community-shared'
import { isPrivateHost, safeHttpUrl } from './safe-url'
import { bindingUrlsMatch } from './images/spec'
import { handleCollectionsPost } from '../app/api/me/collections/route'
import { GET as calendarGet, OPTIONS as calendarOptions } from '../app/api/me/calendar/route'
import { GET as nlImgGet } from '../app/api/nl/img/route'

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

test('H1 signed-in collections POST judges and upserts (behavioural route test)', async () => {
  let upserted: { data: { events: { title: string; venueName: string }[] } } | null = null
  const liveEvent = {
    id: 'ev1', title: 'Riverside Primary School Fete', date: new Date('2099-01-01T00:00:00Z'),
    time: '10:00', venueName: 'Riverside Primary School', venueAddress: '1 School Road',
    suburb: 'Newtown', city: 'Sydney', category: 'Community', isFree: true, price: null,
    imageUrl: null, description: 'Fete', organiserName: 'Riverside P&C',
    latitude: -33.8, longitude: 151.1, deletedAt: null, approvalState: 'APPROVED',
    hidden: false, moderationStatus: null, status: 'SCHEDULED', duplicateOfId: null,
    communityKey: 'school-fundraisers', locationVisibility: 'SUBURB',
    childrenInImage: false, imageKidSafe: false, communityFlags: ['SCHOOL'],
  }
  const deps = {
    getSessionUser: async () => ({ id: 'user1', role: 'CONSUMER', email: 'a@example.com', name: 'A', verified: true }),
    prisma: {
      event: { findMany: async () => [liveEvent] },
      localListing: { findMany: async () => [] },
      userCollection: {
        findUnique: async () => null,
        count: async () => 0,
        create: async (args: never) => { upserted = args; return args },
        updateMany: async () => ({ count: 1 }),
        deleteMany: async () => ({ count: 0 }),
        findMany: async () => [],
      },
    },
  }
  const res = await handleCollectionsPost(new Request('http://localhost/api/me/collections', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      ownerId: 'user1',
      collection: {
        id: 'col1', name: 'Mine',
        events: [{ id: 'ev1', title: 'Raw Stored Title', date: '2099-01-01', time: null, venueName: 'Raw Venue', suburb: null, city: null, category: null, imageUrl: null, isFree: false, price: null, href: null }],
      },
    }),
  }), deps as never)
  assert.equal(res.status, 200)
  assert.ok(upserted)
  const stored = (upserted as unknown as { data: { events: { title: string; venueName: string }[] } }).data.events[0]
  assert.equal(stored.title.includes('Riverside'), false, 'judged title is redacted, not the raw snapshot')
  assert.equal(stored.venueName, 'Newtown')
})

test('H2 school terms: Infants/Middle/Senior/E.L.C/Child-Care/Vacation Care/PandC', () => {
  for (const input of [
    { title: 'Fete', venueName: 'Riverside Infants' },
    { title: 'Fete', venueName: 'Riverside Middle' },
    { title: 'Fete', venueName: 'Riverside Senior' },
    { title: 'Fete', venueName: 'Sunshine E.L.C' },
    { title: 'Fete', venueName: 'Sunshine Child-Care' },
    { title: 'Fete', venueName: 'Sunshine Vacation Care' },
    { title: 'Trivia', organiserName: 'Riverside PandC' },
    { title: 'Fete', venueName: 'Vacation Care' },
  ]) assert.equal(schoolContentTreatment(input), true, JSON.stringify(input))
  assert.equal(redactSchoolNames('Riverside Infants fete').includes('Riverside'), false)
  assert.equal(redactSchoolNames('Sunshine E.L.C fete').includes('Sunshine'), false)
  assert.equal(redactSchoolNames('Sunshine Vacation Care fete').includes('Sunshine'), false)
  assert.equal(redactSchoolNames('Riverside PandC trivia').includes('Riverside'), false)
})

test('false positives: Academy/College of Fine Arts, Childcare Union, Daycare Records', () => {
  for (const input of [
    { title: 'Exhibition', venueName: 'Academy of Fine Arts' },
    { title: 'Exhibition', venueName: 'College of Fine Arts' },
    { title: 'Meeting', organiserName: 'Childcare Union' },
    { title: 'Gig', venueName: 'Daycare Records' },
  ]) assert.equal(schoolContentTreatment(input), false, JSON.stringify(input))
  assert.equal(redactSchoolNames('Academy of Fine Arts presents'), 'Academy of Fine Arts presents')
  assert.equal(redactSchoolNames('Daycare Records presents'), 'Daycare Records presents')
})

test('redactSchoolNames: greedy preceding words, High Street, Junior Football', () => {
  const out = redactSchoolNames('Live at the Enmore Theatre near Riverside Primary School')
  assert.ok(out.includes('Enmore Theatre'), out)
  assert.equal(out.includes('Riverside'), false, out)
  assert.equal(redactSchoolNames('Meet at 12 High Street'), 'Meet at nearby')
  assert.ok(redactSchoolNames('Riverside Junior Football Club').includes('Junior Football'))
})

test('H2 detail allowlist carries no internal judgement fields', () => {
  const src = read('lib/event-detail.ts')
  const fields = src.slice(src.indexOf('const DETAIL_FIELDS'), src.indexOf('] as const', src.indexOf('const DETAIL_FIELDS')))
  for (const banned of ['imageAssetId', 'duplicateOfId', 'submissionState', 'approvalState', 'statusSource', 'hidden', 'moderationStatus', 'deletedAt', 'dedupeHash', 'materialConflict', 'templateKey']) {
    assert.equal(fields.includes(`'${banned}'`), false, banned)
  }
  assert.ok(src.includes('statusInfo(event.status, schoolRow ? null : event.statusSource)'), 'quality status source redacted for school rows')
})

test('H3 search: multiword suburb, accents, apostrophes, prefix oracle tightened', () => {
  const presented = {
    title: 'Fete', suburb: 'Bondi Junction', city: 'Sydney', category: 'Community',
    subTags: [], venueName: 'Newtown', venueAddress: null, description: "Café O'Connor night",
  }
  assert.equal(publicSearchWordsMatch(presented, ['Bondi Junction']), true)
  assert.equal(publicSearchWordsMatch(presented, ['cafe']), true)
  assert.equal(publicSearchWordsMatch(presented, ["o'connor"]), true)
  assert.equal(publicSearchWordsMatch(presented, ['oconnor']), true)
  // Prefix completes a place token, never a title/venue token.
  assert.equal(publicSearchWordsMatch(presented, ['bond']), true)
  assert.equal(publicSearchWordsMatch({ ...presented, title: 'Riverside Fete' }, ['riversi']), false)
  assert.equal(publicSearchWordsMatch(presented, ['newtow']), false)
})

test('M2 binding: userinfo is part of the binding, fragment and slash spellings match', () => {
  assert.equal(bindingUrlsMatch('https://user:pass@img.example/a.jpg', 'https://img.example/a.jpg'), false)
  assert.equal(bindingUrlsMatch('https://img.example/a.jpg#frag', 'https://img.example/a.jpg'), true)
  assert.equal(bindingUrlsMatch('https://img.example//a.jpg/', 'https://img.example/a.jpg'), true)
})

test('M7 title separators: JS and SQL arms agree on colon/semicolon/parens', () => {
  for (const title of ['Private: Event', 'Private; Party', '(Private Event)', 'Invite: Only', 'School: Formal']) {
    assert.equal(titleHeldBack(title), true, title)
  }
  const arms = JSON.stringify(HELD_BACK_TITLE_ARMS)
  assert.ok(arms.includes('private:event'), 'SQL colon arm')
  assert.ok(arms.includes('private;event'), 'SQL semicolon arm')
  assert.ok(arms.includes('private\\tevent') || arms.includes('private\tevent'), 'SQL tab arm')
})

test('M8 ticket subdomains and legitimate ports; NAT64 refused whole (RED 795 M9)', () => {
  const cta = listingCta({ id: 'ev1', title: 'Gig', ticketUrl: 'https://events.humanitix.com/gig', communityKey: null, source: 'humanitix' })
  assert.equal(cta?.label, 'Get Tickets')
  assert.equal(listingCta({ id: 'ev1', title: 'Gig', ticketUrl: 'https://humanitix.com.evil.example/gig', communityKey: null })?.label, 'More Info',
    'non-seller host links as More Info, never Get Tickets (RED 796 M6)')
  assert.equal(safeHttpUrl('https://venue.example:8443/book'), 'https://venue.example:8443/book')
  assert.equal(safeHttpUrl('https://127.0.0.1:8443/book'), null)
  assert.equal(isPrivateHost('64:ff9b::808:808'), true, 'NAT64 refused whole, public embedded or not')
  assert.equal(isPrivateHost('64:ff9b::a9fe:a9fe'), true, 'NAT64 wrapping metadata stays private')
  assert.equal(isPrivateHost('64:ff9b:1::808:808'), true, 'local-use NAT64 stays private')
})

test('Low calendar behavioural: anonymous 401, OPTIONS 405 no-store', async () => {
  const res = await calendarGet()
  assert.equal(res.status, 401)
  const options = await calendarOptions()
  assert.equal(options.status, 405)
  assert.equal(options.headers.get('cache-control'), 'no-store')
  assert.equal(options.headers.get('allow'), 'GET, HEAD')
})

test('Low nl/img behavioural: invalid id answers the generic placeholder shape', async () => {
  const res = await nlImgGet(new NextRequest('http://localhost/api/nl/img?e=bogus&k=thumb'))
  assert.ok([200, 404].includes(res.status))
  assert.equal(res.headers.get('cache-control'), 'private, no-store')
  assert.equal([...res.headers.keys()].some((h) => h.toLowerCase().startsWith('x-nl-img')), false)
})
