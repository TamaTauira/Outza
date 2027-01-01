import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  SCHOOL_BARE_INSTITUTIONS, SCHOOL_EVENT_SHAPES, SCHOOL_SAINT_NAMES,
  SCHOOL_SQL_TERMS, SCHOOL_SUFFIX_TERMS, isCancelledStatus,
  publicDescriptionMatch, publicOrganiserName, publicSearchWords,
  publicSearchWordsMatch, publicSearchWordsTruncated,
  redactCommunityPublic, redactSchoolNames, schoolContentTreatment,
} from './community-shared'
import {
  CANCELLED_NEGATORS, CANCELLED_SEPARATORS, CANCELLED_STEMS,
  NEGATED_CANCELLED_SPELLINGS, NOT_CANCELLED_STATUS_WHERE_ARMS, isStatusSqlHidden,
} from './status-judgement'
import { sourceLabel, statusInfo } from './quality'
import { publicListingWhere, statusWhere } from './partner-scope'
import { handleCollectionsGet, handleCollectionsPost } from '../app/api/me/collections/route'
import { mismatchedBindingQuery, mismatchScanStart, scanMismatchedBindingIds } from './images/display-backfill-run'
import { discoverFirstPartyJs } from '../scripts/typecheck-ratchet'
import { boardWhere, type BoardArgs } from './board-feed'

/** Evaluate a Prisma status where-object the way Postgres
 * would for contains/equals insensitive + OR/NOT/AND. */
function evalStatusWhere(where: unknown, status: string): boolean {
  if (!where || typeof where !== 'object') return true
  const w = where as Record<string, unknown>
  if (Array.isArray(w.OR)) return w.OR.some((arm) => evalStatusWhere(arm, status))
  if (Array.isArray(w.AND)) return w.AND.every((arm) => evalStatusWhere(arm, status))
  if (w.NOT) return !evalStatusWhere(w.NOT, status)
  if ('statusSqlHidden' in w) return isStatusSqlHidden(status) === w.statusSqlHidden
  if (w.status && typeof w.status === 'object') {
    const cond = w.status as Record<string, unknown>
    if (typeof cond.contains === 'string') return status.toLowerCase().includes(cond.contains.toLowerCase())
    if (typeof cond.equals === 'string') return status.toLowerCase() === cond.equals.toLowerCase()
    if (typeof cond.not === 'string') return status !== cond.not
    if (Array.isArray(cond.notIn)) return !cond.notIn.includes(status)
    if (Array.isArray(cond.in)) return cond.in.some((v) => String(v).toLowerCase() === status.toLowerCase())
  }
  return true
}
const sqlVisible = (status: string) => evalStatusWhere(NOT_CANCELLED_STATUS_WHERE_ARMS, status)

// ---- M-a cancelled: one judgement, SQL derived, corpus parity ----
test('M-a cancelled corpus: JS judgement and SQL arm agree', () => {
  const corpus: string[] = []
  for (const stem of CANCELLED_STEMS) {
    corpus.push(stem, stem.toUpperCase(), `EVENT_${stem.toUpperCase()}`,
      `${stem}-weather`, `${stem}_by_organiser`)
    for (const negator of CANCELLED_NEGATORS) {
      for (const sep of CANCELLED_SEPARATORS) corpus.push(`${negator}${sep}${stem}`)
    }
  }
  corpus.push(
    'CANNOT_CANCELLED', 'CANCELLED_NOT_CANCELLED',
    'WAS_NOT_CANCELLED_NOW_CANCELLED', 'ＣＡＮＣＥＬＬＥＤ',
    'NOT  CANCELLED', 'NOT\tCANCELLED', 'NOT.CANCELLED',
    'NEVER_CANCELLED', 'NOT CANCELED', 'NOTCANCELLED',
    'CAN\u200bCELLED', 'CANCÉLLED', 'uncancelled', 'UN-CANCELED',
    'SCHEDULED', 'POSTPONED', 'SOLD_OUT', '',
    ...NEGATED_CANCELLED_SPELLINGS,
  )
  for (const status of corpus) {
    assert.equal(sqlVisible(status), !isCancelledStatus(status),
      `SQL/JS diverge on ${JSON.stringify(status)}`)
  }
  // Declared fail-closed residuals: SQL hides, JS does not label.
  // (RED 798 M1: CANCER_AWARENESS left this class — the letter
  // conjunction needs an l it does not carry.)
  assert.equal(sqlVisible('CANCER_AWARENESS'), true, 'cancer awareness visible under letter arm')
  for (const status of ['NOT   CANCELLED', 'NOT CAN\u200bCELLED']) {
    assert.equal(sqlVisible(status), false, `residual ${status} fail-closed in SQL`)
  }
})

test('M-a exact consumers use shared judgement behaviourally', () => {
  // partner-scope: promoter compound-cancelled is not public;
  // cancelled filter selects compound spellings.
  const pub = publicListingWhere()
  assert.equal(evalStatusWhere((pub as { NOT: unknown }).NOT, 'CANCELLED_BY_ORGANISER'), true,
    'publicListingWhere NOT arm matches compound-cancelled (with promoter source)')
  const cancelledWhere = statusWhere('cancelled')
  assert.equal(evalStatusWhere(cancelledWhere, 'EVENT_CANCELLED'), true)
  assert.equal(evalStatusWhere(cancelledWhere, 'NOT_CANCELLED'), false)
  assert.equal(evalStatusWhere(cancelledWhere, 'SCHEDULED'), false)
  assert.equal(statusInfo('CAN\u200bCELLED')?.label, 'Cancelled')
  assert.equal(statusInfo('NOT\tCANCELLED'), null)
  const args: BoardArgs = {
    page: 1, limit: 20, search: '', categories: [], subTags: [], suburb: '',
    isFree: false, maxPrice: null, isLGBTI: false, dateFrom: '', dateTo: '',
    sortBy: 'date', city: 'Sydney', promoterId: '',
  }
  const boardAnd = (boardWhere(args) as { AND?: unknown[] }).AND ?? []
  assert.ok(boardAnd.some((arm) => !evalStatusWhere(arm, 'CANNOT_CANCELLED')),
    'board SQL excludes CANNOT_CANCELLED')
})

// ---- H2/M-f school judgement + redaction from shared lists ----
test('H2 every saint judges and redacts (parity by construction)', () => {
  for (const name of SCHOOL_SAINT_NAMES) {
    const proper = name[0].toUpperCase() + name.slice(1)
    assert.equal(schoolContentTreatment({ venueName: `St ${proper}` }), true, `St ${proper} judges`)
    assert.equal(schoolContentTreatment({ title: `St ${proper} Fete` }), true, `St ${proper} Fete judges`)
    const redacted = redactSchoolNames(`St ${proper} Fete`)
    assert.ok(!redacted.toLowerCase().includes(name), `St ${proper} redacts: ${redacted}`)
    assert.ok(SCHOOL_SQL_TERMS.includes(`st ${name}`), `oracle term st ${name}`)
    assert.ok(SCHOOL_SQL_TERMS.includes(`st${name}`), `oracle term st${name}`)
  }
  for (const phrase of SCHOOL_BARE_INSTITUTIONS) {
    const proper = phrase.replace(/\b\w/g, (c) => c.toUpperCase())
    assert.equal(schoolContentTreatment({ venueName: proper }), true, `${proper} judges`)
    assert.equal(schoolContentTreatment({ title: `${proper} Fete` }), true, `${proper} Fete judges`)
    const redacted = redactSchoolNames(`${proper} Fete`)
    assert.ok(!redacted.toLowerCase().includes(phrase.split(' ')[0]), `${proper} redacts: ${redacted}`)
    assert.ok(SCHOOL_SQL_TERMS.includes(phrase), `oracle term ${phrase}`)
  }
  for (const term of SCHOOL_SUFFIX_TERMS) {
    assert.ok(SCHOOL_SQL_TERMS.includes(term), `oracle suffix term ${term}`)
  }
})

test('H2 named cases: camel, campus tails, zero-width, title shapes', () => {
  assert.equal(schoolContentTreatment({ venueName: 'StJoseph' }), true)
  assert.equal(redactSchoolNames('StJoseph Fete'), 'the school Fete')
  assert.equal(redactSchoolNames('St Joseph Riverside Campus Fete'), 'the school Fete')
  assert.equal(redactSchoolNames('Riverside St Joseph Fete'), 'the school Fete')
  assert.equal(schoolContentTreatment({ venueName: 'St Jo\u200bseph' }), true)
  assert.ok(!/joseph/i.test(redactSchoolNames('St Jo\u200bseph Fete')))
  for (const venueName of ['St Bede', 'St Columba', 'St Kevin', "St Kevin's",
    'St MacKillop', 'Holy Cross', 'Holy Family', 'Sacred Heart',
    'Good Shepherd', 'Trinity', 'Loreto', 'Stella Maris', 'Corpus Christi',
    'Monte Sant Angelo', 'Riverside Steiner', 'Riverside Waldorf',
    'Riverside K-12', 'Riverside P-12', 'riversideps'])
    assert.equal(schoolContentTreatment({ venueName }), true, venueName)
  for (const shape of SCHOOL_EVENT_SHAPES) {
    const title = `St Joseph ${shape.replace(/\b\w/g, (c) => c.toUpperCase())}`
    assert.equal(schoolContentTreatment({ title }), true, title)
  }
  for (const title of ['Holy Cross Fete', 'Sacred Heart Fete', 'Loreto Fete',
    'St Joseph Gala', 'St Joseph Morning Tea', 'St Joseph Christmas Party'])
    assert.equal(schoolContentTreatment({ title }), true, title)
})

test('M-f false positives stay public in judgement AND redaction', () => {
  const places = [
    'St Patricks Tavern', 'St Francis Tavern', 'St Anthonys Tavern',
    'St Clares Tavern', 'St Brigids Tavern', 'Saint Joseph Tavern',
    'St Joseph Hotel', 'St Joseph Parade', 'St Joseph Lane',
    'St Joseph Drive', 'St Joseph Crescent', 'St Joseph Close',
    'St Joseph Terrace', 'St Joseph Square', 'St Joseph Walk',
    'St Joseph Row', 'St Joseph Esplanade', 'St Joseph Boulevard',
    'St Joseph Circuit', 'St Joseph Highway', 'St Joseph Way',
    'St Joseph Football Club', 'St Joseph Soccer Club',
    'St Joseph Netball Club', 'St Joseph Cricket Club',
    'St Joseph Tennis Club', 'St Joseph Athletics', 'St Joseph Union',
    'St Joseph Hall', 'St Joseph Community Hall', 'All Saints Church',
    'OOSH Records', 'St Peters Town Hall', "St Patrick's Cathedral",
    "St Joseph's Church", "St Joseph's Winery", "St Francis' Winery",
  ]
  for (const venueName of places) {
    assert.equal(schoolContentTreatment({ title: 'Gig', venueName }), false, venueName)
    assert.equal(redactSchoolNames(`${venueName} Gig`), `${venueName} Gig`, `redaction leaves ${venueName}`)
  }
  assert.equal(schoolContentTreatment({ title: 'St Patricks Day Festival' }), false)
  assert.equal(redactSchoolNames('St Patricks Tavern Gig'), 'St Patricks Tavern Gig')
})

// ---- M-b description oracle: pre-filter + JS hold parity ----
test('M-b description oracle corpus: held rows never return on raw words', () => {
  const arm = JSON.stringify(publicDescriptionMatch('joseph'))
  assert.ok(!arm.includes('venueName'), 'no ILIKE forest in description arm')
  const rows = [
    { venueName: 'St Joseph', title: 'Fete', description: 'Sausages at St Joseph hall' },
    { venueName: 'Holy Cross', title: 'Fete', description: 'Holy Cross fundraiser' },
    { venueName: 'Riverside Primary School', title: 'Fete', description: 'Riverside cakes' },
    { venueName: 'The Enmore Theatre', title: 'Gig', description: 'Live music tonight' },
    { venueName: 'St Aloysius', title: 'Gala', description: 'Aloysius gala dinner' },
  ]
  for (const row of rows) {
    const presented = redactCommunityPublic({ ...row, suburb: 'Riverside', communityKey: null, locationVisibility: null, childrenInImage: false, imageKidSafe: null, communityFlags: [] })
    for (const word of ['joseph', 'holy', 'cross', 'riverside', 'aloysius', 'gig', 'music']) {
      const words = publicSearchWords(word)
      const included = publicSearchWordsMatch(presented, words)
      const presentedText = [presented.title, presented.venueName, presented.description, presented.suburb]
        .filter(Boolean).join(' ').toLowerCase()
      if (included) {
        assert.ok(presentedText.includes(word),
          `word ${word} returns ${row.venueName} only via presented copy`)
      }
    }
  }
  assert.equal(publicSearchWordsTruncated('a b c d e f g h i j k l m'), true)
})

// ---- H1/M-c collections ----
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

test('H1 CAS sets updatedAt explicitly and advances; stamps bounded', async () => {
  const existing = {
    id: 'col1', name: 'Before', events: [], createdAt: new Date(Date.now() - 86_400_000),
    updatedAt: new Date(Date.now() - 3_600_000),
  }
  const writes: Array<{ data: { updatedAt: Date } }> = []
  const d = deps([existing], {
    updateMany: async (args: { data: { updatedAt: Date } }) => { writes.push(args); return { count: 1 } },
  })
  const clientAt = Date.now() - 60_000
  const res = await post({ ownerId: 'user1', collection: { id: 'col1', name: 'After', events: [], updatedAt: clientAt } }, d)
  assert.equal(res.status, 200)
  assert.equal(writes.length, 1, 'CAS write happened')
  assert.ok(writes[0].data.updatedAt instanceof Date, 'data.updatedAt explicitly set')
  assert.ok(writes[0].data.updatedAt.getTime() > existing.updatedAt.getTime(), 'token advances')
  assert.equal(writes[0].data.updatedAt.getTime(), clientAt, 'token is the bounded client stamp')

  // Future-dated stamp cannot overwrite a newer row.
  const future = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'Future', events: [], updatedAt: Date.now() + 86_400_000 } },
    deps([existing]))
  assert.equal(future.status, 409, 'future stamp refused')

  // Equal-stamp different content: deterministic tie-break, no silent win for the lesser form.
  const equal = { ...existing, name: 'Zebra', updatedAt: new Date(clientAt) }
  const lesser = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'Apple', events: [], updatedAt: clientAt } },
    deps([equal]))
  assert.equal(lesser.status, 409, 'equal-stamp lesser form refused')

  // Future delete stamp does not delete.
  let deleteCalled = false
  const del = await post(
    { ownerId: 'user1', deleteId: 'col1', deleteUpdatedAt: Date.now() + 86_400_000 },
    deps([existing], { deleteMany: async () => { deleteCalled = true; return { count: 1 } } }))
  assert.equal(deleteCalled, false, 'future delete stamp never reaches deleteMany')
  assert.equal((await del.json()).stale, true)
})

test('M-c oversized stored collection quarantines, sync not wedged', async () => {
  const event = (i: number) => ({
    id: `ev${i}`, title: 'Gig', date: '2027-02-01', time: null,
    venueName: 'Hall', suburb: null, city: null, category: null,
    imageUrl: null, isFree: false, price: null, href: null,
  })
  const rows = [{
    id: 'big', name: 'Big', events: Array.from({ length: 501 }, (_, i) => event(i)),
    createdAt: new Date(Date.now() - 86_400_000), updatedAt: new Date(Date.now() - 3_600_000),
  }]
  const res = await get('', deps(rows))
  const body = await res.json()
  assert.equal(body.incomplete, false, 'oversized is quarantine, not permanent incomplete')
  assert.deepEqual(body.quarantined, ['big'])
  assert.equal(body.collections[0].events.length, 500, 'first 500 ride with the signal')
})

test('M-c mid-sync deletion + shift-count error fail closed; future cursor refused', async () => {
  const row = {
    id: 'col1', name: 'A', events: [],
    createdAt: new Date(Date.now() - 86_400_000), updatedAt: new Date(Date.now() - 3_600_000),
  }
  const bound = Date.now() - 1000
  const cursor = Buffer.from(JSON.stringify({
    u: row.updatedAt.getTime(), c: row.createdAt.getTime(), i: 'col0', b: bound, t: 2,
  })).toString('base64url')
  // Total at bound dropped 2 -> 1: a deletion mid-sync.
  const deleted = await get(`&cursor=${cursor}`, deps([row], {
    count: async (args: { where: { updatedAt: { gt?: Date; lte?: Date } } }) =>
      args.where.updatedAt.gt ? 0 : 1,
  }))
  assert.equal((await deleted.json()).incomplete, true, 'deletion signals incomplete')
  const errored = await get(`&cursor=${cursor}`, deps([row], {
    count: async () => { throw new Error('db down') },
  }))
  assert.equal((await errored.json()).incomplete, true, 'shift-count error fails closed')
  const futureCursor = Buffer.from(JSON.stringify({
    u: Date.now() + 86_400_000, c: row.createdAt.getTime(), i: 'col0', b: Date.now() + 86_400_000,
  })).toString('base64url')
  const refused = await get(`&cursor=${futureCursor}`, deps([row]))
  assert.equal(refused.status, 400, 'crafted future cursor refused')
})

test('M-c unstamped identical retry compares judged form, non-empty events', async () => {
  const judgedEvent = {
    id: 'ev1', title: 'Listing no longer available', date: '2027-02-01', time: null,
    venueName: '', suburb: null, city: null, category: null,
    imageUrl: null, isFree: false, price: null, href: null,
  }
  const existing = {
    id: 'col1', name: 'Mine', events: [judgedEvent],
    createdAt: new Date(Date.now() - 86_400_000), updatedAt: new Date(Date.now() - 3_600_000),
  }
  // Client retries with its clean (pre-judge) copy, unstamped.
  // The judge tombstones the unknown id to the stored form.
  const cleanEvent = { ...judgedEvent, title: 'Secret Gig', venueName: 'St Joseph' }
  const res = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'Mine', events: [cleanEvent] } },
    deps([existing]))
  assert.equal(res.status, 200, 'identical judged retry passes unstamped')
})

// ---- M-d backfill ----
test('M-d composed query shape + deterministic rotation + wrap dedupe', async (t) => {
  const today = new Date('2027-01-01T00:00:00Z')
  let noCursor: ReturnType<typeof mismatchedBindingQuery>
  try {
    noCursor = mismatchedBindingQuery(today, 50, null)
  } catch (err) {
    // Environment-honest (RED 798 Process): Prisma.sql needs a
    // generated client; local checkouts without one skip with
    // the reason stated, CI (generated) still runs it.
    if (err instanceof TypeError && /Prisma\.sql is not a function/.test(err.message)) {
      t.skip('Prisma client ungenerated in this environment; runs in CI')
      return
    }
    throw err
  }
  assert.ok(!noCursor.text.includes('(date, id) >'), 'no cursor clause without cursor')
  assert.ok(noCursor.text.includes('ORDER BY date ASC, id ASC'))
  const withCursor = mismatchedBindingQuery(today, 50, { date: today, id: 'ev1' })
  assert.ok(withCursor.text.includes('(date, id) >'), 'cursor clause composed')
  assert.ok(withCursor.values.includes('ev1'), 'cursor id is a bound value')
  const a = mismatchScanStart(new Date('2027-01-01T10:15:00Z'))
  const b = mismatchScanStart(new Date('2027-01-01T10:45:00Z'))
  assert.equal(a.date.getTime(), b.date.getTime(), 'same window, same start (cold-start proof)')
  const c = mismatchScanStart(new Date('2027-01-01T11:15:00Z'))
  assert.notEqual(a.date.getTime(), c.date.getTime(), 'later window rotates')

  const row = (id: string, day: number) => ({
    id, imageUrl: `https://img.example/${id}.jpg`,
    sourceUrl: `https://other.example/${id}.jpg`,
    date: new Date(Date.UTC(2027, 0, day)),
  })
  const all = [row('a', 1), row('b', 2), row('c', 3), row('d', 4)]
  const fetchPage = async (cursor: { date: Date | string; id: string } | null, pageSize: number) =>
    all.filter((r) => !cursor
      || r.date.getTime() > new Date(cursor.date).getTime()
      || (r.date.getTime() === new Date(cursor.date).getTime() && r.id > cursor.id))
      .slice(0, pageSize)
  const out = await scanMismatchedBindingIds(10, fetchPage as never, {
    startCursor: { date: new Date(Date.UTC(2027, 0, 3)), id: 'c' },
  })
  assert.deepEqual([...out.ids].sort(), ['a', 'b', 'c', 'd'], 'wrap covers whole queue once')
  assert.equal(new Set(out.ids).size, out.ids.length, 'no wrap duplicates')
})

// ---- M-e organiser street tails ----
test('M-e organiser tails strip, ensemble names keep', () => {
  const cases: Array<[string, string | null]> = [
    ['Riverside Collective PO Box 123', 'Riverside Collective'],
    ['Riverside Collective P.O. Box 123', 'Riverside Collective'],
    ['Riverside Collective corner of Smith Street and Jones Road', 'Riverside Collective'],
    ['Riverside Collective, Unit 3, 12 Smith Street', 'Riverside Collective'],
    ['Riverside Collective 12-14 Smith Street', 'Riverside Collective'],
    ['Riverside Collective: 12 Smith Street', 'Riverside Collective'],
    ['Riverside Collective / 12 Smith Street', 'Riverside Collective'],
    ['Riverside Collective @ 12 Smith Street', 'Riverside Collective'],
    ['Riverside Collective, Smith Street', 'Riverside Collective'],
    ['Riverside Collective Smith Street', 'Riverside Collective'],
    ['Riverside Collective, Sydney NSW 2000', 'Riverside Collective'],
    ['Riverside Collective Sydney NSW 2000', 'Riverside Collective'],
    ['Smith Street Band', 'Smith Street Band'],
    ['12 Smith Street Theatre Company', '12 Smith Street Theatre Company'],
    ['AC/DC Tribute', 'AC/DC Tribute'],
  ]
  for (const [name, expected] of cases) assert.equal(publicOrganiserName(name), expected, name)
})

// ---- Lows ----
test('Low source label case-insensitive + known sellers', () => {
  assert.equal(sourceLabel('Humanitix'), 'Humanitix')
  assert.equal(sourceLabel('HUMANITIX'), 'Humanitix')
  assert.equal(sourceLabel('trybooking'), 'TryBooking')
  assert.equal(sourceLabel('TryBooking'), 'TryBooking')
  assert.equal(sourceLabel('stickytickets'), 'Sticky Tickets')
  assert.equal(sourceLabel('universe'), 'Universe')
  assert.equal(sourceLabel('dice'), 'Dice')
  assert.equal(sourceLabel('facebook'), 'Facebook')
  assert.equal(sourceLabel('Riverside Primary School'), 'a listing site')
})

test('Low ratchet discovery: min.js, symlinks, e2e/types/prisma', () => {
  const root = mkdtempSync(join(tmpdir(), 'ratchet-'))
  for (const dir of ['lib', 'e2e', 'types', 'prisma', 'public/abacus-viz']) {
    mkdirSync(join(root, dir), { recursive: true })
  }
  writeFileSync(join(root, 'lib/first-party.min.js'), 'export const x = 1')
  writeFileSync(join(root, 'e2e/spec.js'), 'export const x = 1')
  writeFileSync(join(root, 'types/defs.mjs'), 'export const x = 1')
  writeFileSync(join(root, 'prisma/seed.cjs'), 'module.exports = {}')
  writeFileSync(join(root, 'public/abacus-viz/echarts.min.js'), 'vendored')
  writeFileSync(join(root, 'public/maplibre-gl-worker.mjs'), 'vendored')
  writeFileSync(join(root, 'public/sw.js'), 'self.addEventListener("fetch", () => {})')
  writeFileSync(join(root, 'lib/real.js'), 'export const y = 2')
  symlinkSync(join(root, 'lib/real.js'), join(root, 'lib/linked.js'))
  const found = discoverFirstPartyJs(root)
  for (const expected of ['lib/first-party.min.js', 'e2e/spec.js', 'types/defs.mjs',
    'prisma/seed.cjs', 'public/sw.js', 'lib/linked.js'])
    assert.ok(found.includes(expected), `${expected} discovered in ${found}`)
  assert.ok(!found.includes('public/abacus-viz/echarts.min.js'), 'named vendored dir excluded')
  assert.ok(!found.includes('public/maplibre-gl-worker.mjs'), 'named vendored file excluded')
})
