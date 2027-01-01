import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  SCHOOL_BARE_INSTITUTIONS, SCHOOL_SAINT_NAMES,
  publicOrganiserName, redactSchoolNames, schoolContentTreatment,
} from './community-shared'
import {
  CANCELLED_SQL_LETTER_VARIANTS, CANCELLED_STEMS,
  NOT_CANCELLED_STATUS_WHERE_ARMS, isCancelledStatus,
} from './status-judgement'
import { canonicalJson } from './canonical-json'
import { handleCollectionsGet, handleCollectionsPost } from '../app/api/me/collections/route'
import { boardScanPlan, gatherBoardRows, type BoardArgs } from './board-feed'

/** Evaluate a Prisma status where-object (RED 799 P2:
 * case-explicit). Contains arms match EXACT case — the
 * variant lists carry both cases, so no ILIKE non-ASCII
 * folding is assumed. The IN arm folds ASCII only (Postgres
 * ILIKE folds ASCII in every locale; fullwidth negations
 * ride in both cases explicitly). The old evaluator's JS
 * toLowerCase masked exactly the locale question. */
function evalStatusWhere(where: unknown, status: string): boolean {
  if (!where || typeof where !== 'object') return true
  const w = where as Record<string, unknown>
  if (Array.isArray(w.OR)) return w.OR.some((arm) => evalStatusWhere(arm, status))
  if (Array.isArray(w.AND)) return w.AND.every((arm) => evalStatusWhere(arm, status))
  if (w.NOT) return !evalStatusWhere(w.NOT, status)
  if (w.status && typeof w.status === 'object') {
    const cond = w.status as Record<string, unknown>
    if (typeof cond.contains === 'string') return status.includes(cond.contains)
    if (Array.isArray(cond.in)) {
      const asciiFold = (v: string) => v.replace(/[A-Z]/g, (c) => c.toLowerCase())
      return cond.in.some((v) => asciiFold(String(v)) === asciiFold(status))
    }
  }
  return true
}
const sqlVisible = (status: string) => evalStatusWhere(NOT_CANCELLED_STATUS_WHERE_ARMS, status)

// ---- M1/L2 cancelled: multi-obfuscation corpus ----
test('M1 double/triple obfuscations never pass SQL', () => {
  const named = [
    'c\u200banc\u200belled', 'cáncélled', 'cａncｅｌled',
    'can\u200bcel\u200bled', 'C\u200bANC\u200bELLED',
  ]
  for (const status of named) {
    assert.equal(isCancelledStatus(status), true, `JS cancelled ${JSON.stringify(status)}`)
    assert.equal(sqlVisible(status), false, `SQL hides ${JSON.stringify(status)}`)
  }
  // Generated corpus: apply 1, 2 and 3 simultaneous
  // obfuscations (zero-width insert, accent, fullwidth) at
  // distinct positions of every stem, plus mixed compounds.
  const accent: Record<string, string> = { a: 'á', e: 'é', c: 'ç', n: 'ñ', l: 'ĺ' }
  const fullwidth = (ch: string) => String.fromCharCode(ch.charCodeAt(0) + 0xfee0)
  const obfuscate = (stem: string, positions: number[], kinds: string[]): string => {
    let out = ''
    for (let i = 0; i < stem.length; i++) {
      const at = positions.indexOf(i)
      if (at === -1) { out += stem[i]; continue }
      const kind = kinds[at % kinds.length]
      if (kind === 'zw') out += `${stem[i]}\u200b`
      else if (kind === 'accent') out += accent[stem[i]] ?? stem[i]
      else out += fullwidth(stem[i])
    }
    return out
  }
  let checked = 0
  for (const stem of CANCELLED_STEMS) {
    const combos: number[][] = []
    for (let i = 0; i < stem.length; i++) combos.push([i])
    for (let i = 0; i < stem.length; i++) for (let j = i + 1; j < stem.length; j++) combos.push([i, j])
    for (let i = 0; i < stem.length; i += 2) for (let j = i + 1; j < stem.length; j += 2) for (let k = j + 1; k < stem.length; k++) combos.push([i, j, k])
    for (const positions of combos) {
      for (const kinds of [['zw'], ['accent'], ['full'], ['zw', 'accent'], ['accent', 'full'], ['zw', 'full', 'accent']]) {
        const status = obfuscate(stem, positions, kinds)
        if (!isCancelledStatus(status)) continue
        checked++
        assert.equal(sqlVisible(status), false,
          `SQL must hide ${JSON.stringify(status)} (${stem} ${positions} ${kinds})`)
        assert.equal(sqlVisible(`EVENT_${status.toUpperCase()}`), false,
          `SQL must hide compound ${JSON.stringify(status)}`)
      }
    }
  }
  assert.ok(checked > 500, `corpus exercised ${checked} spellings`)
  // Every variant letter JS-folds back to its letter.
  for (const [letter, variants] of Object.entries(CANCELLED_SQL_LETTER_VARIANTS)) {
    for (const variant of variants) {
      const folded = variant.normalize('NFKC').normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '').toLowerCase()
      assert.equal(folded, letter, `variant ${variant} folds to ${letter}`)
    }
  }
  // Ordinary statuses stay visible; negations incl. padded.
  for (const status of ['SCHEDULED', 'POSTPONED', 'RESCHEDULED', 'SOLD_OUT', 'ON_SALE', 'LIVE', '']) {
    assert.equal(sqlVisible(status), true, `visible ${status}`)
    assert.equal(isCancelledStatus(status), false, `JS not cancelled ${status}`)
  }
  for (const status of ['NOT_CANCELLED', ' NOT_CANCELLED ', 'NOT_CANCELLED.', 'NOT CANCELLED!',
    'never-cancelled', ' uncancelled ', 'NOTCANCELLED']) {
    assert.equal(isCancelledStatus(status), false, `JS negation ${JSON.stringify(status)}`)
    assert.equal(sqlVisible(status), true, `SQL rescues ${JSON.stringify(status)}`)
  }
})

// ---- M2/L1 school parity across joined forms ----
test('M2 lower/upper/all-caps/apostrophe forms judge and redact for every institution', () => {
  const forms = (phrase: string): string[] => {
    const words = phrase.split(' ')
    const cap = words.map((w) => w[0].toUpperCase() + w.slice(1))
    return [
      cap.join(' '),
      cap.join(''),
      words[0] + cap.slice(1).join(''),
      words.join('').toUpperCase(),
    ]
  }
  for (const name of SCHOOL_SAINT_NAMES) {
    for (const form of forms(`st ${name}`)) {
      assert.equal(schoolContentTreatment({ title: `${form} Fete` }), true, `${form} judges`)
      assert.ok(!redactSchoolNames(`${form} Fete`).toLowerCase().includes(name),
        `${form} redacts: ${redactSchoolNames(`${form} Fete`)}`)
    }
  }
  for (const phrase of SCHOOL_BARE_INSTITUTIONS) {
    for (const form of forms(phrase)) {
      assert.equal(schoolContentTreatment({ title: `${form} Fete` }), true, `${form} judges`)
      const redacted = redactSchoolNames(`${form} Fete`)
      assert.ok(!redacted.toLowerCase().includes(phrase.split(' ')[0]),
        `${form} redacts: ${redacted}`)
    }
  }
  for (const form of ['ourLady', 'OurLady', 'OURLADY']) {
    assert.equal(schoolContentTreatment({ title: `${form} Fete` }), true, `${form} judges`)
    assert.ok(!/lady/i.test(redactSchoolNames(`${form} Fete`)), `${form} redacts`)
  }
  assert.equal(schoolContentTreatment({ title: "Monte Sant'Angelo Fete" }), true)
  assert.ok(!/angelo/i.test(redactSchoolNames("Monte Sant'Angelo Fete")), 'apostrophe redacts')
})

test('L1 hospital/bank/team/town false positives stay public', () => {
  for (const venueName of ["St Vincent's Hospital", 'St George Bank', 'St Marys']) {
    assert.equal(schoolContentTreatment({ title: 'Gig', venueName }), false, venueName)
    assert.equal(redactSchoolNames(venueName), venueName, `redaction leaves ${venueName}`)
  }
  const team = 'St George Illawarra Dragons'
  assert.equal(schoolContentTreatment({ title: 'Match', organiserName: team }), false, team)
  assert.equal(redactSchoolNames(team), team, 'team redaction leaves name')
  assert.equal(publicOrganiserName(team), team)
})

// ---- M3/M4/L3 collections ----
function deps(rows: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) {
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
const post = (body: unknown, d: unknown) => handleCollectionsPost(new Request('http://localhost/api/me/collections', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}), d as never)
const get = (qs: string, d: unknown) => handleCollectionsGet(
  new Request(`http://localhost/api/me/collections?owner=user1${qs}`), d as never)
const judgedEvent = {
  id: 'ev1', title: 'Listing no longer available', date: '2027-02-01', time: null,
  venueName: '', suburb: null, city: null, category: null,
  imageUrl: null, isFree: false, price: null, href: null,
}
/** Simulate Postgres jsonb key reordering on the stored copy. */
const jsonbReorder = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(jsonbReorder)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([k, v]) => [k, jsonbReorder(v)]))
  }
  return value
}

test('M3 identical retry and tie-break survive jsonb key reordering', async () => {
  assert.equal(canonicalJson([{ b: 1, a: 2 }]), canonicalJson([{ a: 2, b: 1 }]))
  const existing = {
    id: 'col1', name: 'Mine', events: jsonbReorder([judgedEvent]),
    createdAt: new Date(Date.now() - 86_400_000), updatedAt: new Date(Date.now() - 3_600_000),
  }
  assert.notEqual(JSON.stringify(existing.events), JSON.stringify([judgedEvent]),
    'fake really reorders keys')
  const cleanEvent = { ...judgedEvent, title: 'Secret Gig', venueName: 'St Joseph' }
  const retry = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'Mine', events: [cleanEvent] } },
    deps([existing]))
  assert.equal(retry.status, 200, 'unstamped identical retry passes under jsonb order')
  // Equal-stamp tie-break is order-independent: same content
  // in jsonb order is identical, not a spurious win/loss.
  const clientAt = Date.now() - 60_000
  const equal = { ...existing, updatedAt: new Date(clientAt) }
  let writes = 0
  const tie = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'Mine', events: [cleanEvent], updatedAt: clientAt } },
    deps([equal], { updateMany: async () => { writes++; return { count: 1 } } }))
  assert.equal(tie.status, 200)
  assert.equal(writes, 0, 'identical equal-stamp retry writes nothing, token does not advance')
})

test('M4 token cap, create floor, delete cap, first-page total fail-closed', async () => {
  const existing = {
    id: 'col1', name: 'Before', events: [],
    createdAt: new Date(Date.now() - 86_400_000), updatedAt: new Date(Date.now() - 3_600_000),
  }
  const writes: Array<{ data: { updatedAt: Date } }> = []
  const skewEdge = Date.now() + 5 * 60_000 - 1000
  const res = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'After', events: [], updatedAt: skewEdge } },
    deps([existing], { updateMany: async (args: { data: { updatedAt: Date } }) => { writes.push(args); return { count: 1 } } }))
  assert.equal(res.status, 200, 'skew-edge write accepted')
  assert.ok(writes[0].data.updatedAt.getTime() <= Date.now() + 1000,
    'stored token capped at server-now + epsilon, no five-minute lockout')
  // Create with arbitrarily past stamp floors to server-now.
  let created: { data: { updatedAt: Date } } | null = null
  const createRes = await post(
    { ownerId: 'user1', collection: { id: 'col2', name: 'New', events: [], updatedAt: 1000 } },
    deps([], {
      findUnique: async () => null,
      create: async (args: { data: { updatedAt: Date } }) => { created = args; return args },
    }))
  assert.equal(createRes.status, 200)
  assert.ok(created && (created as { data: { updatedAt: Date } }).data.updatedAt.getTime() > Date.now() - 60_000,
    'past create stamp floored to server-now (mid-sync creation detectable)')
  // Skew-edge delete caps its effective stamp.
  let deleteWhere: { where: { updatedAt: { lte: Date } } } | null = null
  await post(
    { ownerId: 'user1', deleteId: 'col1', deleteUpdatedAt: Date.now() + 5 * 60_000 - 1000 },
    deps([existing], {
      deleteMany: async (args: { where: { updatedAt: { lte: Date } } }) => { deleteWhere = args; return { count: 1 } },
    }))
  assert.ok(deleteWhere
    && (deleteWhere as { where: { updatedAt: { lte: Date } } }).where.updatedAt.lte.getTime() <= Date.now() + 1000,
    'delete stamp capped')
  // First-page total failure is incomplete, never clean.
  const row = { ...existing }
  const failed = await get('', deps([row], {
    count: async () => { throw new Error('db down') },
  }))
  assert.equal((await failed.json()).incomplete, true, 'first-page total failure fails closed')
})

test('L3 quarantined tail: un-signalled upsert refused, signalled merges, ack drops', async () => {
  const event = (i: number) => ({ ...judgedEvent, id: `ev${i}`, title: 'Gig', venueName: 'Hall' })
  const existing = {
    id: 'big', name: 'Big', events: Array.from({ length: 501 }, (_, i) => event(i)),
    createdAt: new Date(Date.now() - 86_400_000), updatedAt: new Date(Date.now() - 3_600_000),
  }
  const incoming = Array.from({ length: 500 }, (_, i) => event(i))
  const stamp = Date.now() - 60_000
  const refused = await post(
    { ownerId: 'user1', collection: { id: 'big', name: 'Big', events: incoming, updatedAt: stamp } },
    deps([existing]))
  assert.equal(refused.status, 409, 'un-signalled whole upsert refused')
  assert.equal((await refused.json()).code, 'quarantined_truncated')
  // RED 800 L-f supersedes the 501 merge: signalled merge
  // over cap refuses (no perpetuated quarantine); a trimmed
  // incoming copy merges under cap with the tail preserved.
  const overCap = await post(
    { ownerId: 'user1', quarantinedTruncated: true, collection: { id: 'big', name: 'Renamed', events: incoming, updatedAt: stamp } },
    deps([existing]))
  assert.equal(overCap.status, 409, 'signalled merge over cap refused')
  assert.equal((await overCap.json()).reason, 'merge_over_cap')
  let merged: { data: { events: unknown[] } } | null = null
  const signalled = await post(
    { ownerId: 'user1', quarantinedTruncated: true, collection: { id: 'big', name: 'Renamed', events: incoming.slice(0, 499), updatedAt: stamp } },
    deps([existing], { updateMany: async (args: { data: { events: unknown[] } }) => { merged = args; return { count: 1 } } }))
  assert.equal(signalled.status, 200, 'signalled upsert merges under cap')
  assert.equal((merged as unknown as { data: { events: unknown[] } }).data.events.length, 500,
    'tail preserved behind incoming events, at cap')
  let acked: { data: { events: unknown[] } } | null = null
  const ack = await post(
    { ownerId: 'user1', acknowledgeQuarantinedTruncation: true, collection: { id: 'big', name: 'Big', events: incoming, updatedAt: stamp } },
    deps([existing], { updateMany: async (args: { data: { events: unknown[] } }) => { acked = args; return { count: 1 } } }))
  assert.equal(ack.status, 200)
  assert.equal((acked as unknown as { data: { events: unknown[] } }).data.events.length, 500,
    'explicit acknowledgement drops the tail')
  // GET carries the stored count with the quarantine flag.
  const listed = await get('', deps([existing], { count: async () => 1 }))
  const body = await listed.json()
  assert.equal(body.collections[0].quarantined, true)
  assert.equal(body.collections[0].storedEventCount, 501)
})

// ---- M5 board honesty + shaping slice; L4 organiser; Ask wiring ----
test('M5 page-mode gather shapes in slices, total stays flagged lower bound', async () => {
  const args: BoardArgs = {
    page: 1, limit: 20, search: 'comedy', categories: [], subTags: [], suburb: '',
    isFree: false, isLGBTI: false, dateFrom: '', dateTo: '', sortBy: 'date',
    city: 'Sydney', promoterId: '',
  }
  const plan = boardScanPlan(args, null)
  assert.equal(plan.mode, 'page')
  let shaped = 0
  const raw = Array.from({ length: 300 }, (_, i) => ({
    id: `ev${i}`, title: `Gig ${i}`, date: new Date('2027-02-01T00:00:00Z'),
    time: `${String(i % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`, venueName: `Hall ${i}`, suburb: 'Newtown',
  }))
  const outcome = await gatherBoardRows(
    async () => raw,
    (rows: never[]) => { shaped += rows.length; return rows as never[] },
    plan,
  )
  assert.ok(shaped <= 50, `shaped ${shaped} of 300 fetched rows for a 20-row page`)
  assert.equal(outcome.totalExact, false, 'chunk-shaped total flagged inexact')
  assert.equal(outcome.hasMore, true)
  // RED 799 L5 supersedes the slice-stop exactness forfeit:
  // a short chunk whose unshaped remainder is cheap shapes
  // the remainder and keeps the total exact (raw 80, limit
  // 20 here; the red799 test pins raw 80 / limit 48). A
  // remainder past the cheap threshold still forfeits.
  const short = await gatherBoardRows(
    async () => raw.slice(0, 80),
    (rows: never[]) => rows as never[],
    plan,
  )
  assert.equal(short.exhausted, true, 'cheap remainder shaped, set exhausted')
  assert.equal(short.totalExact, true)
  assert.ok(short.rows.length <= 80, 'all 80 raw rows shaped (collapse may join copies)')
  const src = readFileSync(new URL('./board-feed.ts', import.meta.url), 'utf8')
  assert.ok(src.includes('endedTotalExact: outcome.totalExact'), 'endedTotal honesty flag wired')
  const route = readFileSync(new URL('../app/api/events/route.ts', import.meta.url), 'utf8')
  assert.ok(route.includes('endedTotalExact: board.endedTotalExact'), 'API field served')
})

test('L4 organiser PO-box/corner-plural tails strip, ensembles keep', () => {
  assert.equal(publicOrganiserName('Foo, PO Box'), 'Foo')
  assert.equal(publicOrganiserName('Foo, P.O. Box'), 'Foo')
  assert.equal(publicOrganiserName('Foo, Corner Smith and Jones Streets'), 'Foo')
  assert.equal(publicOrganiserName('Foo, corner of Smith Street and Jones Road'), 'Foo')
  assert.equal(publicOrganiserName('Smith Street Band'), 'Smith Street Band')
})

test('Ask early returns carry searchWordsTruncated (behavioural, RED 799 P2)', async () => {
  // Behavioural where feasible: the needs-location early
  // return answers without touching the database. The main
  // payload path needs a live DB and is NOT TESTED here; the
  // flag computation itself is pinned directly.
  const { POST } = await import('../app/api/ai-search/route')
  const { publicSearchWordsTruncated } = await import('./community-shared')
  assert.equal(publicSearchWordsTruncated('one two three four five six seven eight nine ten eleven twelve thirteen'), true)
  assert.equal(publicSearchWordsTruncated('comedy tonight'), false)
  const res = await POST(new Request('http://localhost/api/ai-search', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'near me' }),
  }) as never)
  const body = await res.json()
  assert.equal(body.needsLocation, true, 'needs-location early return reached')
  assert.equal(typeof body.searchWordsTruncated, 'boolean', 'early return carries the flag')
  assert.equal(body.searchWordsTruncated, false)
})
