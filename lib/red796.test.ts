import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  NOT_CANCELLED_STATUS_WHERE, PUBLIC_DISCOVERY_AND, isCancelledStatus,
  listingCta, publicDescriptionMatch, publicOrganiserName, publicSearchWords,
  publicSearchWordsTruncated, redactSchoolNames, schoolContentTreatment,
  stripCommunityGateFields, titleHeldBack,
} from './community-shared'
import { sourceLabel, statusInfo } from './quality'
import { safeHttpUrl } from './safe-url'
import { boardWhere, type BoardArgs } from './board-feed'
import { handleCollectionsGet, handleCollectionsPost } from '../app/api/me/collections/route'
import { applyCollectionsCommit } from './collections'
import { cleanDisplayName } from './together'
import { judgeGuestCollections } from './collections-judge'
import { reportedStatusNote } from './listing-freshness'

const read = (rel: string) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

// ---- H-A school judgement / redaction ----
test('H-A bare saints judge and redact; saint places stay public', () => {
  for (const venueName of ['St Joseph', 'St Josephs', 'Saint Joseph', 'St Patrick',
    'St Francis', 'St Anthony', 'St Clare', 'St Brigid', "St Joseph's",
    'Riverside O\u200bSHC', 'Riverside O.S.H.C', 'Riverside OOSH', 'Riverside BASC',
    'Our Lady Queen of Peace', 'St Mary MacKillop'])
    assert.equal(schoolContentTreatment({ title: 'Fete', venueName }), true, venueName)
  for (const venueName of ['All Saints Winery', 'Mary MacKillop Place', 'St Marys Leagues Club',
    'Before After Band', 'BASC Records'])
    assert.equal(schoolContentTreatment({ title: 'Gig', venueName }), false, venueName)
  assert.equal(redactSchoolNames('St Joseph Fete'), 'the school Fete')
  assert.equal(redactSchoolNames('Riverside Primary\u200bSchool Fete'), 'the school Fete')
  assert.equal(redactSchoolNames('Riverside O\u200bSHC Trivia'), 'the school Trivia')
  assert.equal(redactSchoolNames('All Saints Winery Tour'), 'All Saints Winery Tour')
  assert.equal(redactSchoolNames('Mary MacKillop Place Gig'), 'Mary MacKillop Place Gig')
  assert.equal(schoolContentTreatment({ title: 'St Joseph Fete' }), true)
  assert.equal(schoolContentTreatment({ title: 'St Patrick Day Parade' }), false)
})

// ---- H-B compound cancelled everywhere ----
test('H-B compound-cancelled SQL arm + board + detail label', () => {
  const arm = JSON.stringify(NOT_CANCELLED_STATUS_WHERE)
  for (const term of ['cancelled', 'canceled', 'cancellation', 'uncancelled'])
    assert.ok(arm.includes(term), term)
  assert.ok(JSON.stringify(PUBLIC_DISCOVERY_AND).includes('cancellation'))
  const args: BoardArgs = {
    page: 1, limit: 20, search: '', categories: [], subTags: [], suburb: '',
    isFree: false, maxPrice: null, isLGBTI: false, dateFrom: '', dateTo: '',
    sortBy: 'date', city: 'Sydney', promoterId: '',
  }
  const where = JSON.stringify(boardWhere(args))
  assert.ok(where.includes('cancellation'), 'board excludes compound-cancelled in SQL')
  assert.ok(!where.includes('"status":{"not":"CANCELLED"}'), 'no exact-only exclusion')
  assert.equal(statusInfo('CANCELLED_BY_ORGANISER', 'humanitix')?.label, 'Cancelled')
  assert.equal(statusInfo('cancelled-weather')?.label, 'Cancelled')
  assert.equal(statusInfo('not-cancelled'), null)
  assert.equal(isCancelledStatus('EVENT_CANCELLED'), true)
})

test('H-B census pin: discovery consumers carry the shared arm, no exact copies', () => {
  const consumers = [
    'lib/board-feed.ts', 'lib/community.ts', 'lib/event-detail.ts',
    'lib/promoter-listing.ts', 'lib/public-promoter.ts', 'lib/seo-server.ts',
    'app/api/ai-search/route.ts', 'app/api/featured/route.ts',
    'app/api/app/v1/me/following/route.ts', 'app/api/me/follows/route.ts',
  ]
  for (const path of consumers) {
    const src = read(path)
    assert.ok(src.includes('NOT_CANCELLED_STATUS_WHERE') || src.includes('PUBLIC_DISCOVERY_AND'), path)
    assert.ok(!src.includes("status: { not: 'CANCELLED' }"), `${path} exact-only cancelled exclusion`)
  }
})

// ---- H-C collections ----
function collectionsDeps(rows: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
  return {
    getSessionUser: async () => ({ id: 'user1', role: 'CONSUMER', email: 'a@example.com', name: 'A', verified: true }),
    prisma: {
      event: { findMany: async () => [] },
      localListing: { findMany: async () => [] },
      userCollection: {
        findMany: async () => rows,
        findUnique: async () => rows[0] ?? null,
        count: async () => 0,
        create: async (args: never) => args,
        updateMany: async () => ({ count: 1 }),
        deleteMany: async () => ({ count: 1 }),
        ...extra,
      },
    },
  }
}
const post = (body: unknown, deps: unknown) => handleCollectionsPost(new Request('http://localhost/api/me/collections', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}), deps as never)

test('H-C unstamped upsert cannot overwrite a stamped newer row; identical retry passes', async () => {
  const existing = {
    id: 'col1', name: 'Newer', events: [], createdAt: new Date(2099, 0, 1),
    updatedAt: new Date(2099, 0, 2),
  }
  for (const updatedAt of [0, undefined]) {
    const res = await post({ ownerId: 'user1', collection: { id: 'col1', name: 'Legacy overwrite', events: [], updatedAt } },
      collectionsDeps([existing]))
    assert.equal(res.status, 409, `unstamped ${updatedAt} refused`)
  }
  const identical = await post({ ownerId: 'user1', collection: { id: 'col1', name: 'Newer', events: [] } },
    collectionsDeps([existing]))
  assert.equal(identical.status, 200, 'identical retry passes')
})

test('H-C CAS: newer edit during write wins, stale write refused', async () => {
  const before = {
    id: 'col1', name: 'Before', events: [], createdAt: new Date(2099, 0, 1),
    updatedAt: new Date(2099, 0, 2),
  }
  const after = { ...before, name: 'Newer edit', updatedAt: new Date(2099, 0, 3) }
  let reads = 0
  const deps = collectionsDeps([before], {
    findUnique: async () => (++reads === 1 ? before : after),
    updateMany: async () => ({ count: 0 }), // CAS lost: row changed under us
  })
  const res = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'My edit', events: [], updatedAt: before.updatedAt.getTime() + 1000 } },
    deps)
  assert.equal(res.status, 409, 'lost CAS re-judges staleness and refuses')
})

test('H-C malformed snapshot quarantines one collection, sync not wedged', async () => {
  const rows = [
    { id: 'good', name: 'Good', events: [], createdAt: new Date(2099, 0, 1), updatedAt: new Date(2099, 0, 2) },
    { id: 'bad', name: 'Bad', events: [{ nope: true }], createdAt: new Date(2099, 0, 1), updatedAt: new Date(2099, 0, 2) },
  ]
  const res = await handleCollectionsGet(
    new Request('http://localhost/api/me/collections?owner=user1'), collectionsDeps(rows) as never)
  const body = await res.json()
  assert.equal(body.incomplete, false, 'quarantine is not a permanent incomplete wedge')
  assert.deepEqual(body.quarantined, ['bad'])
  assert.equal(body.collections.find((c: { id: string }) => c.id === 'bad').quarantined, true)
  assert.equal(body.collections.length, 2)
})

test('H-C shifted set during paging signals incomplete', async () => {
  const row = { id: 'col1', name: 'A', events: [], createdAt: new Date(2099, 0, 1), updatedAt: new Date(2099, 0, 2) }
  const deps = collectionsDeps([row], { count: async () => 1 }) // a row moved past the bound
  const cursor = Buffer.from(JSON.stringify({ u: row.updatedAt.getTime(), c: row.createdAt.getTime(), i: 'col0', b: Date.now() - 1000 })).toString('base64url')
  const res = await handleCollectionsGet(
    new Request(`http://localhost/api/me/collections?owner=user1&cursor=${cursor}`), deps as never)
  const body = await res.json()
  assert.equal(body.incomplete, true, 'mid-sync edit signals incomplete, cache not overwritten blind')
})

// ---- M1 source label allowlist ----
test('M1 sourceLabel/statusNote/slug are allowlist-only', () => {
  assert.equal(sourceLabel('humanitix'), 'Humanitix')
  assert.equal(sourceLabel('Riverside Primary School office'), 'a listing site')
  assert.equal(sourceLabel('riverside-primary-school'), 'a listing site')
  assert.equal(statusInfo('CANCELLED', 'Riverside Primary School office')?.note.includes('Riverside'), false)
  const note = reportedStatusNote('CANCELLED_RIVERSIDE_PRIMARY_SCHOOL', 'a listing site')
  assert.ok(note && !note.includes('riverside'), String(note))
  const stripped = stripCommunityGateFields({ statusSource: 'riverside-primary-school' }) as Record<string, unknown>
  assert.equal(stripped.statusSourceLabel, 'a listing site')
})

// ---- M2 organiser street tails ----
test('M2 publicOrganiserName strips street tails in every separator form', () => {
  for (const name of ['Riverside Collective 12 Smith Street',
    'Riverside Collective - 12 Smith Street',
    'Riverside Collective (12 Smith Street)',
    'Riverside Collective, 12 Smith Street'])
    assert.equal(publicOrganiserName(name), 'Riverside Collective', name)
  assert.equal(publicOrganiserName('Smith Street Band'), 'Smith Street Band')
  assert.equal(publicOrganiserName('12 Smith Street Theatre Company'), '12 Smith Street Theatre Company')
})

// ---- M4 cross-tab lock ----
test('M4 concurrent commits under the lock lose no collection', async () => {
  const store = new Map<string, string>()
  const g = globalThis as Record<string, unknown>
  const priorStorage = g.localStorage
  const priorNavigator = g.navigator
  const priorWindow = g.window
  g.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
  }
  g.window = { dispatchEvent: () => true }
  // A serialising Web Lock with a delay inside, like two tabs.
  let chain: Promise<unknown> = Promise.resolve()
  Object.defineProperty(g, 'navigator', { configurable: true, value: {
    locks: {
      request: (_name: string, cb: () => Promise<unknown>) => {
        const run = chain.then(async () => { await new Promise((r) => setTimeout(r, 5)); return cb() })
        chain = run.catch(() => {})
        return run
      },
    },
  } })
  try {
    const mk = (id: string) => applyCollectionsCommit('k', 'user1', (list) => {
      const next = { id, name: id, events: [], updatedAt: Date.now() }
      return { next: [next, ...list], changed: [next], deletedIds: [] }
    })
    await Promise.all([mk('a'), mk('b'), mk('c')])
    const list = JSON.parse(store.get('k') ?? '[]') as Array<{ id: string }>
    assert.deepEqual(list.map((c) => c.id).sort(), ['a', 'b', 'c'], 'no concurrent create lost')
    const pending = JSON.parse(store.get('vibepeep-collections-pending-v1:user:user1') ?? '{}')
    assert.equal(pending.upserts.length, 3, 'queueOps inside the same lock kept every op')
  } finally {
    g.localStorage = priorStorage
    Object.defineProperty(g, 'navigator', { configurable: true, value: priorNavigator })
    g.window = priorWindow
  }
})

// ---- M6 ticket CTA + ports ----
test('M6 Get Tickets is seller-host only; port allowlist', () => {
  assert.equal(listingCta({ id: 'e1', title: 'Gig', ticketUrl: 'https://evil.example/events/x' })?.label, 'More Info')
  assert.equal(listingCta({ id: 'e1', title: 'Gig', ticketUrl: 'https://www.eventbrite.com.au/e/gig-1' })?.label, 'Get Tickets')
  assert.equal(safeHttpUrl('https://example.com:8443/x'), 'https://example.com:8443/x')
  assert.equal(safeHttpUrl('https://example.com:8081/x'), null)
  assert.equal(safeHttpUrl('https://example.com:9001/x'), null)
  assert.equal(safeHttpUrl('https://example.com/x'), 'https://example.com/x')
})

// ---- M7 description oracle alignment ----
test('M7 publicDescriptionMatch excludes the full content-school set', () => {
  const arm = JSON.stringify(publicDescriptionMatch('gig'))
  for (const term of ['organisername', 'venueaddress', 'p&c', 'oosh', 'basc',
    'before and after', 'st joseph', 'kindergarten', 'elc', 'our lady'])
    assert.ok(arm.toLowerCase().includes(term), term)
})

// ---- Lows ----
test('Low search words accent-fold, cap signalled; [QA] parity', () => {
  assert.deepEqual(publicSearchWords('café jazz'), ['cafe', 'jazz'])
  assert.equal(publicSearchWordsTruncated('a b c d e f g h i j k l m'), true)
  assert.equal(publicSearchWordsTruncated('jazz night'), false)
  assert.equal(titleHeldBack('[QA] Gig'), true)
  assert.equal(titleHeldBack('[QAGOMA] After Dark'), false)
})

test('Low Together fallback is checked; Retry-After wait capped incl jitter', async () => {
  assert.ok(!/riverside/i.test(cleanDisplayName('', 'Riverside Primary School')))
  assert.ok(!/riverside/i.test(cleanDisplayName(null as never, 'Riverside Primary School')))
  const waits: number[] = []
  const fetchImpl = async () => ({
    ok: false, status: 429,
    headers: { get: () => '65' },
    json: async () => ({}),
  })
  const out = await judgeGuestCollections(
    [{ id: 'a', name: 'A', events: [], updatedAt: 1 }] as never,
    fetchImpl as never, async (ms: number) => { waits.push(ms) }, () => 0.999)
  assert.equal(out, null)
  assert.ok(waits.length > 0 && waits.every((w) => w <= 65_000), `waits ${waits}`)
})
