import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  SCHOOL_BARE_INSTITUTIONS, SCHOOL_SAINT_NAMES, SCHOOL_TEAM_NAMES,
  isSchoolTeamOrganiser, publicOrganiserName, schoolContentTreatment,
} from './community-shared'
import {
  CHEAP_NOT_CANCELLED_PREFILTER, NEGATED_CANCELLED_SPELLINGS,
  NON_CANCELLED_ALLOWLIST_SPELLINGS, NOT_CANCELLED_STATUS_WHERE_ARMS,
  isCancelledStatus,
} from './status-judgement'
import {
  boardScanPlan, filterCollapsedBoardRows, gatherBoardRows,
  shapeBoardRows, type BoardArgs,
} from './board-feed'

function evalStatusWhere(where: unknown, status: string): boolean {
  if (!where || typeof where !== 'object') return true
  const w = where as Record<string, unknown>
  if (Array.isArray(w.OR)) return w.OR.some((arm) => evalStatusWhere(arm, status))
  if (Array.isArray(w.AND)) return w.AND.every((arm) => evalStatusWhere(arm, status))
  if (w.NOT) return !evalStatusWhere(w.NOT, status)
  if (w.status && typeof w.status === 'object') {
    const cond = w.status as Record<string, unknown>
    // Postgres LIKE semantics (RED 803): Prisma passes
    // startsWith/contains values as patterns; generated
    // values escape literal %, _ and \.
    const like = (pattern: string) => {
      let re = '^'
      for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i]
        if (ch === '\\' && i + 1 < pattern.length) { re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue }
        if (ch === '%') { re += '[\\s\\S]*'; continue }
        if (ch === '_') { re += '[\\s\\S]'; continue }
        re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      }
      return new RegExp(`${re}$`, 'i').test(status)
    }
    if (typeof cond.contains === 'string') return like(`%${cond.contains}%`)
    if (typeof cond.equals === 'string') return status.toLowerCase() === cond.equals.toLowerCase()
    if (typeof cond.startsWith === 'string') {
      return like(`${cond.startsWith}%`)
    }
    if (Array.isArray(cond.in)) {
      const asciiFold = (v: string) => v.replace(/[A-Z]/g, (c) => c.toLowerCase())
      return cond.in.some((v) => asciiFold(String(v)) === asciiFold(status))
    }
  }
  return true
}
const sqlVisible = (status: string) => evalStatusWhere(NOT_CANCELLED_STATUS_WHERE_ARMS, status)
const titleCase = (v: string) => v.split(' ').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')

// ---- M1 school-team organiser: every institution form ----
test('M1 named RED 801 forms judge and generalise', () => {
  for (const name of [
    'Our Lady of Lourdes Tigers', 'Our Lady Queen of Peace Tigers',
    'Our Lady of Mercy Tigers', 'St Mary MacKillop Tigers',
    'Holy Cross Tigers U12 Band', 'Holy Cross Tigers U12 Music Night',
    'Holy Cross Tigers Presents', 'Holy Cross Tigers Bar',
    'Holy Cross Tigers Hotel', 'Holy Cross Tigers Church Fete',
    'holycrosstigersu12', 'trinitydragonsu12', 'stjosephtigersu12',
    'ourladyoflourdestigersu12', 'stmarymackilloptigersu12',
  ]) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges school team`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    const shown = publicOrganiserName(name)
    assert.ok(shown?.startsWith('the school '), `${name} generalises: ${shown}`)
    assert.ok(!/lourdes|mercy|peace|mackillop|holy|cross|joseph|trinity|lady/i.test(shown ?? ''),
      `${name} no institution leak: ${shown}`)
  }
  // Genuine public ensembles stay public, anchored shape only.
  for (const name of ['Holy Cross Tigers Band', 'St Joseph Hawks Theatre Company',
    'Our Lady of Lourdes Tigers Band', 'St Mary MacKillop Tigers Band']) {
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} public ensemble`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
  }
})

test('M1 parity: every institution x team x suffix/ensemble/joined-age', () => {
  const institutions = [
    ...SCHOOL_BARE_INSTITUTIONS.map(titleCase),
    'Our Lady', 'Our Lady of Lourdes', 'Our Lady of Mercy',
    'Our Lady Queen of Peace', 'St Mary MacKillop',
    ...SCHOOL_SAINT_NAMES.map((n) => `St ${titleCase(n)}`),
  ]
  let checked = 0
  for (const institution of institutions) {
    for (const team of new Set(SCHOOL_TEAM_NAMES)) {
      if (institution === 'St George' && team === 'dragons') continue
      const base = `${institution} ${titleCase(team)}`
      // Plain, age-grade, and place/presenter tails judge +
      // generalise; an ensemble-shaped tail stays public;
      // age-grade wins over the ensemble tail.
      for (const suffix of ['', ' U12', ' Presents', ' Bar', ' U12 Band']) {
        const name = `${base}${suffix}`
        // Lions Club is the public service club, not a team.
        if (team === 'lions' && suffix === '') continue
        assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
        assert.ok(publicOrganiserName(name)?.startsWith('the school '),
          `${name} generalises: ${publicOrganiserName(name)}`)
        checked++
      }
      assert.equal(isSchoolTeamOrganiser(`${base} Band`), false, `${base} Band public ensemble`)
      checked++
      // Joined institution+team+age-grade form.
      const joined = `${institution.replace(/ /g, '').toLowerCase()}${team}u12`
      assert.equal(isSchoolTeamOrganiser(joined), true, `${joined} judges`)
      assert.ok(publicOrganiserName(joined)?.startsWith('the school '),
        `${joined} generalises: ${publicOrganiserName(joined)}`)
      checked++
    }
  }
  assert.ok(checked > 15_000, `parity corpus exercised ${checked}`)
})

// ---- L1 service club + pro-club tails, both Dragons forms ----
test('L1 Lions Club public; Dragons tails consistent; age-grade judges', () => {
  for (const name of ['Trinity Lions Club', 'St Marys Lions Club', "St Mary's Lions Club",
    'Holy Cross Lions Club', 'Our Lady of Lourdes Lions Club']) {
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} public service club`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
  }
  assert.equal(isSchoolTeamOrganiser('Trinity Lions Club U12'), true, 'age-grade Lions Club judges')
  for (const tail of ['', ' Foundation', ' Community', ' Supporters', ' Charity',
    ' Wollongong', ' Junior Rugby League', ' Rugby League', ' Football Club', ' Sydney']) {
    for (const form of ['St George Dragons', 'St George Illawarra Dragons']) {
      const name = `${form}${tail}`
      assert.equal(isSchoolTeamOrganiser(name), false, `${name} pro club public`)
      assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
    }
  }
  for (const name of ['St George Dragons U12', 'St George Illawarra Dragons U12',
    'St George Illawarra Dragons Under 14s']) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} age-grade judges`)
    assert.ok(publicOrganiserName(name)?.startsWith('the school Dragons'),
      `${name} generalises: ${publicOrganiserName(name)}`)
  }
})

// ---- L2 status generation: same classes, exact counts ----
test('L2 allowlist/uncancelled generated with the negation classes', () => {
  for (const status of [
    'FINAL  CALL', 'FINAL\t\tCALL', '\t\tFINAL_CALL', 'FINAL..CALL',
    'FINAL\vCALL', 'ＦＩＮＡＬ＿ＣＡＬＬ', 'ＦＩＮＡＬ_ＣＡＬＬ',
    '\t\tuncancelled', 'un--cancelled', 'un\tcancelled', 'un.canceled',
    'un..cancellation', 'LAST  CHANCE', 'LOCAL\t\tANNOUNCEMENT',
  ]) {
    assert.equal(isCancelledStatus(status), false, `JS not cancelled ${JSON.stringify(status)}`)
    assert.equal(sqlVisible(status), true, `SQL rescues ${JSON.stringify(status)}`)
  }
  // No smuggling: compound cancelled still hides both sides.
  for (const status of ['CANNOT_CANCELLED', 'CANCELLED_NOT_CANCELLED',
    'WAS_NOT_CANCELLED_NOW_CANCELLED', 'FINAL_CALL_CANCELLED']) {
    assert.equal(isCancelledStatus(status), true, `JS cancelled ${status}`)
    assert.equal(sqlVisible(status), false, `SQL hides ${status}`)
  }
  // Exact generated counts (RED 801; PR #801 allowlist was
  // 448, not the 424 its report claimed — BLUE Low).
  assert.equal(NEGATED_CANCELLED_SPELLINGS.length, 1665, 'negated spellings count')
  assert.equal(NON_CANCELLED_ALLOWLIST_SPELLINGS.length, 740, 'allowlist spellings count')
  const header = readFileSync(new URL('./status-judgement.ts', import.meta.url), 'utf8')
  assert.match(header, /accurate as of RED 802/, 'header accurate-as-of corrected (RED 802 L2)')
})

// ---- M2 featured cold fill: cheap prefilter semantics ----
test('M2 cheap prefilter never hides a JS-live status', () => {
  for (const status of ['SCHEDULED', 'ON_SALE', 'POSTPONED', 'SOLD_OUT',
    'NOT_CANCELLED', 'NEVER_CANCELLED', 'uncancelled', 'FINAL_CALL',
    'CLINICAL_TRIAL', 'CANCELS', 'RESCHEDULED',
    // Stem-prefix JS-live forms (RED 802 L2): the old
    // 3-startsWith prefilter hid these; the separator-
    // bounded shape passes them to JS judgement.
    'CANCELLATIONS', 'CANCELLEDNESS', 'canceledout']) {
    assert.equal(evalStatusWhere(CHEAP_NOT_CANCELLED_PREFILTER, status), true,
      `prefilter passes ${status}`)
    assert.equal(isCancelledStatus(status), false, `JS live ${status}`)
  }
  for (const status of ['CANCELLED', 'CANCELED', 'CANCELLATION',
    'CANCELLED_BY_ORGANISER', 'cancelled-weather']) {
    assert.equal(evalStatusWhere(CHEAP_NOT_CANCELLED_PREFILTER, status), false,
      `prefilter excludes ${status}`)
    assert.equal(isCancelledStatus(status), true, `JS cancelled ${status}`)
  }
  const featured = readFileSync(new URL('../app/api/featured/route.ts', import.meta.url), 'utf8')
  assert.ok(featured.includes('NOT_CANCELLED_STATUS_WHERE'),
    'featured loader carries the full judgement as the statusSqlHidden flag (saturation fix-forward)')
  assert.ok(!featured.includes('CHEAP_NOT_CANCELLED_PREFILTER'),
    'featured loader no longer pays the cheap prefilter arms')
  assert.ok(!featured.includes('PUBLIC_DISCOVERY_AND'),
    'featured loader carries no discovery arm')
  assert.match(featured, /featuredPool/, 'pools refill under JS judgement')
  assert.match(featured, /lastGoodFeatured/, 'stale-on-error last-good serve')
  assert.ok(!/nowRows|fortnightRows/.test(featured), 'dead on-now/fortnight queries removed')
})

// ---- L3 short-token duplicate lookahead ----
const boardRow = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: 'Gig Live', date: new Date('2027-02-01T00:00:00Z'), endDate: null,
  time: '19:00', endTime: '21:00', allDay: false, startsAt: null, endsAt: null,
  venueName: 'The Pub', venueAddress: '1 Smith Street, Newtown NSW 2042',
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
const fillerFree = (i: number) => boardRow(`f${i}`, {
  title: `${WORDS[i % WORDS.length]} ${WORDS[Math.floor(i / WORDS.length) % WORDS.length]} sessions`,
  venueName: `${WORDS[(i * 7) % WORDS.length]} ${WORDS[(i * 11) % WORDS.length]} hall`,
  time: `${String(i % 24).padStart(2, '0')}:00`,
})
const boardArgs: BoardArgs = {
  page: 1, limit: 20, search: '', categories: [], subTags: [], suburb: '',
  isFree: false, isLGBTI: false, dateFrom: '', dateTo: '',
  sortBy: 'date', city: 'Sydney', promoterId: '',
}
const chunked = (raw: unknown[]) => async (skip: number, take: number) => raw.slice(skip, skip + take)

test('L3 short-token duplicate in fetched chunk merges', async () => {
  for (const venueName of ['The Pub', 'Enmore Theatre']) {
    const free = boardRow('free-copy', { venueName })
    const paid = boardRow('paid-copy', {
      venueName, isFree: false, price: '$40', priceMin: 40, priceMax: 40,
      ticketUrl: 'https://tickets.example.com/gig', source: 'ticketmaster',
    })
    const raw = [free, ...Array.from({ length: 198 }, (_, i) => fillerFree(i)), paid,
      ...Array.from({ length: 100 }, (_, i) => fillerFree(300 + i))]
    const plan = boardScanPlan(boardArgs, null)
    assert.equal(plan.mode, 'page')
    const outcome = await gatherBoardRows(chunked(raw),
      (rows: never[]) => shapeBoardRows(rows as never, 'Sydney'), plan,
      (rows) => filterCollapsedBoardRows(rows, 'Sydney', [], '', true))
    assert.ok(!outcome.rows.some((r) => r.title === 'Gig Live'),
      `${venueName}: free filter excludes the slot once the paid short-token copy merges`)
  }
})

// ---- L4 merge-over-cap immediate surface, accurate log ----
test('L4 merge-over-cap surfaces immediately on any refusal path', () => {
  const client = readFileSync(new URL('./collections.ts', import.meta.url), 'utf8')
  assert.match(client, /data\.reason === 'merge_over_cap'/, 'reason read from response')
  assert.match(client, /if \(r === 'merge_over_cap'\) noteSyncIssue\(c\.id, 'merge_over_cap'\)/,
    'immediate surface, signalled or not')
  assert.ok(!client.includes('if (signalled) noteSyncIssue'),
    'no signalled-only gate remains')
  assert.match(client, /refused: merge over cap/, 'accurate immediate log line')
  assert.match(client, /refused as quarantined \$\{COLLECTIONS_QUARANTINE_RETRY_LIMIT\} times/,
    'retry-limit log line kept for that path')
})

// ---- L5 cache keys bumped with the judgement change ----
test('L5 judgement cache keys bumped this slice', () => {
  const featured = readFileSync(new URL('../app/api/featured/route.ts', import.meta.url), 'utf8')
  const board = readFileSync(new URL('./board-feed.ts', import.meta.url), 'utf8')
  const stats = readFileSync(new URL('../app/api/events/stats/route.ts', import.meta.url), 'utf8')
  assert.match(featured, /'featured-v33'/, 'featured key bumped')
  assert.match(board, /'board-events-v37'/, 'board key bumped')
  assert.match(stats, /'event-stats-v20'/, 'stats key bumped')
})

// ---- L6 organiser ensemble, both directions ----
test('L6 numbered-box ensemble keeps; comma address tail drops', () => {
  assert.equal(publicOrganiserName('Locked Bag123 Records'), 'Locked Bag123 Records')
  assert.equal(publicOrganiserName('PO Box123 Band'), 'PO Box123 Band')
  assert.equal(publicOrganiserName('GPO Box123 Band'), 'GPO Box123 Band')
  assert.equal(publicOrganiserName('Foo, Locked Bag Records'), 'Foo')
  assert.equal(publicOrganiserName('Foo, Corner Smith & Jones Band'), 'Foo')
  assert.equal(publicOrganiserName('Locked Bag Records'), 'Locked Bag Records')
  assert.equal(publicOrganiserName('Corner Smith & Jones Band'), 'Corner Smith & Jones Band')
  assert.equal(publicOrganiserName('PO Box123'), null)
})
