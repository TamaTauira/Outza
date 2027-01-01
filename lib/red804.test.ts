import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  HELD_BACK_TITLE_ARMS, PUBLIC_EVENT_AND, SCHOOL_TEAM_NAMES,
  isSchoolEnsembleOrganiser, isSchoolTeamOrganiser, publicAddressMatch,
  publicDescriptionMatch, publicOrganiserName, publicSearchWords,
  publicVenueMatch, redactSchoolNames, schoolContentTreatment, titleHeldBack,
} from './community-shared'
import {
  CHEAP_NOT_CANCELLED_PREFILTER, NOT_CANCELLED_STATUS_WHERE_ARMS,
} from './status-judgement'
import {
  partnerListWhere, partnerScopeWhere, parsePartnerFilters, titleHeldBackWhere,
} from './partner-scope'
import { venueSearchWhere } from './venue-access'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const titleCase = (v: string) => v.split(' ').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')

// ---- M1 LIKE escaping on the held-back title arms ----
// Prisma compiles startsWith/contains/endsWith to LIKE/ILIKE
// with the value as a pattern; literal %, _ and \ must be
// caller-escaped. This simulation implements Postgres LIKE
// semantics (_ any one char, % any run, \ escapes the next
// char) plus literal case-insensitive equality for
// equals/in. Real Postgres execution is NOT TESTED (no DB
// access in the fix flow) — the escaped values are pinned.
const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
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

function evalTitleWhere(where: unknown, title: string): boolean {
  if (Array.isArray(where)) return where.every((arm) => evalTitleWhere(arm, title))
  if (!where || typeof where !== 'object') return true
  const w = where as Record<string, unknown>
  if (Array.isArray(w.OR)) return w.OR.some((arm) => evalTitleWhere(arm, title))
  if (Array.isArray(w.AND)) return w.AND.every((arm) => evalTitleWhere(arm, title))
  if (w.NOT) return !evalTitleWhere(w.NOT, title)
  if (w.title && typeof w.title === 'object') {
    const cond = w.title as Record<string, unknown>
    if (typeof cond.contains === 'string') return likeMatches(`%${cond.contains}%`, title)
    if (typeof cond.startsWith === 'string') return likeMatches(`${cond.startsWith}%`, title)
    if (typeof cond.endsWith === 'string') return likeMatches(`%${cond.endsWith}`, title)
    if (typeof cond.equals === 'string') return title.toLowerCase() === cond.equals.toLowerCase()
  }
  return true
}

const sqlHeldBack = (title: string) => !evalTitleWhere({ NOT: { OR: HELD_BACK_TITLE_ARMS } }, title)

test('M1 JS-live titles are not SQL-held under Postgres LIKE', () => {
  const live = [
    'Testing Workshop', 'Testament Live', 'Testa', '[QAGOMA] After Dark',
    'PrivateXevent Party', 'TestXtest', 'SchoolXformal Ball',
    'InviteXonly Night', 'Privateevent Party', 'QA Testing Workshop',
    'The Greatest Event of the Year', 'Crash Test Dummies Live',
  ]
  for (const title of live) {
    assert.equal(titleHeldBack(title), false, `${title} JS live`)
    assert.equal(sqlHeldBack(title), false, `${title} not SQL-held`)
  }
})

test('M1 intended held spellings still SQL-held, underscore/backslash literal', () => {
  const held = [
    'Test Gig', 'Test_Gig', 'test_test', 'qa_test_gig', '[qa_gig]',
    '[test_gig]', 'QA Test — Gig', 'Private Event Party',
    'Private_event Party', 'Private\\event Party', 'School Formal',
    'school_formal', 'invite_only', 'Private Party', 'Test',
  ]
  for (const title of held) {
    assert.equal(sqlHeldBack(title), true, `${JSON.stringify(title)} SQL-held`)
    assert.equal(titleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
  }
})

test('M1 census: no generated LIKE value carries an unescaped wildcard', () => {
  const likeValues: string[] = []
  const collect = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if ((k === 'contains' || k === 'startsWith' || k === 'endsWith') && typeof v === 'string') {
        likeValues.push(v)
      } else collect(v)
    }
  }
  // Every judgement surface that generates LIKE arms:
  // held-back titles (291 arms), the public AND that embeds
  // them, cancelled-status arms, the cheap prefilter, the
  // partner held-back/vendor arms, partner scope host
  // needles and partner search words (wildcard input),
  // venue search (wildcard input), and the likeSafe public
  // matchers (wildcard input stripped, never a pattern).
  collect({ NOT: { OR: HELD_BACK_TITLE_ARMS } })
  collect(PUBLIC_EVENT_AND)
  collect(NOT_CANCELLED_STATUS_WHERE_ARMS)
  collect(CHEAP_NOT_CANCELLED_PREFILTER)
  collect(titleHeldBackWhere())
  collect(partnerScopeWhere([{ sourceKey: 'x', hostPatterns: ['a_b.example.com'] }]))
  collect(partnerListWhere(
    [{ sourceKey: 'x', hostPatterns: [] }],
    parsePartnerFilters({ q: 'a_b 100% back\\slash' })))
  collect(venueSearchWhere('a_b 100%'))
  collect(publicAddressMatch('a_b 100% \\'))
  collect(publicVenueMatch('a_b 100% \\'))
  collect(publicDescriptionMatch('a_b 100% \\'))
  assert.ok(likeValues.length > 800, `LIKE arms collected ${likeValues.length}`)
  for (const value of likeValues) {
    assert.ok(!/(?<!\\)[%_]/.test(value), `unescaped wildcard in ${JSON.stringify(value)}`)
    assert.ok(!/(?<!\\)\\(?![%_\\])/.test(value), `stray escape in ${JSON.stringify(value)}`)
  }
  // Board search words are [a-z0-9] by construction.
  for (const word of publicSearchWords('a_b 100% back\\slash café')) {
    assert.match(word, /^[a-z0-9]+$/, `search word ${word} wildcard-free`)
  }
  // Source pin: the held-back arm generator and the partner
  // vendor generator route through escapeLikePattern, so a
  // future separator cannot reintroduce a raw wildcard.
  const shared = read('./community-shared.ts')
  const arms = shared.slice(shared.indexOf('const HELD_BACK_TITLE_ARMS'),
    shared.indexOf('export const HELD_BACK_TITLE_NOT'))
  for (const line of arms.split('\n')) {
    if (/(startsWith|contains):/.test(line)) {
      assert.ok(line.includes('escapeLikePattern('), `arm escaped: ${line.trim()}`)
    }
  }
})

// ---- L1 age-grade plural after an ensemble noun ----
test('L1 U12s/U14s after ensemble noun judge, spaced and joined', () => {
  const cases: Array<[string, string]> = [
    ['Queen of Peace College Tigers Band U12s', 'the school Tigers Band U12s'],
    ['Trinity Tigers Band U12s', 'the school Tigers Band U12s'],
    ['Holy Cross Tigers Choir U14s', 'the school Tigers Choir U14s'],
    ['Our Lady Help of Christians Tigers Band U12s', 'the school Tigers Band U12s'],
    ['trinitytigersu12sband', 'the school Tigers U12s Band'],
    ['trinitytigersbandu12s', 'the school Tigers Band U12s'],
    ['Trinity Tigers Band U-12', 'the school Tigers Band U-12'],
    ['Trinity Tigers Band Under 12s', 'the school Tigers Band Under 12s'],
    ['Trinity Tigers Band 12s', 'the school Tigers Band 12s'],
    ['Trinity Tigers Band (U12)', 'the school Tigers Band (U12)'],
  ]
  for (const [name, shown] of cases) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(isSchoolEnsembleOrganiser(name), false, `${name} age wins over ensemble`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
  }
  // The plain ensemble stays public whole.
  for (const name of ['Trinity Tigers Band', 'trinitytigersband',
    'Queen of Peace College Tigers Band']) {
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} public ensemble`)
    assert.equal(schoolContentTreatment({ organiserName: name }), false, `${name} no treatment`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
  }
})

// ---- L2 Mary Queen of Peace bare head + joined double tails ----
test('L2 Mary Queen of Peace judges exactly as the other bare heads', () => {
  assert.equal(isSchoolTeamOrganiser('Mary Queen of Peace Tigers U12'), true, 'named case judges')
  assert.equal(schoolContentTreatment({ organiserName: 'Mary Queen of Peace Tigers U12' }), true,
    'named case treatment')
  assert.equal(publicOrganiserName('Mary Queen of Peace Tigers U12'), 'the school Tigers U12',
    'named case generalises')
  assert.equal(schoolContentTreatment({ organiserName: 'Mary Queen of Peace' }), true, 'bare site')
  assert.equal(schoolContentTreatment({ venueName: 'Mary Queen of Peace' }), true, 'bare venue')
  assert.equal(publicOrganiserName('Mary Queen of Peace'), 'the school', 'bare generalises')
  assert.equal(schoolContentTreatment({ organiserName: 'Mary Queen of Peace Church' }), false,
    'Church public')
  assert.equal(publicOrganiserName('Mary Queen of Peace Church'), 'Mary Queen of Peace Church',
    'Church unchanged')
  assert.equal(redactSchoolNames('Mary Queen of Peace Church'), 'Mary Queen of Peace Church',
    'Church unredacted')
  assert.equal(schoolContentTreatment({ title: 'Mary Queen of Peace Fete' }), true, 'Fete title')
  assert.equal(redactSchoolNames('Mary Queen of Peace Fete'), 'the school Fete', 'Fete redacts')
})

test('L2 parity: Mary Queen of Peace x team x suffix/ensemble/joined', () => {
  const institution = 'Mary Queen of Peace'
  const joinedHead = institution.replace(/ /g, '').toLowerCase()
  let checked = 0
  for (const team of new Set(SCHOOL_TEAM_NAMES)) {
    const base = `${institution} ${titleCase(team)}`
    for (const suffix of ['', ' U12', ' U12s', ' Presents', ' Bar', ' U12 Band', ' Band U12', ' Band U12s']) {
      const name = `${base}${suffix}`
      assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
      assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
      assert.equal(publicOrganiserName(name), `the school ${titleCase(team)}${suffix}`,
        `${name} generalises exactly`)
      checked++
    }
    for (const mid of ['College', 'School']) {
      const judged = `${institution} ${mid} ${titleCase(team)} U12`
      assert.equal(isSchoolTeamOrganiser(judged), true, `${judged} judges`)
      assert.equal(publicOrganiserName(judged), `the school ${titleCase(team)} U12`,
        `${judged} generalises exactly`)
      const ensemble = `${institution} ${mid} ${titleCase(team)} Band`
      assert.equal(isSchoolTeamOrganiser(ensemble), false, `${ensemble} public ensemble`)
      assert.equal(schoolContentTreatment({ organiserName: ensemble }), false,
        `${ensemble} no treatment`)
      assert.equal(publicOrganiserName(ensemble), ensemble, `${ensemble} unchanged`)
      checked += 2
    }
    assert.equal(isSchoolTeamOrganiser(`${base} Band`), false, `${base} Band public ensemble`)
    assert.equal(publicOrganiserName(`${base} Band`), `${base} Band`, `${base} Band unchanged`)
    const joinedAge = `${joinedHead}${team}u12`
    assert.equal(isSchoolTeamOrganiser(joinedAge), true, `${joinedAge} judges`)
    assert.equal(publicOrganiserName(joinedAge), `the school ${titleCase(team)} U12`,
      `${joinedAge} generalises exactly`)
    const joinedEnsemble = `${joinedHead}${team}band`
    assert.equal(isSchoolTeamOrganiser(joinedEnsemble), false, `${joinedEnsemble} public ensemble`)
    assert.equal(publicOrganiserName(joinedEnsemble), joinedEnsemble, `${joinedEnsemble} unchanged`)
    checked += 3
  }
  assert.ok(checked > 400, `parity corpus exercised ${checked}`)
})

test('L2 joined double tails match spaced', () => {
  const cases: Array<[string, string]> = [
    ['trinitytigersu12bandu12', 'the school Tigers U12 Band U12'],
    ['trinitytigersbandu12live', 'the school Tigers Band U12 Live'],
    ['trinitytigersu12live', 'the school Tigers U12 Live'],
    ['maryqueenofpeacetigersu12bandu12', 'the school Tigers U12 Band U12'],
    ['ourladyqueenofpeacetigersbandu12live', 'the school Tigers Band U12 Live'],
  ]
  for (const [name, shown] of cases) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
  }
  assert.equal(isSchoolTeamOrganiser('Trinity Tigers U12 Band U12'), true, 'spaced double tail judges')
  assert.equal(isSchoolTeamOrganiser('Trinity Tigers Band U12 Live'), true, 'spaced ensemble+age+live judges')
})

// ---- Cache keys bumped with the judgement change ----
test('judgement cache keys bumped this slice (RED 804)', () => {
  assert.match(read('../app/api/featured/route.ts'), /'featured-v33'/, 'featured key')
  assert.match(read('./board-feed.ts'), /'board-events-v37'/, 'board key')
  assert.match(read('../app/api/events/stats/route.ts'), /'event-stats-v20'/, 'stats key')
  assert.match(read('./event-detail.ts'), /'event-core-v40'/, 'event core key')
  const seo = read('./seo-server.ts')
  for (const key of ['landing-data-v19', 'topic-total-v16', 'city-suburbs-v17',
    'city-suburb-totals-v17', 'guide-model-v20']) {
    assert.ok(seo.includes(`'${key}'`), `seo key ${key}`)
  }
})
