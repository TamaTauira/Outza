import assert from 'node:assert/strict'
import test from 'node:test'
import {
  publicOrganiserName, redactSchoolNames, schoolContentTreatment,
} from './community-shared'
import {
  CANCELLED_SQL_LETTER_VARIANTS, NON_CANCELLED_STATUS_ALLOWLIST,
  NOT_CANCELLED_STATUS_WHERE_ARMS, isCancelledStatus,
} from './status-judgement'
import { handleCollectionsGet, handleCollectionsPost } from '../app/api/me/collections/route'
import {
  boardScanPlan, filterCollapsedBoardRows, gatherBoardRows,
  shapeBoard, shapeBoardRows, type BoardArgs,
} from './board-feed'

/** Case-explicit SQL evaluator (RED 799 P2): contains arms
 * match exact case (both cases ride in the variant lists);
 * the IN arm folds ASCII only. */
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

// ---- M-B cancelled variants: generated, both cases ----
test('M-B variant lists equal the independently scanned Latin fold set', () => {
  const fold = (ch: string) => ch.normalize('NFKC').normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '').toLowerCase()
  const ranges: Array<[number, number]> = [
    [0x00aa, 0x00aa], [0x00c0, 0x024f], [0x1e00, 0x1eff],
    [0x2090, 0x209c], [0x2113, 0x2113], [0x24b6, 0x24e9], [0xff21, 0xff5a],
  ]
  for (const letter of ['c', 'a', 'n', 'l']) {
    const expected = new Set<string>([letter, letter.toUpperCase()])
    for (const [lo, hi] of ranges) {
      for (let cp = lo; cp <= hi; cp++) {
        const ch = String.fromCodePoint(cp)
        if (fold(ch) === letter) expected.add(ch)
      }
    }
    assert.deepEqual(new Set(CANCELLED_SQL_LETTER_VARIANTS[letter]), expected,
      `${letter} variants generated complete`)
    // Both cases explicitly: every variant's case pair rides.
    for (const variant of CANCELLED_SQL_LETTER_VARIANTS[letter]) {
      for (const pair of [variant.toUpperCase(), variant.toLowerCase()]) {
        if (pair.length === 1 && fold(pair) === letter) {
          assert.ok(CANCELLED_SQL_LETTER_VARIANTS[letter].includes(pair),
            `${letter} carries case pair ${pair} of ${variant}`)
        }
      }
    }
  }
  // The named RED 799 spellings: JS-cancelled, SQL-hidden.
  for (const status of [
    'cạncelled', 'cảncelled', 'cȁncelled', 'cấncelled', 'caǹcelled',
    'caṇcelled', 'canceḷḷed', 'ḉancelled', 'cªncelled',
    'CẠNCELLED', 'CẤNCELLED', 'CAǸCELLED', 'ḈANCELLED',
  ]) {
    assert.equal(isCancelledStatus(status), true, `JS cancelled ${status}`)
    assert.equal(sqlVisible(status), false, `SQL hides ${status}`)
  }
  // Every single-variant substitution of a required letter,
  // in every stem position carrying it, hides in SQL.
  let checked = 0
  for (const [letter, variants] of Object.entries(CANCELLED_SQL_LETTER_VARIANTS)) {
    for (const variant of variants) {
      const status = 'cancelled'.replace(letter, variant)
      if (!isCancelledStatus(status)) continue
      checked++
      assert.equal(sqlVisible(status), false, `SQL hides ${JSON.stringify(status)}`)
    }
  }
  assert.ok(checked > 100, `variant corpus exercised ${checked}`)
})

test('M-B plausible live c+a+n+l statuses rescue; unlisted compounds declared', () => {
  for (const status of NON_CANCELLED_STATUS_ALLOWLIST) {
    assert.equal(isCancelledStatus(status), false, `JS not cancelled ${status}`)
    assert.equal(sqlVisible(status), true, `SQL rescues ${status}`)
    assert.equal(sqlVisible(status.toLowerCase()), true, `SQL rescues lowercase ${status}`)
  }
  // Declared fail-closed residual, pinned so it cannot widen
  // silently: an unlisted c+a+n+l compound hides in SQL only.
  assert.equal(isCancelledStatus('CLINICAL_TRIAL'), false)
  assert.equal(sqlVisible('CLINICAL_TRIAL'), false, 'declared SQL-only hide')
})

test('L6 fullwidth-uppercase and tab/newline negations rescue', () => {
  for (const status of [
    'ＮＯＴ_ＣＡＮＣＥＬＬＥＤ', 'ＮＯＴ ＣＡＮＣＥＬＬＥＤ', 'ＮＥＶＥＲＣＡＮＣＥＬＥＤ',
    'ＵＮＣＡＮＣＥＬＬＥＤ', '\tNOT_CANCELLED', 'NOT_CANCELLED\n',
    '\tNOT_CANCELLED\n', '\nnever cancelled\t', '\tuncancelled\n',
  ]) {
    assert.equal(isCancelledStatus(status), false, `JS negation ${JSON.stringify(status)}`)
    assert.equal(sqlVisible(status), true, `SQL rescues ${JSON.stringify(status)}`)
  }
})

// ---- M-A cross-slice collapse with real shaping ----
const boardRow = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: 'Gig Night', date: new Date('2027-02-01T00:00:00Z'), endDate: null,
  time: '19:00', endTime: '21:00', allDay: false, startsAt: null, endsAt: null,
  venueName: 'Enmore Theatre', venueAddress: '118 Enmore Road, Newtown NSW 2042',
  suburb: 'Newtown', city: 'Sydney', isOnline: false,
  description: 'A great night of live music and comedy in Newtown.',
  organiserName: 'Promoter', category: 'Music', subTags: [], isLGBTI: false,
  isFree: true, price: 'Free', priceMin: 0, priceMax: 0, ticketUrl: null,
  sourceUrl: null, organiserUrl: null, imageUrl: null, latitude: -33.9,
  longitude: 151.18, status: 'SCHEDULED', statusSource: null, source: 'venue',
  lastVerifiedAt: null, updatedAt: new Date(), duplicateOfId: null,
  seriesKey: null, communityKey: null, locationVisibility: null,
  childrenInImage: false, imageKidSafe: true, communityFlags: [], imageAsset: null,
  ...over,
})
const WORDS = ['amber', 'basil', 'cobalt', 'dune', 'ember', 'flint', 'garnet', 'harbour',
  'indigo', 'juniper', 'kepler', 'lagoon', 'marble', 'nectar', 'onyx', 'pepper',
  'quartz', 'rowan', 'saffron', 'topaz', 'umber', 'velvet', 'walnut', 'yonder', 'zephyr']
const filler = (i: number) => boardRow(`f${i}`, {
  title: `${WORDS[i % WORDS.length]} ${WORDS[Math.floor(i / WORDS.length) % WORDS.length]} sessions`,
  venueName: `${WORDS[(i * 7) % WORDS.length]} ${WORDS[(i * 11) % WORDS.length]} hall`,
  time: `${String(i % 24).padStart(2, '0')}:00`,
  isFree: false, price: '$20', priceMin: 20, priceMax: 20,
})
const boardArgs: BoardArgs = {
  page: 1, limit: 20, search: '', categories: [], subTags: [], suburb: '',
  isFree: false, isLGBTI: false, dateFrom: '2027-02-01', dateTo: '2027-02-01',
  sortBy: 'date', city: 'Sydney', promoterId: '',
}

test('M-A duplicate pair straddling the slice boundary collapses as whole-set over gathered rows (exact + page, single-chunk fetch)', async () => {
  const free = boardRow('free-copy')
  const paid = boardRow('paid-copy', {
    isFree: false, price: '$40 – $60', priceMin: 40, priceMax: 60,
    ticketUrl: 'https://tickets.example.com/gig', source: 'ticketmaster',
  })
  // Free copy is the last row of slice 1 (index 49), paid copy
  // opens slice 2 — the RED 799 boundary shape, real shaping.
  const raw = [
    ...Array.from({ length: 49 }, (_, i) => filler(i)),
    free, paid,
    ...Array.from({ length: 10 }, (_, i) => filler(100 + i)),
  ]
  const whole = shapeBoard(raw as never, 'Sydney', [], '')
  const wholeGig = whole.filter((r) => r.title === 'Gig Night')
  assert.equal(wholeGig.length, 1, 'whole-set one slot')
  assert.equal(wholeGig[0].id, 'paid-copy', 'whole-set winner is the ticketing copy')
  assert.equal(wholeGig[0].price, null, 'whole-set price blanked on free/paid disagreement')

  for (const [label, args] of [
    ['exact', boardArgs],
    ['page', { ...boardArgs, dateFrom: '', dateTo: '', limit: 60 }],
  ] as const) {
    const plan = boardScanPlan(args, null)
    assert.equal(plan.mode, label)
    const outcome = await gatherBoardRows(
      async () => raw,
      (rows: never[]) => shapeBoardRows(rows as never, 'Sydney'),
      plan,
      (rows) => filterCollapsedBoardRows(rows, 'Sydney', [], ''),
    )
    assert.deepEqual(
      outcome.rows.map((r) => [r.id, r.price, r.isFree]),
      whole.map((r) => [r.id, r.price, r.isFree]),
      `${label} gather sequence identical to whole-set shaping`,
    )
  }
})

test('L5 cheap remainder keeps exactness; cap hasMore is honest', async () => {
  const raw = Array.from({ length: 80 }, (_, i) => filler(i))
  const plan = boardScanPlan({ ...boardArgs, dateFrom: '', dateTo: '', limit: 48 }, null)
  assert.equal(plan.mode, 'page')
  const outcome = await gatherBoardRows(
    async () => raw,
    (rows: never[]) => shapeBoardRows(rows as never, 'Sydney'),
    plan,
    (rows) => filterCollapsedBoardRows(rows, 'Sydney', [], ''),
  )
  assert.equal(outcome.totalExact, true, 'raw 80 / limit 48 exact after cheap remainder')
  assert.equal(outcome.rows.length, shapeBoard(raw as never, 'Sydney', [], '').length)
  // Scan cap: hasMore is bounded to servable rows (RED 800
  // L-e supersedes the RED 799 claim pinned here before).
  const capped = await gatherBoardRows(
    async (_skip: number, take: number) => Array.from({ length: take }, (_, i) => filler(i)),
    (rows: never[]) => shapeBoardRows(rows as never, 'Sydney'),
    { mode: 'page', needed: 10_000, pageEnd: 20, maxRaw: 300, take: 300 },
    (rows) => filterCollapsedBoardRows(rows, 'Sydney', [], ''),
  )
  assert.equal(capped.scanTruncated, true)
  assert.equal(capped.hasMore, capped.rows.length > 20, 'hasMore only past the page end, never scanTruncated alone')
  assert.equal(capped.totalExact, false)
})

// ---- L1 school parity residuals ----
test('L1 mixed-case joins, next-word joins, St Marys parity, team organiser', () => {
  for (const form of ['hOlYcRoSs', 'sAcReDhEaRt', 'OuRlAdY', 'StJosephFete',
    'HolyCrossFete', "MonteSant'Angelo", 'holycrossfete', 'stjosephfete']) {
    const title = form.endsWith('Fete') || form.endsWith('fete') ? form : `${form} Fete`
    assert.equal(schoolContentTreatment({ title }), true, `${title} judges`)
    const redacted = redactSchoolNames(title)
    assert.ok(!/holy|cross|sacred|heart|lady|joseph|angelo/i.test(redacted),
      `${title} redacts: ${redacted}`)
  }
  for (const form of ['st marys', 'ST MARYS', 'St Marys']) {
    assert.equal(schoolContentTreatment({ title: 'Gig', venueName: form }), false, `${form} public`)
    assert.equal(redactSchoolNames(form), form, `${form} redaction parity`)
  }
  // School-team organiser holds; pro club and title forms stay public.
  assert.equal(schoolContentTreatment({ organiserName: 'Holy Cross Tigers' }), true)
  assert.equal(schoolContentTreatment({ organiserName: "St Joseph's Hawks" }), true)
  assert.equal(publicOrganiserName('Holy Cross Tigers'), 'the school Tigers')
  assert.equal(publicOrganiserName("St Joseph's Hawks"), 'the school Hawks')
  assert.equal(schoolContentTreatment({ organiserName: 'St George Illawarra Dragons' }), false)
  assert.equal(publicOrganiserName('St George Illawarra Dragons'), 'St George Illawarra Dragons')
  assert.equal(schoolContentTreatment({ organiserName: 'St George Dragons' }), false, 'known pro form')
  assert.equal(schoolContentTreatment({ title: 'Holy Cross Tigers win' }), false, 'title sports form public')
  assert.equal(redactSchoolNames('Holy Cross Tigers win'), 'Holy Cross Tigers win')
})

test('L4 organiser GPO/POBox/corner tails strip', () => {
  assert.equal(publicOrganiserName('Foo, GPO Box'), 'Foo')
  assert.equal(publicOrganiserName('Foo, GPO Box 123'), 'Foo')
  assert.equal(publicOrganiserName('Foo, POBox'), 'Foo')
  assert.equal(publicOrganiserName('Foo, POBox 123'), 'Foo')
  assert.equal(publicOrganiserName('Foo, Corner Smith and Jones Sts'), 'Foo')
  assert.equal(publicOrganiserName('Foo, Cnr Smith/Jones Streets'), 'Foo')
  assert.equal(publicOrganiserName('Foo, Cnr Smith and Jones Sts'), 'Foo')
  assert.equal(publicOrganiserName('Smith Street Band'), 'Smith Street Band')
})

// ---- L2/L3 collections ----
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
const get = (d: unknown) => handleCollectionsGet(
  new Request('http://localhost/api/me/collections?owner=user1'), d as never)
const ev = (id: string) => ({
  id, title: 'Listing no longer available', date: '2027-02-01', time: null,
  venueName: '', suburb: null, city: null, category: null,
  imageUrl: null, isFree: false, price: null, href: null,
})
const stamp = () => Date.now() - 60_000
const existingRow = (events: unknown, updatedAt = new Date(Date.now() - 3_600_000)) => ({
  id: 'col1', name: 'Mine', events,
  createdAt: new Date(Date.now() - 86_400_000), updatedAt,
})

test('L2 malformed/non-array quarantine guard; honest storedEventCount', async () => {
  const malformed = existingRow([ev('ev1'), { id: 'bad', title: 42 }])
  const refused = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'Mine', events: [ev('ev1')], updatedAt: stamp() } },
    deps([malformed]))
  assert.equal(refused.status, 409, 'un-signalled upsert over malformed stored refused')
  assert.equal((await refused.json()).code, 'quarantined_truncated')
  const signalled = await post(
    { ownerId: 'user1', quarantinedTruncated: true, collection: { id: 'col1', name: 'Mine', events: [ev('ev1')], updatedAt: stamp() } },
    deps([malformed]))
  assert.equal(signalled.status, 200, 'signalled upsert writes cleaned copy explicitly')
  const nonArray = existingRow('not-an-array')
  const refused2 = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'Mine', events: [ev('ev1')], updatedAt: stamp() } },
    deps([nonArray]))
  assert.equal(refused2.status, 409, 'non-array storage guarded')
  const listed = await get(deps([nonArray], { count: async () => 1 }))
  const body = await listed.json()
  assert.equal(body.collections[0].quarantined, true)
  assert.equal(body.collections[0].storedEventCount, null, 'unknown count is null, not cleaned length')
})

test('L2 merge-preserve dedupes head duplicates and tail duplicates', async () => {
  const head = Array.from({ length: 500 }, (_, i) => ev(`ev${i}`))
  // Tail: duplicate of a head event the client deleted, a
  // genuine tail event twice, one more genuine tail event.
  const stored = [...head, ev('ev7'), ev('tail1'), ev('tail1'), ev('tail2')]
  const incoming = head.filter((e) => e.id !== 'ev7' && e.id !== 'ev8') // 498 + 2 tail = 500, fits cap (RED 800 L-f)
  let written: { data: { events: Array<{ id: string }> } } | null = null
  const res = await post(
    { ownerId: 'user1', quarantinedTruncated: true, collection: { id: 'col1', name: 'Mine', events: incoming, updatedAt: stamp() } },
    deps([existingRow(stored)], {
      updateMany: async (args: { data: { events: Array<{ id: string }> } }) => { written = args; return { count: 1 } },
    }))
  assert.equal(res.status, 200)
  const ids = (written as unknown as { data: { events: Array<{ id: string }> } }).data.events.map((e) => e.id)
  assert.ok(!ids.includes('ev7'), 'deleted head event not resurrected from tail duplicate')
  assert.equal(ids.filter((id) => id === 'tail1').length, 1, 'tail duplicate deduped')
  assert.ok(ids.includes('tail2'), 'genuine tail preserved')
  assert.equal(new Set(ids).size, ids.length, 'no duplicate ids in merged write')
})

test('L3 CAS token never goes backwards; capped writes advance', async () => {
  // Legacy future token: existing 4 minutes ahead (inside the
  // skew bound), client stamp beats it. Old formula rewound
  // to now+1s; new token is existing+1.
  const future = Date.now() + 4 * 60_000
  const writes: Array<{ data: { updatedAt: Date } }> = []
  const res = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'After', events: [], updatedAt: future + 1000 } },
    deps([existingRow([], new Date(future))], {
      updateMany: async (args: { data: { updatedAt: Date } }) => { writes.push(args); return { count: 1 } },
    }))
  assert.equal(res.status, 200)
  assert.equal(writes[0].data.updatedAt.getTime(), future + 1, 'token advances past legacy future token, never rewinds')
  // Same-millisecond capped writes advance by 1ms each.
  const now = Date.now()
  const writes2: Array<{ data: { updatedAt: Date } }> = []
  const res2 = await post(
    { ownerId: 'user1', collection: { id: 'col1', name: 'After', events: [ev('ev1')], updatedAt: now + 5 * 60_000 - 1000 } },
    deps([existingRow([], new Date(now))], {
      updateMany: async (args: { data: { updatedAt: Date } }) => { writes2.push(args); return { count: 1 } },
    }))
  assert.equal(res2.status, 200)
  assert.ok(writes2[0].data.updatedAt.getTime() > now, 'capped write advances past existing token')
  assert.ok(writes2[0].data.updatedAt.getTime() <= Date.now() + 1, 'and stays server-anchored')
})
