import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  SCHOOL_TEAM_NAMES, filterPublicEventRows, isSchoolTeamOrganiser,
  publicOrganiserName, schoolContentTreatment,
} from './community-shared'
import {
  CHEAP_NOT_CANCELLED_PREFILTER, NOT_CANCELLED_STATUS_WHERE_ARMS,
  isCancelledStatus, isStatusSqlHidden,
} from './status-judgement'
import {
  LastGoodStore, dedupeById, featuredPool, featuredRowLive,
  loadSponsoredPools, serveFeatured, type FeaturedBody,
} from './featured-pool'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const titleCase = (v: string) => v.split(' ').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')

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
const prefilterPasses = (status: string) => evalStatusWhere(CHEAP_NOT_CANCELLED_PREFILTER, status)

// ---- M1 institution head: bare Queen of Peace, Help of
// Christians, Star of the Sea judge + generalise ----
test('M1 named RED 802 forms judge, treat and generalise exactly', () => {
  const cases: Array<[string, string]> = [
    ['Queen of Peace Tigers', 'the school Tigers'],
    ['Queen of Peace Tigers U12', 'the school Tigers U12'],
    ['Our Lady Help of Christians Tigers U12', 'the school Tigers U12'],
    ['Our Lady Help of Christians Tigers', 'the school Tigers'],
    ['Our Lady Star of the Sea Tigers', 'the school Tigers'],
    ['Our Lady Star of the Sea Tigers U12 Band', 'the school Tigers U12 Band'],
    ['Our Lady of Lourdes Tigers U12 Band', 'the school Tigers U12 Band'],
    ['queenofpeacetigersu12', 'the school Tigers U12'],
    ['ourladyhelpofchristianstigersu12', 'the school Tigers U12'],
    ['ourladystaroftheseatigers', 'the school Tigers'],
    ['Our Lady Queen of Peace Tigers', 'the school Tigers'],
  ]
  for (const [name, shown] of cases) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges school team`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
  }
  // Bare institution alone is a site; the church stays a place.
  assert.equal(schoolContentTreatment({ organiserName: 'Queen of Peace' }), true, 'bare Queen of Peace site')
  assert.equal(publicOrganiserName('Queen of Peace'), 'the school')
  assert.equal(schoolContentTreatment({ organiserName: 'Queen of Peace Church' }), false, 'Queen of Peace Church public place')
  assert.equal(publicOrganiserName('Queen of Peace Church'), 'Queen of Peace Church')
  assert.equal(schoolContentTreatment({ organiserName: 'Our Lady Star of the Sea' }), true, 'Star of the Sea site')
  assert.equal(publicOrganiserName('Our Lady Star of the Sea'), 'the school')
  // Genuine ensembles of the new forms stay public, whole.
  for (const name of ['Queen of Peace Tigers Band',
    'Our Lady Help of Christians Tigers Band',
    'Our Lady Star of the Sea Tigers Band']) {
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} public ensemble`)
    assert.equal(schoolContentTreatment({ organiserName: name }), false, `${name} no treatment`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
  }
})

test('M1 parity: new institution heads x team x suffix/joined', () => {
  const institutions = [
    'Queen of Peace', 'Our Lady Help of Christians',
    'Our Lady Star of the Sea', 'Our Lady Queen of Peace',
    'Our Lady of the Sacred Heart',
  ]
  let checked = 0
  for (const institution of institutions) {
    for (const team of new Set(SCHOOL_TEAM_NAMES)) {
      const base = `${institution} ${titleCase(team)}`
      for (const suffix of ['', ' U12', ' Presents', ' Bar', ' U12 Band']) {
        if (team === 'lions' && suffix === '') continue
        const name = `${base}${suffix}`
        assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
        assert.equal(publicOrganiserName(name), `the school ${titleCase(team)}${suffix}`,
          `${name} generalises exactly`)
        checked++
      }
      assert.equal(isSchoolTeamOrganiser(`${base} Band`), false, `${base} Band public ensemble`)
      checked++
      const joined = `${institution.replace(/ /g, '').toLowerCase()}${team}u12`
      assert.equal(isSchoolTeamOrganiser(joined), true, `${joined} judges`)
      assert.equal(publicOrganiserName(joined), `the school ${titleCase(team)} U12`,
        `${joined} generalises exactly`)
      checked++
    }
  }
  assert.ok(checked > 1_200, `parity corpus exercised ${checked}`)
})

// ---- L4 joined age+ensemble and college forms ----
test('L4 joined age+ensemble and college forms match spaced', () => {
  const cases: Array<[string, string]> = [
    ['trinitytigersu12band', 'the school Tigers U12 Band'],
    ['holycrosstigersunder12band', 'the school Tigers Under 12 Band'],
    ['stmarymackillopcollegetigers', 'the school Tigers'],
    ['St Mary MacKillop College Tigers', 'the school Tigers'],
    ['Holy Cross College Tigers U12', 'the school Tigers U12'],
    ['holycrosscollegetigersu12', 'the school Tigers U12'],
    ['trinitycollegetigers', 'the school Tigers'],
    ['queenofpeacecollegetigersu12', 'the school Tigers U12'],
  ]
  for (const [name, shown] of cases) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
  }
  // Joined ensemble without age stays public like spaced,
  // shown as supplied (a genuine public name).
  assert.equal(isSchoolTeamOrganiser('holycrosstigersband'), false, 'joined ensemble public')
  assert.equal(schoolContentTreatment({ organiserName: 'holycrosstigersband' }), false, 'joined ensemble no treatment')
  assert.equal(publicOrganiserName('holycrosstigersband'), 'holycrosstigersband')
})

// ---- L2 prefilter stem-prefix + featured SQL-hidden parity ----
test('L2 prefilter never hides JS-live, stem-prefix included', () => {
  for (const status of ['CANCELLATIONS', 'CANCELLEDNESS', 'canceledout',
    'SCHEDULED', 'NOT_CANCELLED', 'uncancelled', 'FINAL_CALL', 'CLINICAL']) {
    assert.equal(isCancelledStatus(status), false, `JS live ${status}`)
    assert.equal(prefilterPasses(status), true, `prefilter passes ${status}`)
  }
  for (const status of ['CANCELLED', 'CANCELED', 'CANCELLATION',
    'CANCELLED_BY_ORGANISER', 'cancelled-weather', 'CANCELLED!']) {
    assert.equal(isCancelledStatus(status), true, `JS cancelled ${status}`)
    assert.equal(prefilterPasses(status), false, `prefilter excludes ${status}`)
  }
})

test('L2 featured judgement aligns with the SQL-hidden set', () => {
  // JS-live but SQL-hidden: board/stats/SEO hold these, and
  // featured now holds them in JS instead of surfacing them.
  for (const status of ['CLINICAL', 'CANAL_LOCK', 'FINAL   CALL',
    'NOT   CANCELLED', 'CANCELLATIONS', 'CANCELLEDNESS', 'canceledout']) {
    assert.equal(isCancelledStatus(status), false, `JS not cancelled ${status}`)
    assert.equal(sqlVisible(status), false, `SQL hides ${status}`)
    assert.equal(isStatusSqlHidden(status), true, `JS SQL-hidden ${status}`)
    assert.equal(featuredRowLive({ title: 'Gig', status }), false, `featured holds ${status}`)
  }
  // Rescued plausible-live and ordinary statuses stay live
  // on every surface, featured included.
  for (const status of ['FINAL_CALL', 'FINAL  CALL', 'LAST_CHANCE',
    'NOT_CANCELLED', 'uncancelled', 'SCHEDULED', 'POSTPONED',
    'SOLD_OUT', 'ON_SALE', 'RESCHEDULED']) {
    assert.equal(sqlVisible(status), true, `SQL shows ${status}`)
    assert.equal(isStatusSqlHidden(status), false, `not SQL-hidden ${status}`)
    assert.equal(featuredRowLive({ title: 'Gig', status }), true, `featured shows ${status}`)
  }
  // isStatusSqlHidden is the SQL arm's exact complement on
  // the corpus, cancelled spellings included.
  for (const status of ['CANCELLED', 'CANCELLED_BY_ORGANISER',
    'CANNOT_CANCELLED', 'CLINICAL_TRIAL', 'LOCAL_ANNOUNCEMENT',
    'CANCER_AWARENESS_WALK', 'ＦＩＮＡＬ＿ＣＡＬＬ', '']) {
    assert.equal(isStatusSqlHidden(status), !sqlVisible(status),
      `SQL-hidden complement ${JSON.stringify(status)}`)
  }
})

// ---- L1/P2 featuredPool refill, dedupe, bound (behavioural) ----
type Row = { id: string; title: string; status: string }
const liveRow = (id: string): Row => ({ id, title: 'Gig', status: 'SCHEDULED' })
const deadRow = (id: string): Row => ({ id, title: 'Gig', status: 'CANCELLED_BY_ORGANISER' })
const paged = (rows: Row[], calls: Array<[number, number]> = []) =>
  async (skip: number, take: number) => {
    calls.push([skip, take])
    return rows.slice(skip, skip + take)
  }

test('L1 featuredPool refills past JS-dead crowding to exact take', async () => {
  const rows = [
    ...Array.from({ length: 100 }, (_, i) => deadRow(`d${i}`)),
    ...Array.from({ length: 80 }, (_, i) => liveRow(`l${i}`)),
  ]
  const calls: Array<[number, number]> = []
  const kept = await featuredPool(paged(rows, calls), 60, featuredRowLive, 'test')
  assert.equal(kept.length, 60, 'exact take after refill')
  assert.equal(kept[0].id, 'l0', 'order preserved')
  assert.ok(calls.length > 1, 'refill pages fetched')
})

test('L1 featuredPool bound: serves short past 4 pages, dedupes ids', async () => {
  const rows = Array.from({ length: 400 }, (_, i) => deadRow(`d${i}`))
  const calls: Array<[number, number]> = []
  const kept = await featuredPool(paged(rows, calls), 60, featuredRowLive, 'test')
  assert.equal(kept.length, 0, 'all-dead pool serves short')
  assert.equal(calls.length, 4, 'bounded at 4 pages')
  const scanned = calls.reduce((sum, [, take]) => sum + take, 0)
  assert.ok(scanned <= 4 * (60 + 16), `scan bound stated: ${scanned} <= 304`)
  // Duplicate ids across pages consume one slot.
  const dup = [liveRow('a'), liveRow('a'), liveRow('b'), liveRow('c')]
  const deduped = await featuredPool(paged(dup), 3, featuredRowLive, 'test')
  assert.deepEqual(deduped.map((r) => r.id), ['a', 'b', 'c'], 'pool dedupes by id')
  assert.deepEqual(dedupeById(dup).map((r) => r.id), ['a', 'b', 'c'], 'dedupeById first wins')
})

test('L1 promotions refill: dead sponsored head cannot starve cap', async () => {
  type Promo = { id: string; event: Row }
  const promos: Promo[] = [
    ...Array.from({ length: 100 }, (_, i) => ({ id: `p${i}`, event: deadRow(`e${i}`) })),
    ...Array.from({ length: 320 }, (_, i) => ({ id: `q${i}`, event: liveRow(`f${i}`) })),
  ]
  const kept = await featuredPool(
    async (skip, take) => promos.slice(skip, skip + take),
    300, (p) => featuredRowLive(p.event), 'promotions')
  assert.equal(kept.length, 300, 'promo cap filled past 100 dead')
})

test('L1 boosts refill: public/SQL-hidden/cap filtering with refill', async () => {
  type Boost = { id: string; impressionCap: number; event: Row & { duplicateOfId: null } }
  const mk = (id: string, status: string, cap = 100): Boost => ({
    id, impressionCap: cap,
    event: { id: `e-${id}`, title: 'Gig', status, duplicateOfId: null },
  })
  const boosts: Boost[] = [
    ...Array.from({ length: 30 }, (_, i) => mk(`dead${i}`, 'CANCELLED_BY_ORGANISER')),
    ...Array.from({ length: 20 }, (_, i) => mk(`clinical${i}`, 'CLINICAL')),
    ...Array.from({ length: 20 }, (_, i) => mk(`capped${i}`, 'SCHEDULED', 5)),
    ...Array.from({ length: 50 }, (_, i) => mk(`live${i}`, 'SCHEDULED')),
  ]
  const totals = new Map(boosts.map((b) => [b.id, b.id.startsWith('capped') ? 5 : 0]))
  const kept = await featuredPool(
    async (skip, take) => boosts.slice(skip, skip + take),
    40, (row) => filterPublicEventRows([row.event]).length > 0
      && !isStatusSqlHidden(row.event.status)
      && (totals.get(row.id) ?? 0) < row.impressionCap, 'boosts')
  assert.equal(kept.length, 40, 'boost cap filled past 70 dead/capped')
  assert.ok(kept.every((b) => b.id.startsWith('live')), 'only live uncapped boosts kept')
  // The store wires this exact shape (supplementary pin).
  const store = read('./sponsorship-store.ts')
  assert.match(store, /featuredPool\(/, 'featuredBoosts refills via featuredPool')
  assert.match(store, /isStatusSqlHidden\(row\.event\.status\)/, 'boosts SQL-hidden judgement')
})

test('L1 orders carry unique id tiebreakers; pools dedupe', () => {
  const route = read('../app/api/featured/route.ts')
  assert.match(route, /crowdOrder = \[[\s\S]*?\{ id: 'asc' as const \},\n\]/, 'crowdOrder id tiebreaker')
  assert.match(route, /orderBy: \[\{ date: 'asc' \}, \{ time: 'asc' \}, \{ id: 'asc' \}\]/, 'image order id tiebreaker')
  assert.match(route, /dedupeById\(todayRows\)/, 'today pool deduped')
  assert.match(route, /dedupeById\(weekRows\)/, 'week pool deduped')
  assert.match(route, /dedupeById\(imageRows/, 'image pool deduped')
  assert.match(route, /bounded equivalence/, 'identity claim corrected to bounded equivalence')
  assert.ok(!route.includes('composition is exactly'), 'no identity claim remains')
})

// ---- P2 parallel sponsored loading (behavioural) ----
test('P2 promotions and boosts load in parallel; boosts degrade', async () => {
  const started: string[] = []
  let releasePromos!: (v: string) => void
  let releaseBoosts!: (v: string[]) => void
  const pending = loadSponsoredPools(
    () => { started.push('promos'); return new Promise<string>((r) => { releasePromos = r }) },
    () => { started.push('boosts'); return new Promise<string[]>((r) => { releaseBoosts = r }) },
  )
  // Both fetches started before either resolved.
  assert.deepEqual(started, ['promos', 'boosts'], 'parallel start')
  releaseBoosts(['b'])
  releasePromos('p')
  assert.deepEqual(await pending, ['p', ['b']], 'both results')
  const degraded = await loadSponsoredPools(
    async () => 'p',
    async () => { throw new Error('boosts down') },
  )
  assert.deepEqual(degraded, ['p', []], 'boosts failure degrades to empty')
})

// ---- L3/P2 last-good stale serve (behavioural) ----
test('L3 stale serve: age bound, eviction, impression accounting', async () => {
  const store = new LastGoodStore<FeaturedBody>(30 * 60_000, 2)
  const body: FeaturedBody = { items: [{ id: 'e1', campaignId: 'c1' }, { id: 'e2' }] }
  const recorded: string[][] = []
  const recordImpressions = async (ids: string[]) => { recorded.push(ids) }
  const t0 = 1_000_000
  const fresh = await serveFeatured({
    load: async () => body, store, key: 'Sydney|2027-01-01',
    recordImpressions, now: t0,
  })
  assert.equal(fresh.stale, false, 'fresh serve')
  assert.deepEqual(recorded, [['c1']], 'fresh impressions recorded')
  // Fill fails 10 minutes later: stale within bound, and
  // its impressions record toward the cap exactly as fresh.
  const stale = await serveFeatured({
    load: async () => { throw new Error('fill down') }, store,
    key: 'Sydney|2027-01-01', recordImpressions, now: t0 + 10 * 60_000,
  })
  assert.equal(stale.stale, true, 'stale serve within age bound')
  assert.equal(stale.body, body, 'last-good body served')
  assert.deepEqual(recorded, [['c1'], ['c1']], 'stale impressions recorded (no cap bypass)')
  // Fill still failing past the 30-minute bound: evicted,
  // honest failure, no morning body all day.
  await assert.rejects(serveFeatured({
    load: async () => { throw new Error('fill down') }, store,
    key: 'Sydney|2027-01-01', recordImpressions, now: t0 + 31 * 60_000,
  }), /fill down/, 'past age bound rethrows')
  assert.equal(store.get('Sydney|2027-01-01', t0 + 31 * 60_000), null, 'expired entry evicted')
  // Entry cap evicts oldest.
  store.set('a', body, t0)
  store.set('b', body, t0 + 1)
  store.set('c', body, t0 + 2)
  assert.equal(store.get('a', t0 + 3), null, 'oldest evicted at entry cap')
  assert.ok(store.get('c', t0 + 3), 'newest kept')
  // Route serves stale no-store, fresh public-cacheable.
  const route = read('../app/api/featured/route.ts')
  assert.match(route, /stale\s*\n?\s*\? \{ 'cache-control': 'no-store' \}/, 'stale no-store headers')
  assert.match(route, /publicCacheHeaders\(PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS\)/, 'fresh public headers kept')
})

// ---- Cache keys bumped with the judgement change ----
test('judgement cache keys bumped this slice (RED 802)', () => {
  assert.match(read('../app/api/featured/route.ts'), /'featured-v33'/, 'featured key')
  assert.match(read('./board-feed.ts'), /'board-events-v37'/, 'board key')
  assert.match(read('../app/api/events/stats/route.ts'), /'event-stats-v20'/, 'stats key')
})
