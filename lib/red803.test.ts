import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  SCHOOL_TEAM_NAMES, isSchoolEnsembleOrganiser, isSchoolTeamOrganiser,
  publicOrganiserName, redactSchoolNames, schoolContentTreatment,
} from './community-shared'
import {
  CHEAP_NOT_CANCELLED_PREFILTER, NOT_CANCELLED_STATUS_WHERE_ARMS,
  escapeLikePattern, isCancelledStatus, isStatusSqlHidden,
} from './status-judgement'
import { featuredPool, featuredRowLive } from './featured-pool'
import { TIER_RANK, type Tier } from './tiers'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const titleCase = (v: string) => v.split(' ').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')

// ---- M1 bare Help of Christians / Star of the Sea ----
test('M1 named RED 803 bare forms judge, treat and generalise', () => {
  const cases: Array<[string, string]> = [
    ['Help of Christians Tigers U12', 'the school Tigers U12'],
    ['Star of the Sea Tigers U12', 'the school Tigers U12'],
    ['Mary Help of Christians Tigers U12', 'the school Tigers U12'],
    ['Mary Star of the Sea Tigers U12', 'the school Tigers U12'],
    ['helpofchristianstigersu12', 'the school Tigers U12'],
    ['staroftheseatigersu12', 'the school Tigers U12'],
    ['maryhelpofchristianstigersu12', 'the school Tigers U12'],
  ]
  for (const [name, shown] of cases) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
  }
  for (const bare of ['Help of Christians', 'Star of the Sea',
    'Mary Help of Christians', 'Mary Star of the Sea']) {
    assert.equal(schoolContentTreatment({ organiserName: bare }), true, `${bare} bare site`)
    assert.equal(schoolContentTreatment({ venueName: bare }), true, `${bare} bare venue`)
    assert.equal(publicOrganiserName(bare), 'the school', `${bare} generalises`)
    // Church form stays a public place, whole.
    assert.equal(schoolContentTreatment({ organiserName: `${bare} Church` }), false, `${bare} Church public`)
    assert.equal(publicOrganiserName(`${bare} Church`), `${bare} Church`, `${bare} Church unchanged`)
    assert.equal(redactSchoolNames(`${bare} Church`), `${bare} Church`, `${bare} Church unredacted`)
    // Fete shape judges in title and venue, redacts exactly.
    assert.equal(schoolContentTreatment({ title: `${bare} Fete` }), true, `${bare} Fete title`)
    assert.equal(schoolContentTreatment({ venueName: `${bare} Fete` }), true, `${bare} Fete venue`)
    assert.equal(redactSchoolNames(`${bare} Fete`), 'the school Fete', `${bare} Fete redacts`)
  }
})

test('M1 parity: bare heads x team x suffix/ensemble/joined/fete', () => {
  const institutions = [
    'Help of Christians', 'Star of the Sea',
    'Mary Help of Christians', 'Mary Star of the Sea',
    'Queen of Peace',
  ]
  let checked = 0
  for (const institution of institutions) {
    const joinedHead = institution.replace(/ /g, '').toLowerCase()
    for (const team of new Set(SCHOOL_TEAM_NAMES)) {
      const base = `${institution} ${titleCase(team)}`
      for (const suffix of ['', ' U12', ' Presents', ' Bar', ' U12 Band', ' Band U12']) {
        const name = `${base}${suffix}`
        assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
        assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
        assert.equal(publicOrganiserName(name), `the school ${titleCase(team)}${suffix}`,
          `${name} generalises exactly`)
        checked++
      }
      // College/school suffix between head and team judges;
      // with an ensemble tail it stays public whole (L1).
      for (const mid of ['College', 'School']) {
        const judged = `${institution} ${mid} ${titleCase(team)} U12`
        assert.equal(isSchoolTeamOrganiser(judged), true, `${judged} judges`)
        assert.equal(publicOrganiserName(judged), `the school ${titleCase(team)} U12`,
          `${judged} generalises exactly`)
        const ensemble = `${institution} ${mid} ${titleCase(team)} Band`
        assert.equal(isSchoolTeamOrganiser(ensemble), false, `${ensemble} public ensemble`)
        assert.equal(schoolContentTreatment({ organiserName: ensemble }), false, `${ensemble} no treatment`)
        assert.equal(publicOrganiserName(ensemble), ensemble, `${ensemble} unchanged`)
        checked += 2
      }
      assert.equal(isSchoolTeamOrganiser(`${base} Band`), false, `${base} Band public ensemble`)
      assert.equal(schoolContentTreatment({ organiserName: `${base} Band` }), false, `${base} Band no treatment`)
      assert.equal(publicOrganiserName(`${base} Band`), `${base} Band`, `${base} Band unchanged`)
      checked++
      // Joined forms at spaced parity, ensemble+age both orders.
      const joinedAge = `${joinedHead}${team}u12`
      assert.equal(isSchoolTeamOrganiser(joinedAge), true, `${joinedAge} judges`)
      assert.equal(publicOrganiserName(joinedAge), `the school ${titleCase(team)} U12`,
        `${joinedAge} generalises exactly`)
      const joinedEnsembleAge = `${joinedHead}${team}bandu12`
      assert.equal(isSchoolTeamOrganiser(joinedEnsembleAge), true, `${joinedEnsembleAge} judges`)
      assert.equal(publicOrganiserName(joinedEnsembleAge), `the school ${titleCase(team)} Band U12`,
        `${joinedEnsembleAge} generalises exactly`)
      const joinedEnsemble = `${joinedHead}${team}band`
      assert.equal(isSchoolTeamOrganiser(joinedEnsemble), false, `${joinedEnsemble} public ensemble`)
      assert.equal(schoolContentTreatment({ organiserName: joinedEnsemble }), false,
        `${joinedEnsemble} no treatment`)
      assert.equal(publicOrganiserName(joinedEnsemble), joinedEnsemble, `${joinedEnsemble} unchanged`)
      checked += 3
    }
  }
  assert.ok(checked > 1_700, `parity corpus exercised ${checked}`)
})

// ---- L1 college/school-suffix ensemble consistency ----
test('L1 suffix ensembles public whole for every institution form; age wins', () => {
  const ensembles = [
    'Queen of Peace College Tigers Band', 'Holy Cross College Tigers Band',
    'St Mary MacKillop College Tigers Band', 'Queen of Peace School Tigers Band',
    'Our Lady Help of Christians College Tigers Band',
    'Our Lady Star of the Sea College Tigers Band',
    'stmarymackillopcollegetigersband', 'holycrosscollegetigersband',
    'Trinity College Tigers Choir', 'St Joseph College Hawks Theatre Company',
  ]
  for (const name of ensembles) {
    assert.equal(isSchoolEnsembleOrganiser(name), true, `${name} ensemble shape`)
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} not school team`)
    assert.equal(schoolContentTreatment({ organiserName: name }), false, `${name} no treatment`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
  }
  // Age-grade still wins over the ensemble exemption,
  // suffix or not, either order.
  for (const [name, shown] of [
    ['Queen of Peace College Tigers Band U12', 'the school Tigers Band U12'],
    ['Holy Cross College Tigers U12 Band', 'the school Tigers U12 Band'],
    ['St Mary MacKillop College Tigers Band Under 12', 'the school Tigers Band Under 12'],
  ] as Array<[string, string]>) {
    assert.equal(isSchoolEnsembleOrganiser(name), false, `${name} age wins`)
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
  }
  // The exemption is organiser-context: a college venue
  // still judges as a site on its own field.
  assert.equal(schoolContentTreatment({ venueName: 'Queen of Peace College' }), true,
    'college venue still a site')
})

// ---- L2 joined ensemble-before-age ----
test('L2 joined ensemble+age both orders match spaced', () => {
  const cases: Array<[string, string]> = [
    ['trinitytigersbandu12', 'the school Tigers Band U12'],
    ['holycrosstigersbandunder12', 'the school Tigers Band Under 12'],
    ['trinitytigerschoiru12', 'the school Tigers Choir U12'],
    ['queenofpeacetigersbandu12', 'the school Tigers Band U12'],
    ['ourladyhelpofchristianstigersbandu12', 'the school Tigers Band U12'],
    ['trinitytigersu12sband', 'the school Tigers U12s Band'],
    ['trinitytigersbandunder12s', 'the school Tigers Band Under 12s'],
    ['holycrosscollegetigersbandu12', 'the school Tigers Band U12'],
  ]
  for (const [name, shown] of cases) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
  }
  assert.equal(isSchoolTeamOrganiser('Trinity Tigers Band U12'), true, 'spaced ensemble+age judges')
  assert.equal(publicOrganiserName('Trinity Tigers Band U12'), 'the school Tigers Band U12',
    'spaced ensemble+age generalises')
})

// ---- L3 sponsored dedupe by event id inside refill ----
type Row = { id: string; title: string; status: string }
const liveRow = (id: string): Row => ({ id, title: 'Gig', status: 'SCHEDULED' })

test('L3 promotions: 400 duplicate-event rows cannot fill the 300 cap', async () => {
  type Promo = { id: string; tier: string; eventId: string; event: Row }
  const promos: Promo[] = [
    // One event, 400 promotions: first SILVER, a later GOLD
    // (best tier must win), one FRONTROW add-on (partition).
    { id: 'p0', tier: 'SILVER', eventId: 'dup', event: liveRow('dup') },
    ...Array.from({ length: 397 }, (_, i) => ({
      id: `p${i + 1}`, tier: 'SILVER', eventId: 'dup', event: liveRow('dup'),
    })),
    { id: 'p398', tier: 'GOLD', eventId: 'dup', event: liveRow('dup') },
    { id: 'p399', tier: 'FRONTROW', eventId: 'dup', event: liveRow('dup') },
    ...Array.from({ length: 320 }, (_, i) => ({
      id: `q${i}`, tier: 'SILVER', eventId: `f${i}`, event: liveRow(`f${i}`),
    })),
  ]
  const kept = await featuredPool(
    async (skip, take) => promos.slice(skip, skip + take),
    300, (p) => featuredRowLive(p.event), 'promotions', {
      keyOf: (p) => `${p.eventId}:${p.tier === 'FRONTROW' ? 'frontrow' : 'package'}`,
      better: (candidate, keptRow) => candidate.tier !== 'FRONTROW' && keptRow.tier !== 'FRONTROW'
        && TIER_RANK[candidate.tier as Tier] > TIER_RANK[keptRow.tier as Tier],
    })
  const uniqueEvents = new Set(kept.map((p) => p.eventId))
  assert.equal(kept.length, 300, 'cap filled with unique-event rows')
  assert.ok(uniqueEvents.size >= 299, `unique events ${uniqueEvents.size} (front-row partition shares one)`)
  assert.equal(kept.find((p) => p.eventId === 'dup' && p.tier !== 'FRONTROW')?.tier, 'GOLD',
    'best package tier kept for the duplicated event')
  assert.ok(kept.some((p) => p.tier === 'FRONTROW'), 'front-row add-on survives beside the package')
  // The store/route wire this exact keying (supplementary pin).
  const route = read('../app/api/featured/route.ts')
  assert.match(route, /keyOf: \(p\) => `\$\{p\.eventId\}:/, 'promotions key on event id')
  assert.ok(!route.includes('Every pool dedupes by id'), 'stale dedupe-by-id claim corrected')
})

test('L3 boosts: 400 duplicate-event campaigns cannot fill the 40 cap', async () => {
  type Boost = { id: string; impressionCap: number; event: Row }
  const boosts: Boost[] = [
    // First campaign for the duplicated event is
    // cap-exhausted; it must not block the live second one.
    { id: 'capped-first', impressionCap: 5, event: liveRow('dup') },
    ...Array.from({ length: 399 }, (_, i) => ({
      id: `c${i}`, impressionCap: 100, event: liveRow('dup'),
    })),
    ...Array.from({ length: 60 }, (_, i) => ({
      id: `live${i}`, impressionCap: 100, event: liveRow(`f${i}`),
    })),
  ]
  const totals = new Map<string, number>([['capped-first', 5]])
  const kept = await featuredPool(
    async (skip, take) => boosts.slice(skip, take + skip),
    40, (row) => featuredRowLive(row.event)
      && (totals.get(row.id) ?? 0) < row.impressionCap, 'boosts', {
      keyOf: (row) => row.event.id,
      maxPages: 10,
    })
  assert.equal(kept.length, 40, 'boost cap filled')
  assert.equal(new Set(kept.map((b) => b.event.id)).size, 40, '40 unique events')
  assert.ok(kept.some((b) => b.event.id === 'dup' && b.id !== 'capped-first'),
    'live duplicate-event campaign kept past the capped first')
  const store = read('./sponsorship-store.ts')
  assert.match(store, /keyOf: \(row\) => row\.event\.id/, 'boosts key on event id')
  assert.match(store, /maxPages: 10/, 'boosts page bound wired')
})

// ---- Prisma LIKE escaping: Postgres-semantics simulation ----
// Prisma v6 docs: startsWith/contains compile to LIKE/ILIKE
// with the value as a pattern; literal %, _ and \ must be
// caller-escaped. This simulation implements Postgres LIKE
// (_ any one char, % any run, \ escapes the next char) for
// contains/startsWith and literal case-insensitive equality
// for equals/in. Real Postgres execution is NOT TESTED (no
// DB access in the fix flow) — the escaped values are pinned.
function likeMatches(pattern: string, value: string): boolean {
  let re = '^'
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '\\' && i + 1 < pattern.length) { re += escapeRe(pattern[++i]); continue }
    if (ch === '%') { re += '[\\s\\S]*'; continue }
    if (ch === '_') { re += '[\\s\\S]'; continue }
    re += escapeRe(ch)
  }
  return new RegExp(`${re}$`, 'i').test(value)
}
const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function evalWhere(where: unknown, status: string): boolean {
  if (!where || typeof where !== 'object') return true
  const w = where as Record<string, unknown>
  if (Array.isArray(w.OR)) return w.OR.some((arm) => evalWhere(arm, status))
  if (Array.isArray(w.AND)) return w.AND.every((arm) => evalWhere(arm, status))
  if (w.NOT) return !evalWhere(w.NOT, status)
  if (w.status && typeof w.status === 'object') {
    const cond = w.status as Record<string, unknown>
    if (typeof cond.contains === 'string') return likeMatches(`%${cond.contains}%`, status)
    if (typeof cond.startsWith === 'string') return likeMatches(`${cond.startsWith}%`, status)
    if (typeof cond.equals === 'string') return status.toLowerCase() === cond.equals.toLowerCase()
    if (Array.isArray(cond.in)) {
      return cond.in.some((v) => String(v).toLowerCase() === status.toLowerCase())
    }
  }
  return true
}

test('LIKE escaping: prefilter/rescue arms literal under Postgres LIKE', () => {
  assert.equal(escapeLikePattern('cancelled_'), 'cancelled\\_')
  assert.equal(escapeLikePattern('cancelled\\'), 'cancelled\\\\')
  assert.equal(escapeLikePattern('100%'), '100\\%')
  // No unescaped wildcard rides any generated LIKE value.
  const likeValues: string[] = []
  const collect = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if ((k === 'contains' || k === 'startsWith') && typeof v === 'string') likeValues.push(v)
      else collect(v)
    }
  }
  collect(CHEAP_NOT_CANCELLED_PREFILTER)
  collect(NOT_CANCELLED_STATUS_WHERE_ARMS)
  assert.ok(likeValues.length > 100, `LIKE arms collected ${likeValues.length}`)
  for (const value of likeValues) {
    assert.ok(!/(?<!\\)[%_]/.test(value), `unescaped wildcard in ${JSON.stringify(value)}`)
    assert.ok(!/(?<!\\)\\(?![%_\\])/.test(value), `stray escape in ${JSON.stringify(value)}`)
  }
  const prefilterPasses = (status: string) => evalWhere(CHEAP_NOT_CANCELLED_PREFILTER, status)
  // Stem-prefix JS-live forms pass the prefilter in real
  // LIKE semantics too (the unescaped '_' arm hid them).
  for (const status of ['CANCELLATIONS', 'CANCELLEDNESS', 'canceledout', 'SCHEDULED']) {
    assert.equal(prefilterPasses(status), true, `prefilter passes ${status}`)
  }
  for (const status of ['CANCELLED', 'CANCELLED_BY_ORGANISER', 'cancelled-weather',
    'cancelled\\weather', 'CANCELLATION_PENDING']) {
    assert.equal(isCancelledStatus(status), true, `JS cancelled ${status}`)
    assert.equal(prefilterPasses(status), false, `prefilter excludes ${status}`)
  }
  // Rescue arm under LIKE semantics: negations/allowlist
  // visible, SQL-hidden set held, no wildcard rescue.
  const sqlVisible = (status: string) => evalWhere(NOT_CANCELLED_STATUS_WHERE_ARMS, status)
  for (const status of ['NOT_CANCELLED', 'not\\cancelled', 'FINAL_CALL', 'SCHEDULED']) {
    assert.equal(sqlVisible(status), true, `SQL shows ${status}`)
    assert.equal(isStatusSqlHidden(status), false, `not SQL-hidden ${status}`)
  }
  for (const status of ['CLINICAL', 'NOTXCANCELLED', 'FINALXCALL', 'CANCELLED']) {
    assert.equal(sqlVisible(status), false, `SQL hides ${status}`)
    assert.equal(isStatusSqlHidden(status), true, `SQL-hidden ${status}`)
  }
})

// ---- Cache keys bumped with the judgement change ----
test('judgement cache keys bumped this slice (RED 803)', () => {
  assert.match(read('../app/api/featured/route.ts'), /'featured-v33'/, 'featured key')
  assert.match(read('./board-feed.ts'), /'board-events-v37'/, 'board key')
  assert.match(read('../app/api/events/stats/route.ts'), /'event-stats-v20'/, 'stats key')
})
