import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  HELD_BACK_TITLE_NOT, listingCta, publicSearchWordsMatch, redactCommunityPublic,
  redactSchoolNames, schoolContentTreatment, titleHeldBack,
} from './community-shared'
import { isPrivateHost, safeHttpUrl, safeWebsiteUrl } from './safe-url'
import { publicDisplayManifest } from './images/display-spec'
import { bindingUrlsMatch, publicImageAsset } from './images/spec'
import { backfillWhere, shouldBackfill } from './images/display-backfill'
import { isDateStr } from './local-shared'

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

test('H-A school spellings: concatenated, zero-width, spaced initials, High/Secondary/Grammar/Junior, childcare/daycare/OSHC, P and C', () => {
  for (const input of [
    { title: 'Fete', venueName: 'RiversidePrimarySchool' },
    { title: 'Fete', venueName: 'riversideprimaryschool' },
    { title: 'Fete', venueName: 'Riverside\u200bPrimary\u200bSchool' },
    { title: 'Fete', venueName: 'Riverside P S' },
    { title: 'Fete', venueName: 'Riverside P.S' },
    { title: 'Fete', venueName: 'Riverside H.S' },
    { title: 'Fete', venueName: 'Riverside High' },
    { title: 'Fete', venueName: 'Riverside Secondary' },
    { title: 'Fete', venueName: 'Riverside Grammar' },
    { title: 'Fete', venueName: 'Riverside Junior' },
    { title: 'Fete', venueName: 'Sunshine Childcare' },
    { title: 'Fete', venueName: 'Little Seeds Daycare' },
    { title: 'Fete', venueName: 'Riverside OSHC' },
    { title: 'Trivia', organiserName: 'Riverside P and C' },
    { title: 'Trivia', organiserName: 'Riverside Parents & Citizens' },
    { title: 'Trivia', organiserName: 'Parents and Citizens Association' },
  ]) assert.equal(schoolContentTreatment(input), true, JSON.stringify(input))
})

test('H-A false positives stay public', () => {
  for (const input of [
    { title: 'Film Night', venueName: 'Academy Cinema' },
    { title: 'Brunch', venueName: 'Montessori Cafe' },
    { title: 'Gig', venueName: 'ELC Music' },
    { title: 'Markets', venueName: 'High Street' },
    { title: 'Footy', venueName: 'Riverside Junior Football Club' },
  ]) assert.equal(schoolContentTreatment(input), false, JSON.stringify(input))
  assert.equal(redactSchoolNames('Academy Cinema presents'), 'Academy Cinema presents')
  assert.equal(redactSchoolNames('Montessori Cafe brunch'), 'Montessori Cafe brunch')
})

test('H-A redact names: hyphen, underscore, street, concatenated', () => {
  for (const text of [
    'Riverside-Primary-School Fete',
    'Riverside_Primary_School Fete',
    '12 Smith Street Primary School Fete',
    'RiversidePrimarySchool Fete',
    'Riverside P and C Trivia',
    'Riverside Parents & Citizens Trivia',
    'Sunshine Childcare Open Day',
  ]) {
    const out = redactSchoolNames(text)
    assert.ok(!/riverside|sunshine|smith/i.test(out), `${text} -> ${out}`)
  }
})

test('H-B search word boundaries and board suburb oracle hold', () => {
  const presented = { title: 'the school Fete', suburb: 'Newtown', venueName: 'Newtown' }
  assert.equal(publicSearchWordsMatch(presented, ['rivers']), false)
  assert.equal(publicSearchWordsMatch(presented, ['newt']), false)
  assert.equal(publicSearchWordsMatch(presented, ['fete', 'newtown']), true)
  const board = read('lib/board-feed.ts')
  assert.match(board, /oracleShape/)
  assert.match(board, /board-events-v37/)
  // Board egress: judgement-only fields stripped before payload.
  assert.match(board, /description: _description, \.\.\.rest/)
})

test('H-C detail fields redact/strip for school rows', () => {
  const out = redactCommunityPublic({
    title: 'Riverside Primary School Fete', description: 'At the school',
    venueName: 'Riverside Primary School', venueAddress: '1 King St', suburb: 'Newtown',
    organiserName: 'Riverside P&C', communityKey: 'community-events',
    locationVisibility: 'PRECISE', latitude: 1, longitude: 2,
    imageUrl: 'https://img.example/kids.jpg', childrenInImage: false,
    imageKidSafe: true, communityFlags: [],
    galleryUrls: ['https://img.example/a.jpg'],
    accessibilityInfo: 'Ramp at Riverside Primary School gate',
    transportInfo: 'Bus to 1 King Street',
    ageRestriction: 'Riverside Primary School students',
    sourceEditUrl: 'https://source.example/edit', seriesKey: 'riverside-series',
    promoterId: 'promoter-1', venueId: 'venue-1', dedupeHash: 'hash-1',
  })
  assert.deepEqual(out.galleryUrls, [])
  assert.ok(!/riverside|king/i.test(out.accessibilityInfo ?? ''))
  assert.ok(!/king/i.test(out.transportInfo ?? ''))
  assert.equal(out.sourceEditUrl, null)
  assert.equal(out.seriesKey, null)
  assert.equal(out.promoterId, null)
  assert.equal(out.venueId, null)
  assert.equal(out.dedupeHash, null)
  const detail = read('lib/event-detail.ts')
  assert.match(detail, /dedupeHash: _dedupe/)
  assert.match(detail, /redacted\.source/)
  assert.match(detail, /event-core-v40/)
})

test('M2 manifest opt-in closed and binding URL normalisation', () => {
  const manifest = { v: 1, hash: 'abc', base: 'https://cdn.example/abc', widths: [480], sourceUrl: 'https://IMG.example/a.jpg/?b=2&a=1' }
  assert.ok(publicDisplayManifest(manifest, 'https://img.example/a.jpg?a=1&b=2'))
  assert.equal(publicDisplayManifest(manifest, null), null)
  assert.equal(publicDisplayManifest(manifest, undefined), null)
  assert.equal(bindingUrlsMatch('https://img.example:443/a%20b.jpg', 'https://img.example/a b.jpg'), true)
  assert.equal(bindingUrlsMatch('https://img.example/a.jpg?sig=1', 'https://img.example/a.jpg?sig=2'), false)
  const asset = { status: 'OK', width: 800, height: 600, variants: { base: 'https://cdn.example/x', sizes: { card: [400] } }, sourceUrl: 'https://img.example/a.jpg/' }
  assert.ok(publicImageAsset(asset as never, 'https://img.example/a.jpg'))
  assert.equal(publicImageAsset(asset as never, null), null)
})

test('M2 backfill queue has no tautology and ready bound rows do not queue', () => {
  const where = JSON.stringify(backfillWhere(new Date('2027-01-01T00:00:00Z')))
  assert.ok(!where.includes('"NOT":{"imageDisplay":{"path":["sourceUrl"]'), where)
  const ready = {
    imageUrl: 'https://img.example/a.jpg', imageWidth: 1200,
    imageDisplay: { v: 1, hash: 'abc', base: 'https://cdn.example/abc', widths: [480], sourceUrl: 'https://img.example/a.jpg' },
    duplicateOfId: null, date: new Date('2027-02-01T00:00:00Z'),
  }
  assert.equal(shouldBackfill(ready, new Date('2027-01-01T00:00:00Z')), false)
  const run = read('lib/images/display-backfill-run.ts')
  assert.match(run, /orderBy: \[\{ date: 'asc' \}, \{ id: 'asc' \}\]/)
})

test('M3 invalid dates, export maps once and DB error propagation, collections list bound', () => {
  assert.equal(isDateStr('2026-02-30'), false)
  assert.equal(isDateStr('2026-02-28'), true)
  assert.equal(isDateStr('2027-13-01'), false)
  const exp = read('app/api/me/export/route.ts')
  assert.match(exp, /makeSnapshotJudge/)
  assert.ok(!exp.includes("snapshot judge failed"), 'judge DB error propagates, not tombstone-all')
  const collections = read('app/api/me/collections/route.ts')
  assert.match(collections, /MAX_PAGE_EVENTS/)
  assert.match(collections, /makeSnapshotJudge/)
})

test('M4 judge door rate/body/ids caps and guest sync cleanup', () => {
  const door = read('app/api/collections/judge/route.ts')
  assert.match(door, /takePublicIpLimit/)
  assert.match(door, /MAX_TOTAL_EVENTS = 500/)
  assert.match(door, /MAX_BODY_BYTES = 256_000/)
  const guest = read('lib/collections.ts')
  assert.match(guest, /live = false/)
  assert.ok(!guest.includes('__vpGuestJudgeStop'), 'cleanup stop is the effect return, not a window hack')
  assert.match(guest, /judgeGuest/)
  assert.match(guest, /lastJudgedJson/)
})

test('M5 poster cancelled/school/organiser', () => {
  const poster = read('app/local/poster/[id]/page.tsx')
  assert.match(poster, /Listing no longer available/)
  assert.match(poster, /posterOrganiser = school \? null : publicOrganiserName/)
  assert.ok(!poster.includes('RED #'), 'no raw-hex comment for design check')
})

test('M6 duplicate metadata/query/chains/self/school slug', () => {
  const page = read('app/events/[id]/page.tsx')
  assert.match(page, /Duplicate metadata/)
  assert.ok(!page.includes('RED #'), 'no raw-hex comment for design check')
  const detail = read('lib/event-detail.ts')
  assert.match(detail, /duplicateFinalId/)
  assert.match(detail, /resolveDuplicateChain/)
  const door = read('lib/event-door-judge.ts')
  assert.match(door, /resolveDuplicateChain/)
})

test('M7 title separators, quotes, fullwidth, accent, SQL leading space, HELD arm budget', () => {
  for (const title of [
    'Private.Event', 'Private|Event', 'Private/Event', 'Private-Event',
    '"Private Event"', '“Private Event”', 'Ｐｒｉｖａｔｅ Ｅｖｅｎｔ',
    'Prívate Évènt', ' Private Event', 'Test.Gig', 'QA|Test|Gig',
  ]) assert.equal(titleHeldBack(title), true, title)
  assert.equal(titleHeldBack('Jazz at the Enmore'), false)
  const arms = (HELD_BACK_TITLE_NOT as { NOT: { OR: unknown[] } }).NOT.OR
  // RED 811 M1: featured carries the 28-arm cheap
  // prefilter instead of this list, so the <500 ceiling's
  // binding constraint is gone; 528 held arms + 26 rescue
  // arms ride board/stats/SEO/Local/partner only.
  assert.ok(arms.length < 560, `HELD arms optimised from 616, now ${arms.length}`)
  const contains = JSON.stringify(arms)
  assert.ok(contains.includes(' test '), 'leading-space SQL arm')
})

test('M8 private hosts Teredo/NAT64/mapped/doc, ports, ticket hosts', () => {
  for (const host of [
    '2001:0:4136:e378:8000:63bf:3fff:fdd2', // Teredo
    '64:ff9b:1::a00:1', // NAT64 local-use, 10.0.0.1
    '64:ff9b::a00:1', // NAT64 well-known private
    '::ffff:10.0.0.1', // mapped
    '::ffff:8.8.8.8', // mapped public form refused whole
    '2001:db8::1', '3fff::1',
  ]) assert.equal(isPrivateHost(host), true, host)
  assert.equal(safeHttpUrl('https://example.com:8443/x'), 'https://example.com:8443/x')
  assert.equal(safeHttpUrl('https://example.com:443/x'), 'https://example.com:443/x')
  assert.equal(safeWebsiteUrl('example.com:8443/x'), 'https://example.com:8443/x')
  const sub = listingCta({ id: 'a', title: 'Gig', communityKey: 'community-events', ticketUrl: 'https://events.ticketmaster.com/event/1' })
  assert.equal(sub?.label, 'Get Tickets', 'seller subdomain is a legitimate ticket host (RED 792 M8)')
  const lookalike = listingCta({ id: 'a', title: 'Gig', communityKey: 'community-events', ticketUrl: 'https://ticketmaster.com.evil.example/event/1' })
  assert.notEqual(lookalike?.label, 'Get Tickets')
  const exact = listingCta({ id: 'a', title: 'Gig', communityKey: 'community-events', ticketUrl: 'https://www.ticketmaster.com/event/1' })
  assert.equal(exact?.label, 'Get Tickets')
})

test('Lows: cache keys, nl-img diagnostic, local-ads, together caps', () => {
  assert.match(read('lib/seo-server.ts'), /landing-data-v19/)
  assert.match(read('lib/seo-server.ts'), /guide-model-v20/)
  assert.ok(!read('app/api/nl/img/route.ts').includes('x-nl-img-'))
  assert.match(read('app/api/local-ads/itinerary/route.ts'), /local-ads-itinerary-get/)
  assert.match(read('lib/together-server.ts'), /truncated:/)
  assert.match(read('app/api/me/calendar/route.ts'), /x-vibepeep-calendar-truncated/)
})
