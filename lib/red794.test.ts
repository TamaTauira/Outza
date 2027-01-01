import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  HELD_BACK_TITLE_ARMS, isCancelledStatus, publicAddressMatch, publicDescriptionMatch,
  publicOrganiserName, publicSearchWords, redactSchoolNames, schoolContentTreatment,
  stripCommunityGateFields,
} from './community-shared'
import { safeHttpUrl } from './safe-url'
import { judgeGuestCollections, planJudgeParts, type JudgeCollection } from './collections-judge'
import { boardWhere, type BoardArgs } from './board-feed'
import { askTextWhere } from './ai-search-query'
import { buildConsumerExport } from './account-data'
import { cleanDisplayName, cleanPlanName } from './together'
import { handleCollectionsGet, handleCollectionsPost } from '../app/api/me/collections/route'
import { scanMismatchedBindingIds } from './images/display-backfill-run'
import { judgedChainFinal, publicEventDoorPath } from './event-door-judge'
import { discoverFirstPartyJs, fetchBaseBaseline, prePushBase, ratchetGrowth } from '../scripts/typecheck-ratchet'

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')
const SHA = 'a'.repeat(40)

// ---- H1 typecheck ratchet ----
test('H1 ratchet key is the whole signature: message AND context swaps are growth', () => {
  const base = ['lib/x.ts|TS2322|old message|0123456789ab']
  assert.deepEqual(ratchetGrowth([...base], base), [])
  // RED 796 M3: same prefix, new context signature = a swapped
  // error; the ratchet refuses it.
  assert.ok(ratchetGrowth(['lib/x.ts|TS2322|old message|fedcba987654'], base).length > 0)
  assert.ok(ratchetGrowth(['lib/x.ts|TS2322|new message|0123456789ab'], base).length > 0)
  assert.ok(ratchetGrowth([...base, ...base], base).length > 0)
  assert.deepEqual(ratchetGrowth([], base), [])
})

test('H1 pre-push base: payload before sha only, zero/missing is no base', () => {
  assert.equal(prePushBase({ before: SHA }), SHA)
  assert.equal(prePushBase({ before: '0'.repeat(40) }), null)
  assert.equal(prePushBase({}), null)
  assert.equal(prePushBase(null), null)
  assert.equal(prePushBase({ before: 'main' }), null)
})

test('H1 fetch provenance: failed push fetch fails closed, stale FETCH_HEAD never read', () => {
  const calls: string[] = []
  const git = (args: string[]) => { calls.push(args.join(' ')); throw new Error('fetch failed') }
  const out = fetchBaseBaseline({
    ci: true, eventName: 'push', eventPath: '/event.json', git,
    readEvent: () => JSON.stringify({ before: SHA }),
  })
  assert.equal(out, null)
  assert.equal(calls.some((c) => c.startsWith('show')), false)
})

test('H1 fetch provenance: FETCH_HEAD must equal the pre-push sha / origin/main', () => {
  const mk = (fetchHead: string) => (args: string[]) => {
    if (args[0] === 'fetch') return ''
    if (args[0] === 'rev-parse') return (args[1] === 'FETCH_HEAD' ? fetchHead : SHA) + '\n'
    if (args[0] === 'show') return '["a|TS1|m|0123456789ab"]'
    throw new Error(args.join(' '))
  }
  const push = { ci: true, eventName: 'push', eventPath: '/e', readEvent: () => JSON.stringify({ before: SHA }) }
  assert.deepEqual(fetchBaseBaseline({ ...push, git: mk(SHA) }), ['a|TS1|m|0123456789ab'])
  assert.equal(fetchBaseBaseline({ ...push, git: mk('b'.repeat(40)) }), null)
  assert.deepEqual(fetchBaseBaseline({ ci: true, eventName: 'pull_request', git: mk(SHA) }), ['a|TS1|m|0123456789ab'])
  assert.equal(fetchBaseBaseline({ ci: true, eventName: 'pull_request', git: mk('b'.repeat(40)) }), null)
})

test('H1 first-party JS discovery: app/lib/scripts/root + public first-party, vendored named out', () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-'))
  for (const dir of ['app', 'lib', 'scripts', 'public/abacus-viz', 'node_modules/x']) mkdirSync(join(root, dir), { recursive: true })
  writeFileSync(join(root, 'app/a.js'), '')
  writeFileSync(join(root, 'lib/b.mjs'), '')
  writeFileSync(join(root, 'scripts/c.cjs'), '')
  writeFileSync(join(root, 'root.js'), '')
  writeFileSync(join(root, 'public/sw.js'), '')
  writeFileSync(join(root, 'public/abacus-viz/echarts.min.js'), '')
  writeFileSync(join(root, 'public/abacus-viz/runtime.js'), '')
  writeFileSync(join(root, 'public/bundle.min.js'), '')
  writeFileSync(join(root, 'public/maplibre-gl-worker.mjs'), '') // named vendored bundle, out
  writeFileSync(join(root, 'node_modules/x/dep.js'), '')
  assert.deepEqual(discoverFirstPartyJs(root), ['app/a.js', 'lib/b.mjs', 'public/bundle.min.js', 'public/sw.js', 'root.js', 'scripts/c.cjs'])
})

// ---- H2 school judgement / redaction ----
test('H2 O.S.H.C / OOSH / BASC / Before-After spellings are school treatment', () => {
  for (const venueName of [
    'Riverside O.S.H.C', 'Riverside O S H C', 'Riverside OOSH', 'Riverside BASC',
    'Riverside Before-After Care', 'Riverside Before and After School Care',
    'Out of School Hours Care', 'St Joseph\'s', 'Our Lady Queen of Peace',
    'St Mary MacKillop', 'Mary MacKillop', 'All Saints',
  ]) assert.equal(schoolContentTreatment({ title: 'Fete', venueName }), true, venueName)
})

test('H2 false positive: St Marys Leagues Club stays public', () => {
  assert.equal(schoolContentTreatment({ title: 'Gig', venueName: 'St Marys Leagues Club' }), false)
  assert.match(redactSchoolNames('Live at St Marys Leagues Club'), /St Marys Leagues/)
})

test('H2 redaction: saint/Our Lady tails, separators, zero-width, fullwidth leave nothing', () => {
  for (const [text, gone] of [
    ['Our Lady Queen of Peace Primary Fete', /queen|peace/i],
    ['St Mary MacKillop Fete', /mackillop/i],
    ['Riverside.Primary.School Fete', /riverside/i],
    ['Riverside|Primary|School Fete', /riverside/i],
    ['Riverside\u200bPrimary\u200bSchool Fete', /riverside/i],
    ['Ｒｉｖｅｒｓｉｄｅ Ｐｒｉｍａｒｙ Ｓｃｈｏｏｌ Fete', /riverside/i],
    ['Riverside O.S.H.C Trivia', /riverside/i],
  ] as const) assert.ok(!gone.test(redactSchoolNames(text)), `${text} -> ${redactSchoolNames(text)}`)
})

// ---- H3 collections (behavioural route tests; RED 796 process) ----
test('H3 collections route: cursor paging walks every row once, stale upsert refused', async () => {
  const rows = Array.from({ length: 25 }, (_, i) => ({
    id: `col${i}`, name: `C${i}`, events: [] as unknown[],
    createdAt: new Date(2020, 0, 1, 0, 0, i), updatedAt: new Date(2020, 0, 2, 0, 0, i),
  }))
  const deps = {
    getSessionUser: async () => ({ id: 'user1', role: 'CONSUMER', email: 'a@example.com', name: 'A', verified: true }),
    prisma: {
      event: { findMany: async () => [] },
      localListing: { findMany: async () => [] },
      userCollection: {
        findMany: async (args: { where: Record<string, unknown>; skip: number; take: number }) => {
          // Honour the keyset cursor + snapshot bound like Prisma would.
          let pool = [...rows].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
          const bound = (args.where.updatedAt as { lte: Date } | undefined)?.lte
          if (bound) pool = pool.filter((r) => r.updatedAt <= bound)
          const or = args.where.OR as Array<Record<string, unknown>> | undefined
          if (or) {
            const lt = (or[0].updatedAt as { lt: Date }).lt
            pool = pool.filter((r) => r.updatedAt < lt)
          }
          return pool.slice(args.skip, args.skip + args.take)
        },
        findUnique: async () => rows[0],
        count: async () => 0,
        create: async (args: never) => args,
        updateMany: async () => ({ count: 1 }),
        deleteMany: async () => ({ count: 1 }),
      },
    },
  }
  const seen: string[] = []
  let cursor: string | null = null
  for (let page = 0; page < 6; page++) {
    const res = await handleCollectionsGet(new Request(
      `http://localhost/api/me/collections?owner=user1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`), deps as never)
    const body = await res.json()
    assert.equal(body.incomplete, false)
    seen.push(...body.collections.map((c: { id: string }) => c.id))
    cursor = body.nextCursor
    if (!cursor) break
  }
  assert.equal(new Set(seen).size, 25, `every collection exactly once: ${seen}`)
  const stale = await handleCollectionsPost(new Request('http://localhost/api/me/collections', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ownerId: 'user1', collection: { id: 'col0', name: 'Stale edit', events: [], updatedAt: 1 } }),
  }), deps as never)
  assert.equal(stale.status, 409, 'stale whole-collection upsert refused')
})

// ---- H4 guest judge ----
const ev = (id: string) => ({ id, title: 'Gig', date: '2027-01-02', time: null, venueName: 'Hall', suburb: null })
const rawCol = (events: ReturnType<typeof ev>[]): JudgeCollection[] =>
  [{ id: 'raw-1', name: 'Mine', events, updatedAt: 1 }]
const okRes = (collections: unknown) => ({
  ok: true, status: 200, headers: { get: () => null },
  json: async () => ({ available: true, collections, droppedCollections: 0 }),
})

test('H4 invalid events tombstone in place, neighbours keep identity', async () => {
  const fetchImpl = async (_i: string, init: { body: string }) => {
    const sent = JSON.parse(init.body).collections
    return okRes(sent.map((c: JudgeCollection) => ({
      ...c,
      events: c.events.map((e, i) => (i === 1 ? { ...e, id: 'invalid-snapshot' } : e)),
    })))
  }
  const out = await judgeGuestCollections(rawCol([ev('e1'), ev('bad id!'), ev('e3')]), fetchImpl as never, async () => {}, () => 0)
  assert.ok(out)
  assert.equal(out.dropped, 1)
  assert.equal(out.judged[0].events.length, 3)
  assert.equal(out.judged[0].events[0].id, 'e1')
  assert.equal(out.judged[0].events[1].title, 'Listing no longer available')
  assert.equal(out.judged[0].events[2].id, 'e3')
})

test('H4 identity mismatch fails closed', async () => {
  const fetchImpl = async (_i: string, init: { body: string }) => {
    const sent = JSON.parse(init.body).collections
    return okRes(sent.map((c: JudgeCollection) => ({ ...c, id: 'judge-999' })))
  }
  assert.equal(await judgeGuestCollections(rawCol([ev('e1')]), fetchImpl as never, async () => {}, () => 0), null)
})

test('H4 Retry-After HTTP-date honoured and capped; aggregate budget bounds total wait', async () => {
  const waits: number[] = []
  let calls = 0
  const fetchImpl = async () => {
    calls++
    return {
      ok: false, status: 429,
      headers: { get: () => new Date(Date.now() + 3_600_000).toUTCString() },
      json: async () => ({}),
    }
  }
  const out = await judgeGuestCollections(rawCol([ev('e1')]), fetchImpl as never,
    async (ms: number) => { waits.push(ms) }, () => 0)
  assert.equal(out, null)
  assert.ok(waits.length > 0 && waits.every((w) => w <= 65_000), `waits ${waits}`)
  assert.ok(waits.reduce((a, b) => a + b, 0) <= 120_000, `total ${waits}`)
  assert.ok(calls <= 9)
})

test('H4 planning is bounded: parts respect collection/event caps', () => {
  const many: JudgeCollection[] = Array.from({ length: 200 }, (_, i) => ({
    id: `c${i}`, name: 'C', updatedAt: 0,
    events: Array.from({ length: 10 }, (_, j) => ev(`e${i}-${j}`)),
  }))
  const parts = planJudgeParts(many)
  assert.ok(parts.length > 1)
  for (const part of parts) {
    assert.ok(part.length <= 90)
    assert.ok(part.reduce((a, p) => a + p.collection.events.length, 0) <= 450)
  }
  assert.equal(parts.flat().length, 200)
})

// ---- M1 slug-only label + nested allowlists ----
test('M1 statusSourceLabel: slug rides, free text becomes generic attribution', () => {
  const slug = stripCommunityGateFields({ id: 'e1', statusSource: 'humanitix' }) as Record<string, unknown>
  assert.equal(slug.statusSourceLabel, 'humanitix')
  const free = stripCommunityGateFields({ id: 'e1', statusSource: 'Riverside Primary School office' }) as Record<string, unknown>
  assert.equal(free.statusSourceLabel, 'a listing site')
  const slugSchool = stripCommunityGateFields({ id: 'e1', statusSource: 'riverside-primary-school' }) as Record<string, unknown>
  assert.equal(slugSchool.statusSourceLabel, 'a listing site', 'slug-shaped school name is not a source (RED 796 M1)')
})

// ---- M2 search words / suburb / LIKE safety ----
test('M2 publicSearchWords: wildcards and punctuation are no word, single chars are words', () => {
  assert.deepEqual(publicSearchWords('%_%'), [])
  assert.deepEqual(publicSearchWords('!!!'), [])
  assert.deepEqual(publicSearchWords('a b jazz'), ['a', 'b', 'jazz'])
  assert.deepEqual(publicSearchWords('100% jazz_night'), ['100', 'jazz', 'night'])
})

test('M2 LIKE-safe contains arms and content-school description exclusion', () => {
  const addr = JSON.stringify(publicAddressMatch('100%_x'))
  assert.ok(!addr.includes('100%'), addr)
  // RED 797 M-b: description arm is a cheap pre-filter; the
  // JS oracle hold over presented copy is the judgement, so
  // no venue/organiser ILIKE forest rides in SQL.
  const desc = JSON.stringify(publicDescriptionMatch('gig'))
  assert.ok(!desc.includes('venueName'), desc)
  assert.ok(!desc.includes('organiserName'), desc)
  assert.match(desc, /description/)
})

test('M2 board: wildcard search/suburb match nothing, never everything', () => {
  const args: BoardArgs = {
    page: 1, limit: 20, search: '', categories: [], subTags: [], suburb: '',
    isFree: false, maxPrice: null, isLGBTI: false, dateFrom: '', dateTo: '',
    sortBy: 'date', city: 'Sydney', promoterId: '',
  }
  assert.match(JSON.stringify(boardWhere({ ...args, search: '%%%' })), /__no_search_match__/)
  assert.match(JSON.stringify(boardWhere({ ...args, suburb: '%' })), /__no_suburb_match__/)
  assert.match(JSON.stringify(boardWhere({ ...args, suburb: '   ' })), /__no_suburb_match__/)
})

// ---- M4 backfill (behavioural; RED 796 process) ----
test('M4 backfill scan: keyset pages past normalised-equal rows, truncated at bound', async () => {
  const all = Array.from({ length: 300 }, (_, i) => ({
    id: `r${i}`, date: new Date(2099, 0, 1),
    imageUrl: `https://img.example/${i}.jpg`,
    // First 250 normalised-equal (fragment spelling), then true mismatches.
    sourceUrl: i < 250 ? `https://img.example/${i}.jpg#frag` : `https://img.example/other-${i}.jpg`,
  }))
  const fetchPage = async (cursor: { id: string } | null, pageSize: number) => {
    const start = cursor ? all.findIndex((r) => r.id === cursor.id) + 1 : 0
    return all.slice(start, start + pageSize)
  }
  const out = await scanMismatchedBindingIds(10, fetchPage as never, { maxScan: 20000 })
  assert.equal(out.ids.length, 10)
  assert.equal(out.ids[0], 'r250', 'scan reached past the normalised-equal head')
  assert.equal(out.truncated, false)
  const bounded = await scanMismatchedBindingIds(10, fetchPage as never, { maxScan: 100 })
  assert.equal(bounded.truncated, true, 'bound cuts honestly')
  assert.ok(bounded.nextCursor, 'rotating cursor resumes past the head next run')
  const resumed = await scanMismatchedBindingIds(10, fetchPage as never, { maxScan: 20000, startCursor: bounded.nextCursor })
  assert.equal(resumed.ids[0], 'r250', 'resumed scan finds the mismatches the bounded scan could not reach')
})

// ---- M5 export totals ----
test('M5 export totals never report total below returned', () => {
  const out = buildConsumerExport({
    exportedAt: new Date('2027-01-01T00:00:00Z'),
    user: {
      id: 'u1', email: 'a@b.c', name: 'A', image: null, role: 'USER', homeCity: 'Sydney',
      birthYear: null, emailVerified: null, createdAt: new Date(), updatedAt: new Date(),
    } as never,
    savedEvents: [], attendances: [], collections: [], itinerary: null,
    localListings: [], communityListings: [], togetherPlans: [],
    venueFollows: [], promoterFollows: [],
    eventSignals: [{ kind: 'view', eventId: 'e1', eventTitle: 'Gig', createdAt: new Date() }],
    eventSignalsTotal: 0,
    sectionTotals: { saved: { total: 1, returned: 3 } },
  })
  const text = JSON.stringify(out)
  assert.ok(!/"total":0,"returned":1/.test(text), text.slice(0, 400))
  assert.match(text, /"saved":\{"total":3,"returned":3,"truncated":false\}/)
})

// ---- M6 compound cancelled + organiser street handling ----
test('M6 compound cancelled statuses, negations are not cancellations', () => {
  for (const s of ['CANCELLED_BY_ORGANISER', 'cancelled-weather', 'EVENT_CANCELLED', 'cancellation', 'Cancelled'])
    assert.equal(isCancelledStatus(s), true, s)
  for (const s of ['not-cancelled', 'uncancelled', 'never cancelled', 'scheduled', null, ''])
    assert.equal(isCancelledStatus(s), false, String(s))
})

test('M6 publicOrganiserName: street segment dropped, street-word names kept', () => {
  assert.equal(publicOrganiserName('Smith Street Band'), 'Smith Street Band')
  assert.equal(publicOrganiserName('12 Smith Street Theatre Company'), '12 Smith Street Theatre Company')
  const tacked = publicOrganiserName('Riverside Collective, 12 Smith Street')
  assert.ok(tacked && !tacked.includes('12 Smith'), String(tacked))
  assert.equal(publicOrganiserName('12 Smith Street'), null)
  assert.equal(publicOrganiserName(''), null)
})

// ---- M7 duplicate chain / generic cancelled slug (behavioural) ----
test('M7 door judge: cancelled slug generic, chain judgement, public path', async () => {
  const base = {
    title: 'Riverside Gig', description: '', venueName: 'Hall', venueAddress: '1 Main St',
    organiserName: 'Org', communityKey: null, communityFlags: [], locationVisibility: null,
    childrenInImage: null, imageKidSafe: null, suburb: 'Newtown', deletedAt: null,
    approvalState: 'APPROVED', hidden: false, moderationStatus: null, duplicateOfId: null,
    updatedAt: new Date('2099-01-01T00:00:00Z'),
  }
  const cancelled = { ...base, id: 'ev9', status: 'CANCELLED_BY_ORGANISER' }
  assert.equal(await publicEventDoorPath(cancelled as never), '/events/listing-ev9',
    'compound-cancelled row discloses only the generic slug')
  const hidden = { ...base, id: 'ev10', status: 'SCHEDULED', hidden: true }
  assert.equal(await publicEventDoorPath(hidden as never), null)
  const main = { ...base, id: 'main1', status: 'SCHEDULED' }
  assert.equal(judgedChainFinal([main] as never)?.id, 'main1')
  assert.equal(judgedChainFinal([{ ...main, status: 'cancelled-weather' }] as never), null,
    'compound-cancelled chain final does not judge public')
})

// ---- M8 SQL parity: fullwidth + LIKE wildcards ----
test('M8 held-back SQL arms carry fullwidth phrases; ask words carry no wildcards', () => {
  const arms = JSON.stringify(HELD_BACK_TITLE_ARMS)
  assert.ok(arms.includes('ｐｒｉｖａｔｅ'), 'fullwidth private arm')
  const where = JSON.stringify(askTextWhere(['100%', 'jazz_night'], false))
  assert.ok(!where.includes('%'), where)
  assert.ok(!where.includes('jazz_night'), where)
})

// ---- M9 safe URL ports / NAT64 ----
test('M9 NAT64 refused whole, service/dev ports refused, normal https kept', () => {
  assert.equal(safeHttpUrl('https://[64:ff9b::8.8.8.8]/x'), null)
  assert.equal(safeHttpUrl('https://[64:ff9b:1::8.8.8.8]/x'), null)
  assert.equal(safeHttpUrl('https://example.com:8080/x'), null)
  assert.equal(safeHttpUrl('https://example.com:3000/x'), null)
  assert.equal(safeHttpUrl('https://[2001:20::1]/x'), null)
  assert.ok(safeHttpUrl('https://example.com/x'))
})

// ---- Lows: Together private-name cleaning ----
test('Low Together names: email local part only, school/street/held-back cleaned', () => {
  assert.equal(cleanDisplayName('jane.doe@example.com'), 'jane doe')
  assert.ok(!/riverside/i.test(cleanDisplayName('Riverside Primary School')))
  assert.equal(cleanPlanName('private event'), null)
  assert.ok(cleanPlanName('Saturday gig crawl'))
})
