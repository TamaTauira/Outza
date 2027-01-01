import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  SCHOOL_BARE_INSTITUTIONS, SCHOOL_SAINT_NAMES, SCHOOL_TEAM_NAMES,
  isSchoolTeamOrganiser, publicOrganiserName, schoolContentTreatment,
} from './community-shared'
import {
  NOT_CANCELLED_STATUS_WHERE_ARMS, isCancelledStatus,
} from './status-judgement'
import { handleCollectionsPost } from '../app/api/me/collections/route'
import {
  boardScanPlan, filterCollapsedBoardRows, gatherBoardRows,
  shapeBoard, shapeBoardRows, type BoardArgs,
} from './board-feed'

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
const titleCase = (v: string) => v.split(' ').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')

// ---- M1 school-team organiser: suffix-tolerant, join-split parity ----
test('M1 named RED 800 forms judge and generalise', () => {
  for (const name of [
    'The Holy Cross Tigers', 'Holy Cross Tigers U12', 'Holy Cross Tigers Under 12s',
    'Holy Cross Tigers Sydney', 'Holy Cross Tigers Inc', 'Holy Cross Tigers & Friends',
    'Holy Cross Tigers (Sydney)', 'St Marys Tigers U10',
    'holycrosstigers', 'stjosephtigers',
    'holycross Tigers', 'HolyCross Tigers', 'hOlYcRoSs Tigers',
    'StJoseph Hawks', 'stjoseph Hawks', 'ourlady Tigers',
  ]) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges school team`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    const shown = publicOrganiserName(name)
    assert.ok(shown?.startsWith('the school '), `${name} generalises: ${shown}`)
    assert.ok(!/holy|cross|joseph|lady|marys/i.test(shown ?? ''), `${name} no institution leak: ${shown}`)
  }
  assert.equal(publicOrganiserName('Holy Cross Tigers U12'), 'the school Tigers U12')
  assert.equal(publicOrganiserName('holycrosstigers'), 'the school Tigers')
  // Pro club tail-tolerant exemption; age tail is a school team.
  for (const name of ['St George Dragons', 'St George Dragons Rugby League',
    'St George Dragons Football Club', 'St George Dragons Rugby League Football Club',
    'St George Illawarra Dragons']) {
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} pro club public`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
  }
  assert.equal(isSchoolTeamOrganiser('St George Dragons U12'), true, 'age-grade Dragons is a school team')
  // Genuine public ensembles/places do not false-positive.
  for (const name of ['Holy Cross Tigers Band', 'St Joseph Hawks Theatre Company',
    'Holy Cross Winery', 'Smith Street Band']) {
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} public`)
  }
})

test('M1 parity: every institution x team x suffix judges + generalises', () => {
  const institutions = [
    ...SCHOOL_BARE_INSTITUTIONS.map(titleCase),
    'Our Lady',
    ...SCHOOL_SAINT_NAMES.map((n) => `St ${titleCase(n)}`),
  ]
  const suffixes = ['', ' U12', ' Under 12s', ' Sydney', ' Inc', ' & Friends',
    ' (Sydney)', ' Junior Football Club', ' Girls U14 Sydney']
  let checked = 0
  for (const institution of institutions) {
    for (const team of new Set(SCHOOL_TEAM_NAMES)) {
      // The one named pro form is exempt by design.
      if (institution === 'St George' && team === 'dragons') continue
      for (const suffix of suffixes) {
        const name = `${institution} ${titleCase(team)}${suffix}`
        assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
        const shown = publicOrganiserName(name)
        assert.ok(shown?.startsWith('the school '), `${name} generalises: ${shown}`)
        checked++
      }
      // Joined institution+team form.
      const joined = `${institution.replace(/ /g, '').toLowerCase()}${team}`
      assert.equal(isSchoolTeamOrganiser(joined), true, `${joined} judges`)
      assert.ok(publicOrganiserName(joined)?.startsWith('the school '),
        `${joined} generalises: ${publicOrganiserName(joined)}`)
      checked++
    }
  }
  assert.ok(checked > 10_000, `parity corpus exercised ${checked}`)
})

// ---- L-a / L-b status rescue generation ----
test('L-a allowlist variants rescue in SQL; unlisted compounds declared', () => {
  for (const status of [
    'FINAL_CALL ', ' FINAL_CALL', 'FINAL-CALL', 'FINAL CALL', 'LAST_CHANCE!',
    'LAST CHANCE', 'final.call', 'LOCAL ANNOUNCEMENT', 'CANCER-AWARENESS-WALK',
    '\tFINAL_CALL\n', '(LAST_CHANCE)', 'FINAL_CALL,',
  ]) {
    assert.equal(isCancelledStatus(status), false, `JS not cancelled ${JSON.stringify(status)}`)
    assert.equal(sqlVisible(status), true, `SQL rescues ${JSON.stringify(status)}`)
  }
  assert.equal(isCancelledStatus('CLINICAL_TRIAL'), false)
  assert.equal(sqlVisible('CLINICAL_TRIAL'), false, 'unlisted compound declared SQL-only hide')
})

test('L-b negation padding/separator classes rescue; remainder declared', () => {
  for (const status of [
    '\vNOT_CANCELLED', 'NOT_CANCELLED\f', '\u00a0NOT_CANCELLED\u00a0',
    'NOT_CANCELLED,', 'NOT_CANCELLED:', 'NOT_CANCELLED!!', '(NOT_CANCELLED)',
    'NOT__CANCELLED', 'NOT--CANCELLED', 'NOT - CANCELLED', '  NOT_CANCELLED',
    'NOT\t\tCANCELLED', 'NOT..CANCELLED', 'NOT//CANCELLED', '\rNOT_CANCELLED\r',
    '[NEVER_CANCELLED]', 'uncancelled;', '\vuncancelled\v',
  ]) {
    assert.equal(isCancelledStatus(status), false, `JS negation ${JSON.stringify(status)}`)
    assert.equal(sqlVisible(status), true, `SQL rescues ${JSON.stringify(status)}`)
  }
  // Declared remainder, pinned: triple padding/separator,
  // padding combined with punctuation, mixed padding.
  for (const status of ['   NOT_CANCELLED', 'NOT___CANCELLED', ' NOT_CANCELLED,', '\t NOT_CANCELLED']) {
    assert.equal(isCancelledStatus(status), false, `JS negation ${JSON.stringify(status)}`)
    assert.equal(sqlVisible(status), false, `declared SQL-only hide ${JSON.stringify(status)}`)
  }
})

// ---- L-c organiser tails ----
test('L-c no-space box, suffix-less corner, ensemble-at-position-0', () => {
  assert.equal(publicOrganiserName('Foo, PO Box123'), 'Foo')
  assert.equal(publicOrganiserName('Foo, POBox123'), 'Foo')
  assert.equal(publicOrganiserName('Foo, Locked Bag123'), 'Foo')
  assert.equal(publicOrganiserName('Foo, Corner of Smith & Jones'), 'Foo')
  assert.equal(publicOrganiserName('Foo, Cnr Smith/Jones'), 'Foo')
  assert.equal(publicOrganiserName('Locked Bag Records'), 'Locked Bag Records')
  assert.equal(publicOrganiserName('GPO Box Band'), 'GPO Box Band')
  assert.equal(publicOrganiserName('PO Box123'), null)
  assert.equal(publicOrganiserName('Locked Bag123'), null)
  assert.equal(publicOrganiserName('Smith Street Band'), 'Smith Street Band')
})

// ---- L-d / L-e gather ----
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
const fillerFree = (i: number) => ({ ...filler(i), isFree: true, price: 'Free', priceMin: 0, priceMax: 0 })
const boardArgs: BoardArgs = {
  page: 1, limit: 20, search: '', categories: [], subTags: [], suburb: '',
  isFree: false, isLGBTI: false, dateFrom: '', dateTo: '',
  sortBy: 'date', city: 'Sydney', promoterId: '',
}
const chunked = (raw: unknown[]) => async (skip: number, take: number) => raw.slice(skip, skip + take)

test('L-d lookahead merges a duplicate in the fetched chunk remainder', async () => {
  const free = boardRow('free-copy')
  const paid = boardRow('paid-copy', {
    isFree: false, price: '$40', priceMin: 40, priceMax: 40,
    ticketUrl: 'https://tickets.example.com/gig', source: 'ticketmaster',
  })
  // Page fills from the first slice; the paid copy sits in
  // the unshaped remainder of the same fetched chunk.
  const raw = [free, ...Array.from({ length: 198 }, (_, i) => fillerFree(i)), paid,
    ...Array.from({ length: 100 }, (_, i) => fillerFree(300 + i))]
  const plan = boardScanPlan(boardArgs, null)
  assert.equal(plan.mode, 'page')
  const outcome = await gatherBoardRows(chunked(raw),
    (rows: never[]) => shapeBoardRows(rows as never, 'Sydney'), plan,
    (rows) => filterCollapsedBoardRows(rows, 'Sydney', [], '', true))
  assert.ok(!outcome.rows.some((r) => r.title === 'Gig Night'),
    'free filter excludes the slot once the paid copy merges (whole-set verdict)')
})

test('L-d duplicate beyond the fetched chunk is the declared boundary', async () => {
  const free = boardRow('free-copy')
  const paid = boardRow('paid-copy', {
    isFree: false, price: '$40', priceMin: 40, priceMax: 40,
    ticketUrl: 'https://tickets.example.com/gig', source: 'ticketmaster',
  })
  const raw = [free, ...Array.from({ length: 400 }, (_, i) => fillerFree(i)), paid]
  const wholeFree = shapeBoard(raw as never, 'Sydney', [], '', true)
  assert.ok(!wholeFree.some((r) => r.title === 'Gig Night'), 'whole-set free filter excludes')
  const plan = boardScanPlan(boardArgs, null)
  const outcome = await gatherBoardRows(chunked(raw),
    (rows: never[]) => shapeBoardRows(rows as never, 'Sydney'), plan,
    (rows) => filterCollapsedBoardRows(rows, 'Sydney', [], '', true))
  // Declared divergence, pinned so it cannot widen silently:
  // page mode never fetched the paid copy's chunk.
  assert.ok(outcome.rows.some((r) => r.id === 'free-copy' && r.price === 'Free'),
    'page-mode slot unmerged past the gathered chunk (declared)')
  assert.equal(outcome.totalExact, false)
  // Exact mode has no such boundary.
  const exactPlan = boardScanPlan({ ...boardArgs, dateFrom: '2027-02-01', dateTo: '2027-02-01' }, null)
  const exact = await gatherBoardRows(chunked(raw),
    (rows: never[]) => shapeBoardRows(rows as never, 'Sydney'), exactPlan,
    (rows) => filterCollapsedBoardRows(rows, 'Sydney', [], '', true))
  assert.ok(!exact.rows.some((r) => r.title === 'Gig Night'), 'exact gather merges the late copy')
})

test('L-e hasMore bounded at the scan cap; empty pages stop', async () => {
  const identical = Array.from({ length: 400 }, (_, i) => boardRow(`dup${i}`))
  for (const pageEnd of [20, 40, 300]) {
    const outcome = await gatherBoardRows(chunked(identical),
      (rows: never[]) => shapeBoardRows(rows as never, 'Sydney'),
      { mode: 'page', needed: pageEnd + 1, pageEnd, maxRaw: 300, take: 300 },
      (rows) => filterCollapsedBoardRows(rows, 'Sydney', [], ''))
    assert.equal(outcome.rows.length, 1, 'collapsed to one slot')
    assert.equal(outcome.scanTruncated, true)
    assert.equal(outcome.hasMore, false, `pageEnd ${pageEnd}: no servable next page claimed`)
  }
  const route = readFileSync(new URL('../app/api/events/route.ts', import.meta.url), 'utf8')
  assert.match(route, /board\.events\.length > 0/, 'route stops claiming pages past an empty page')
})

// ---- L-f collections merge-over-cap ----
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
const ev = (id: string) => ({
  id, title: 'Listing no longer available', date: '2027-02-01', time: null,
  venueName: '', suburb: null, city: null, category: null,
  imageUrl: null, isFree: false, price: null, href: null,
})
const existingRow = (events: unknown) => ({
  id: 'col1', name: 'Mine', events,
  createdAt: new Date(Date.now() - 86_400_000),
  updatedAt: new Date(Date.now() - 3_600_000),
})

test('L-f merge-over-cap refuses with counts; trim or acknowledge repairs', async () => {
  const head = Array.from({ length: 500 }, (_, i) => ev(`ev${i}`))
  const stored = [...head, ev('tail1')]
  const stamp = Date.now() - 60_000
  let writes = 0
  const countWrite = { updateMany: async () => { writes++; return { count: 1 } } }
  // Incoming 500 + tail 1: refused, nothing written over cap.
  const refused = await post(
    { ownerId: 'user1', quarantinedTruncated: true, collection: { id: 'col1', name: 'Mine', events: head, updatedAt: stamp } },
    deps([existingRow(stored)], countWrite))
  assert.equal(refused.status, 409)
  const refusedBody = await refused.json()
  assert.equal(refusedBody.code, 'quarantined_truncated')
  assert.equal(refusedBody.reason, 'merge_over_cap')
  assert.equal(refusedBody.mergedEventCount, 501)
  assert.equal(writes, 0, 'no over-cap write perpetuating quarantine')
  // Trimmed incoming (499) merges under cap and repairs.
  let written: { data: { events: Array<{ id: string }> } } | null = null
  const trimmed = await post(
    { ownerId: 'user1', quarantinedTruncated: true, collection: { id: 'col1', name: 'Mine', events: head.slice(0, 499), updatedAt: stamp } },
    deps([existingRow(stored)], {
      updateMany: async (args: { data: { events: Array<{ id: string }> } }) => { written = args; return { count: 1 } },
    }))
  assert.equal(trimmed.status, 200)
  const ids = (written as unknown as { data: { events: Array<{ id: string }> } }).data.events.map((e) => e.id)
  assert.equal(ids.length, 500)
  assert.ok(ids.includes('tail1'), 'tail preserved under cap')
  // Acknowledge drops the tail explicitly and repairs.
  const ack = await post(
    { ownerId: 'user1', acknowledgeQuarantinedTruncation: true, collection: { id: 'col1', name: 'Mine', events: head, updatedAt: stamp } },
    deps([existingRow(stored)], countWrite))
  assert.equal(ack.status, 200, 'acknowledge is the explicit exit')
  // Client surfaces the prompt immediately on signalled refusal.
  const client = readFileSync(new URL('./collections.ts', import.meta.url), 'utf8')
  assert.match(client, /if \(r === 'merge_over_cap'\) noteSyncIssue\(c\.id, 'merge_over_cap'\)/,
    'merge-over-cap refusal surfaces a sync issue immediately (race path too, RED 801 L4)')
  assert.match(client, /in-memory only/, 'syncIssues re-derivation declared')
  assert.match(client, /409s stale/, 'acknowledge stale-stamp behaviour declared')
})
