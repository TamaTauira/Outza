import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  HELD_BACK_TITLE_ARMS, isCancelledStatus, listingCta, presentedSuburbMatches,
  redactSchoolNames, schoolContentTreatment, stripCommunityGateFields, titleHeldBack,
} from './community-shared'
import { isPrivateHost, safeHttpUrl, safeSocialUrl } from './safe-url'
import { bindingUrlsMatch } from './images/spec'
import { judgeGuestCollections, planJudgeParts } from './collections-judge'
import { judgedChainFinal } from './event-door-judge'
import { handleCollectionsGet, handleCollectionsPost } from '../app/api/me/collections/route'
import { NextRequest } from 'next/server'
import { handleExportGet } from '../app/api/me/export/route'
import { GET as calendarGet, OPTIONS as calendarOptions } from '../app/api/me/calendar/route'
import { GET as nlImgGet } from '../app/api/nl/img/route'

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const ev = (id: string, title = 'Gig') => ({
  id, title, date: '2099-01-01', time: null, venueName: 'Hall', suburb: 'Newtown',
  city: 'Sydney', category: 'Music', imageUrl: null, isFree: false, price: null, href: null,
})

test('H2 school names: Our Lady/St Mary/OSHC/before-after/bare ELC/Child Care, false positives stay', () => {
  for (const input of [
    { title: 'Fete', venueName: 'Our Lady of Mercy' },
    { title: 'Fete', venueName: 'St Mary' },
    { title: 'Fete', venueName: 'Saint Marys' },
    { title: 'Care', organiserName: 'Riverside Outside School Hours Care' },
    { title: 'Care', organiserName: 'Before & After School Care' },
    { title: 'Care', organiserName: 'Before School Care' },
    { title: 'Care', organiserName: 'After School Care' },
    { title: 'Play', venueName: 'ELC' },
    { title: 'Play', venueName: 'Child Care' },
    { title: 'Play', venueName: 'Riverside Child Care Centre' },
  ]) assert.equal(schoolContentTreatment(input), true, JSON.stringify(input))
  for (const input of [
    { title: 'Lunch', venueName: 'Senior Citizens Club' },
    { title: 'Food Festival', venueName: 'Middle Eastern Kitchen' },
    { title: 'Markets', venueName: 'Infants Clothing Shop' },
    { title: 'Mass', venueName: "St Mary's Cathedral" },
    { title: 'Mass', venueName: 'Our Lady of Mercy Church' },
  ]) assert.equal(schoolContentTreatment(input), false, JSON.stringify(input))
  assert.equal(redactSchoolNames('Senior Citizens Club presents'), 'Senior Citizens Club presents')
  assert.equal(redactSchoolNames('Middle Eastern food'), 'Middle Eastern food')
  // Parked-phrase literal collision: a literal park token in the
  // input must not restore or eat a parked phrase.
  const tricky = 'Senior Citizens Club \u00020\u0002 night'
  assert.ok(redactSchoolNames(tricky).includes('Senior Citizens Club'))
  // RED 811 L1: control chars are category-stripped from
  // public text; the parked phrase and its neighbours
  // survive, the \u0002 park-token bytes do not.
  assert.ok(redactSchoolNames(tricky).includes('0'))
  assert.ok(!redactSchoolNames(tricky).includes('\u0002'))
})

test('H4 guest judge: duplicate ids and oversized slices keep identity by index', async () => {
  const big = Array.from({ length: 600 }, (_, i) => ev(`e${i}`))
  const raw = [
    { id: 'dup', name: 'First', events: big, updatedAt: 1 },
    { id: 'dup', name: 'Second', events: [ev('x1')], updatedAt: 2 },
    { id: 'x'.repeat(200), name: 'N'.repeat(500), events: [ev('y1', 'T'.repeat(5000))], updatedAt: 3 },
  ]
  const seenBodies: { collections: { id: string; name: string; events: unknown[] }[] }[] = []
  const fetchImpl = async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body)
    seenBodies.push(body)
    return {
      ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ available: true, droppedCollections: 0, collections: body.collections }),
    }
  }
  const result = await judgeGuestCollections(raw as never, fetchImpl as never, async () => {}, () => 0)
  assert.ok(result)
  assert.equal(result.judged.length, 3)
  assert.equal(result.judged[0].id, 'dup')
  assert.equal(result.judged[0].events.length, 600)
  assert.equal(result.judged[1].id, 'dup')
  assert.equal(result.judged[1].name, 'Second')
  assert.equal(result.judged[2].id, 'x'.repeat(200))
  for (const body of seenBodies) {
    assert.ok(body.collections.length <= 90)
    for (const c of body.collections) {
      assert.match(c.id, /^judge-\d+$/)
      assert.ok(c.name.length <= 80)
    }
  }
  assert.ok(planJudgeParts(raw as never).length >= 2)
})

test('H4 guest judge: dropped/short answer fails alignment, never shifts', async () => {
  const raw = [{ id: 'a', name: 'A', events: [ev('e1')], updatedAt: 1 }]
  const short = async () => ({
    ok: true, status: 200, headers: { get: () => null },
    json: async () => ({ available: true, droppedCollections: 1, collections: [] }),
  })
  assert.equal(await judgeGuestCollections(raw as never, short as never, async () => {}, () => 0), null)
})

test('H4 guest judge: backoff honours Retry-After minute window with jitter', async () => {
  const raw = [{ id: 'a', name: 'A', events: [ev('e1')], updatedAt: 1 }]
  let calls = 0
  const sleeps: number[] = []
  const fetchImpl = async (_url: string, init: { body: string }) => {
    calls++
    if (calls === 1) {
      return { ok: false, status: 429, headers: { get: () => '60' }, json: async () => ({}) }
    }
    const body = JSON.parse(init.body)
    return {
      ok: true, status: 200, headers: { get: () => null },
      json: async () => ({ available: true, droppedCollections: 0, collections: body.collections }),
    }
  }
  const result = await judgeGuestCollections(raw as never, fetchImpl as never,
    async (ms: number) => { sleeps.push(ms) }, () => 0.5)
  assert.ok(result)
  assert.equal(calls, 2)
  assert.equal(sleeps.length, 1)
  assert.ok(sleeps[0] >= 60_000 && sleeps[0] <= 61_000, `sleep ${sleeps[0]}`)
})

test('H3 collections GET pages a large account; POST refuses long ids and deletes', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    id: `col${i}`, name: `C${i}`, events: [], updatedAt: new Date(2099, 0, 1),
  }))
  const deps = {
    getSessionUser: async () => ({ id: 'user1', role: 'CONSUMER', email: 'a@example.com', name: 'A', verified: true }),
    prisma: {
      event: { findMany: async () => [] },
      localListing: { findMany: async () => [] },
      userCollection: {
        findMany: async (args: { skip: number; take: number }) => rows.slice(args.skip, args.skip + args.take),
        findUnique: async () => null,
        count: async () => rows.length,
        upsert: async (args: never) => args,
        create: async (args: never) => args,
        updateMany: async () => ({ count: 1 }),
        deleteMany: async () => ({ count: 1 }),
      },
    },
  }
  const page1 = await (await handleCollectionsGet(
    new Request('http://localhost/api/me/collections?owner=user1'), deps as never)).json()
  assert.equal(page1.collections.length, 10)
  assert.equal(page1.truncated, true)
  assert.equal(page1.nextOffset, 10)
  const page3 = await (await handleCollectionsGet(
    new Request('http://localhost/api/me/collections?owner=user1&offset=20'), deps as never)).json()
  assert.equal(page3.collections.length, 5)
  assert.equal(page3.truncated, false)
  const stale = await handleCollectionsGet(
    new Request('http://localhost/api/me/collections?owner=other'), deps as never)
  assert.equal(stale.status, 409)
  const longId = await handleCollectionsPost(new Request('http://localhost/api/me/collections', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ownerId: 'user1', collection: { id: 'x'.repeat(81), name: 'A', events: [] } }),
  }), deps as never)
  assert.equal(longId.status, 400)
  const del = await handleCollectionsPost(new Request('http://localhost/api/me/collections', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ownerId: 'user1', deleteId: 'col1' }),
  }), deps as never)
  assert.equal(del.status, 200)
  const delLong = await handleCollectionsPost(new Request('http://localhost/api/me/collections', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ownerId: 'user1', deleteId: 'x'.repeat(81) }),
  }), deps as never)
  assert.equal(delLong.status, 400)
})

test('M1 payload family strip: duplicate/statusSource/series/source never ride raw', () => {
  const stripped = stripCommunityGateFields({
    id: 'e1', title: 'Gig', duplicateOfId: 'main1', statusSource: 'organiser',
    seriesKey: 'riverside primary school|hall', source: 'humanitix', sources: ['humanitix'],
  }) as Record<string, unknown>
  assert.equal('duplicateOfId' in stripped, false)
  assert.equal('statusSource' in stripped, false)
  assert.equal('source' in stripped, false)
  assert.equal('sources' in stripped, false)
  assert.ok(typeof stripped.statusSourceLabel === 'string' || stripped.statusSourceLabel === null)
  assert.ok(typeof stripped.seriesKey === 'string')
  assert.equal(String(stripped.seriesKey).includes('riverside'), false)
  const detail = read('lib/event-detail.ts')
  assert.match(detail, /priceNote/)
  assert.match(read('app/local/poster/[id]/page.tsx'), /isCancelledStatus/)
})

test('M2 suburb: phrase/business/empty/prefix and address tail', () => {
  assert.equal(presentedSuburbMatches({ suburb: 'Waverley', venueName: 'Bondi Junction Hotel' }, 'Bondi Junction'), false)
  assert.equal(presentedSuburbMatches({ suburb: 'Bondi Junction', venueName: 'Hall' }, 'Bondi'), false)
  assert.equal(presentedSuburbMatches({ suburb: 'Bondi Junction', venueName: 'Hall' }, 'Bondi Junction'), true)
  assert.equal(presentedSuburbMatches({ suburb: null, venueAddress: '1 Oxford St, Bondi Junction NSW 2022' }, 'Bondi Junction'), true)
  assert.equal(presentedSuburbMatches({ suburb: 'Bondi' }, ''), false)
  assert.match(read('lib/board-feed.ts'), /publicDescriptionMatch/)
})

test('M4 binding normalisation: credentials hashed, query/fragment canonical', () => {
  assert.equal(bindingUrlsMatch('https://user:pass@img.example/a.jpg', 'https://user:pass@img.example/a.jpg'), true)
  assert.equal(bindingUrlsMatch('https://user:pass@img.example/a.jpg', 'https://user:other@img.example/a.jpg'), false)
  assert.equal(bindingUrlsMatch('https://img.example/a.jpg?b=2&a=1#frag', 'https://img.example/a.jpg?a=1&b=2'), true)
  assert.equal(bindingUrlsMatch('https://img.example/a.jpg?a', 'https://img.example/a.jpg?a='), true)
  const backfill = read('lib/images/display-backfill-run.ts')
  assert.match(backfill, /mismatchedBindingPage/)
  assert.doesNotMatch(backfill, /\.catch\(\(\) => \[\]\)/)
})

test('M5 export auth outage is 503, not 401/500 (RED 795 M5)', async () => {
  const res = await handleExportGet({
    getSessionUser: async () => { throw new Error('auth down') },
    prisma: {} as never,
  } as never)
  assert.equal(res.status, 503)
  const src = read('app/api/me/export/route.ts')
  assert.match(src, /itineraryItems/)
  assert.match(src, /newsletterClicksAllSends/)
  assert.doesNotMatch(src, /console\.error\('Export failed:', err\)/)
})

test('M6/M7 cancelled variants and duplicate chain judgement', () => {
  for (const s of ['CANCELLED', 'Cancelled', 'canceled', 'CANCELED', ' cancelled ']) {
    assert.equal(isCancelledStatus(s), true, s)
  }
  assert.equal(isCancelledStatus('SCHEDULED'), false)
  const base = {
    title: 'Gig', description: '', venueName: 'Hall', venueAddress: '1 Main St',
    organiserName: 'Org', communityKey: null, communityFlags: [], locationVisibility: null,
    childrenInImage: null, imageKidSafe: null, suburb: 'Newtown', deletedAt: null,
    approvalState: 'APPROVED', hidden: false, moderationStatus: null, status: 'SCHEDULED',
  }
  const schoolHop = { ...base, id: 'hop', title: 'Riverside Primary School Fete', venueName: 'Riverside Primary School', duplicateOfId: 'main' }
  const main = { ...base, id: 'main', duplicateOfId: null }
  assert.equal(judgedChainFinal([schoolHop, main] as never), null)
  const cancelledMain = { ...main, status: 'Cancelled' }
  assert.equal(judgedChainFinal([cancelledMain] as never), null)
  assert.equal(judgedChainFinal([main] as never)?.id, 'main')
  assert.match(read('lib/event-door-judge.ts'), /WITH RECURSIVE/)
})

test('M8 SQL/JS parity corpus: separators and word boundaries', () => {
  for (const title of ['Private Event', 'Private; Event', 'Private: Event', 'Private--Event', 'Private  Event', 'Invite Only', 'School Formal']) {
    assert.equal(titleHeldBack(title), true, title)
  }
  for (const title of ['Private Partying Live', 'Invitational Only Gig', 'School Formalwear Sale']) {
    assert.equal(titleHeldBack(title), false, title)
  }
  const arms = JSON.stringify(HELD_BACK_TITLE_ARMS)
  assert.ok(arms.includes('private;event'))
  // RED 798 M5: double-space/dash-run separators left the SQL
  // arm list for search latency; titleHeldBack above proves JS
  // shaping still holds those spellings on every surface.
  assert.equal(arms.includes('private  event'), false)
  // LIKE underscore (RED 804 M1): the underscore separator
  // arm rides escaped, so it matches a literal underscore
  // only — never a bare wildcard spelling of a held phrase
  // (DB LIKE behaviour NOT TESTED).
  assert.equal(arms.includes('private\\\\_event'), true, 'underscore separator arm is escaped literal text in the arm list')
  assert.equal(arms.includes('private_event'), false, 'no bare underscore wildcard arm')
})

test('M9 ports, ticket subdomain trust, NAT64 forms', () => {
  assert.equal(safeHttpUrl('https://venue.example:0/book'), null)
  assert.equal(safeHttpUrl('https://venue.example:22/book'), null)
  assert.equal(safeHttpUrl('https://venue.example:8443/book'), 'https://venue.example:8443/book')
  assert.equal(safeSocialUrl('https://instagram.com:8443/vibe.peep', 'instagram.com'), null)
  const evil = listingCta({ id: 'e1', title: 'Gig', ticketUrl: 'https://evil.humanitix.com/gig', communityKey: null, source: 'humanitix' } as never)
  assert.notEqual(evil?.label, 'Get Tickets')
  const good = listingCta({ id: 'e1', title: 'Gig', ticketUrl: 'https://events.humanitix.com/gig', communityKey: null, source: 'humanitix' } as never)
  assert.equal(good?.label, 'Get Tickets')
  assert.equal(isPrivateHost('64:ff9b::808:808'), true)
  assert.equal(isPrivateHost('64:ff9b:1::808:808'), true)
  assert.equal(isPrivateHost('64:ff9b::a9fe:a9fe'), true)
})

test('Lows: exact caps, together truncation, ops validation, calendar/nl-img doors', async () => {
  assert.match(read('app/api/events/stats/route.ts'), /take: 20_001/)
  assert.match(read('app/api/local-ads/itinerary/route.ts'), /take: 201/)
  assert.match(read('lib/together-server.ts'), /take: 31/)
  assert.match(read('app/api/together/route.ts'), /truncated/)
  const ops = read('lib/ops/apply.ts')
  assert.match(ops, /parsedDate\.toISOString\(\)\.slice\(0, 10\) === date/)
  assert.match(ops, /typeof input\.patch\?\.lat === 'number'/)
  const cal = await calendarGet()
  assert.ok([401, 400, 404].includes(cal.status), `calendar unauthenticated ${cal.status}`)
  const calOpt = await calendarOptions()
  assert.equal(calOpt.status, 405)
  assert.match(calOpt.headers.get('cache-control') ?? '', /no-store/)
  const img = await nlImgGet(new NextRequest('http://localhost/api/nl/img?e=bogus&k=thumb'))
  assert.ok(img.status >= 200 && img.status < 500)
  assert.equal(img.headers.get('x-debug'), null)
})

test('H1 typecheck gate shape: ratchet, context, global, crash, stale, checkJs', () => {
  const gate = read('scripts/check-typecheck.ts') + read('scripts/typecheck-ratchet.ts')
  assert.match(gate, /origin\/main/)
  assert.match(gate, /contextHash/)
  assert.match(gate, /global\/config diagnostic/)
  assert.match(gate, /crash, failing closed/)
  assert.match(gate, /stale baseline/)
  assert.match(gate, /discoverFirstPartyJs/)
  const checkjs = JSON.parse(read('tsconfig.checkjs.json'))
  assert.equal(checkjs.compilerOptions.checkJs, true)
  assert.ok(checkjs.include.includes('*.js'))
  assert.match(gate, /fetch', '--depth=1', 'origin'/)
})
