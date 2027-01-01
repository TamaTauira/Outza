import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import {
  HELD_BACK_TITLE_ARMS, PUBLIC_EVENT_AND, isPublicEventRow,
  isSchoolEnsembleOrganiser, isSchoolTeamOrganiser, publicAddressMatch,
  publicDescriptionMatch, publicImageAllowed, publicOrganiserName,
  publicVenueMatch, redactCommunityPublic, redactSchoolNames,
  savedRowTombstoned, schoolContentTreatment, titleHeldBack,
} from './community-shared'
import { CHEAP_NOT_CANCELLED_PREFILTER, NOT_CANCELLED_STATUS_WHERE_ARMS, escapeLikePattern } from './status-judgement'
import {
  partnerListWhere, partnerScopeWhere, parsePartnerFilters,
  titleHeldBack as partnerTitleHeldBack, titleHeldBackWhere,
} from './partner-scope'
import { BRACKET_SEPARATORS, TITLE_TRIM_LEADS } from './title-judgement'
import { venueSearchWhere } from './venue-access'
import { boardWhere, type BoardArgs } from './board-feed'
import { askPublicVisibilityAnd, askTextWhere } from './ai-search-query'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// Postgres LIKE simulation (as red804): _ any one char, % any
// run, \ escapes the next char; equals is literal equality.
// Real Postgres execution is NOT TESTED (no DB access).
const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
function likeRegex(pattern: string): RegExp {
  let re = '^'
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '\\' && i + 1 < pattern.length) { re += escapeRe(pattern[++i]); continue }
    if (ch === '%') { re += '[\\s\\S]*'; continue }
    if (ch === '_') { re += '[\\s\\S]'; continue }
    re += escapeRe(ch)
  }
  return new RegExp(`${re}$`, 'i')
}
type TitleArm = (title: string) => boolean
function compileTitleArms(where: unknown): TitleArm[] {
  const arms: TitleArm[] = []
  const walk = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    const w = node as Record<string, unknown>
    if (w.title && typeof w.title === 'object') {
      const cond = w.title as Record<string, unknown>
      if (typeof cond.contains === 'string') {
        const re = likeRegex(`%${cond.contains}%`)
        arms.push((t) => re.test(t))
      } else if (typeof cond.startsWith === 'string') {
        const re = likeRegex(`${cond.startsWith}%`)
        arms.push((t) => re.test(t))
      } else if (typeof cond.endsWith === 'string') {
        const re = likeRegex(`%${cond.endsWith}`)
        arms.push((t) => re.test(t))
      } else if (typeof cond.equals === 'string') {
        const want = cond.equals.toLowerCase()
        arms.push((t) => t.toLowerCase() === want)
      }
      return
    }
    Object.values(w).forEach(walk)
  }
  walk(where)
  return arms
}
const communityArms = compileTitleArms({ NOT: { OR: HELD_BACK_TITLE_ARMS } })
const partnerArms = compileTitleArms(titleHeldBackWhere())
const sqlHeldBack = (title: string) => communityArms.some((arm) => arm(title))
const partnerSqlHeldBack = (title: string) => partnerArms.some((arm) => arm(title))

// ---- M1 bracket/model-pending JS<->SQL parity ----
test('M1 intended bracket markers held in both layers, every position/separator', () => {
  const held: string[] = [
    '[model pending] Gig', '[model unconfirmed] Gig', 'Gig [model pending]',
    '[qa. Gig', '[qa/Gig', '[qa(Gig', '[qa—Gig', '[testgig',
    '[qa]Gig', 'Gig[qa]', 'Gig [qa] Night', ' [qa] gig', '[test] Gig',
    'Gig [test] Night', '[test2] Gig', '[qagig]', '[modelpending] Gig',
    '[model-unconfirmed] Gig', '[model_pending] Gig', '[ qa] Gig',
    '［ｑａ］ Gig', '［ｔｅｓｔ］ Gig',
  ]
  for (const sep of BRACKET_SEPARATORS) {
    held.push(`[qa${sep}Gig`, `Gig [qa${sep}Night`, `[test${sep}Gig`, `Gig [test${sep}Night`)
  }
  for (const sep of [' ', '\t', '-', '_', '.', '|', '/', '\\', ':', ';', '\u00a0', '\u200b']) {
    held.push(`[model${sep}pending] Gig`, `Gig [model${sep}unconfirmed] Night`)
  }
  for (const title of held) {
    assert.equal(titleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
    assert.equal(sqlHeldBack(title), true, `${JSON.stringify(title)} SQL held`)
    assert.equal(isPublicEventRow({ title }), false, `${JSON.stringify(title)} not public row`)
    assert.equal(savedRowTombstoned({ title }), true, `${JSON.stringify(title)} saved tombstone`)
    assert.equal(publicImageAllowed({ title, imageUrl: 'https://example.com/x.jpg' }), false,
      `${JSON.stringify(title)} image door closed`)
  }
})

test('M1 genuine bracketed titles live in both layers', () => {
  const live = [
    '[Testing] Workshop', '[Testament] Live', '[Testa] Live',
    '[QAGOMA] After Dark', 'Gig [Testing] Night', '[Testimonial] Live',
    '[Qantas] Gala', 'Testing Workshop', 'Testament Live',
    '[App Testing] Workshop', 'Crash Test Dummies Live',
  ]
  for (const title of live) {
    assert.equal(titleHeldBack(title), false, `${title} JS live`)
    assert.equal(sqlHeldBack(title), false, `${title} SQL live`)
    assert.equal(isPublicEventRow({ title }), true, `${title} public row`)
    assert.equal(savedRowTombstoned({ title }), false, `${title} saved live`)
  }
})

test('M1 deterministic fuzz: no SQL-held/JS-live title in the bracket corpus', () => {
  const openers = ['[', 'Gig [', '[ ', 'Gig[', '']
  const cores = ['qa', 'test', 'testing', 'testament', 'testa', 'qagoma',
    'model pending', 'model unconfirmed', 'modelpending', 'app test',
    'private event', 'qa test', 'test test']
  const seps = [...BRACKET_SEPARATORS, 'a', 'ing', 'ment', 'x', '']
  const tails = ['Gig', '', '] Gig', ']']
  let checked = 0
  const dangerous: string[] = []
  for (const opener of openers) for (const core of cores) for (const sep of seps) for (const tail of tails) {
    const title = `${opener}${core}${sep}${tail}`
    checked++
    if (sqlHeldBack(title) && !titleHeldBack(title)) dangerous.push(title)
  }
  assert.ok(checked > 3000, `fuzz corpus exercised ${checked}`)
  assert.deepEqual(dangerous, [], 'SQL-held implies JS-held across the corpus')
})

// ---- L1 age-grade grammar ----
test('L1 division-letter grades judge/treat/generalise, decades and U2 stay public', () => {
  const judged: Array<[string, string]> = [
    ['Trinity Tigers Band U12A', 'the school Tigers Band U12A'],
    ['Trinity Tigers Band U12B', 'the school Tigers Band U12B'],
    ['Trinity Tigers Under12A', 'the school Tigers Under12A'],
    ['Trinity Tigers Under 12A', 'the school Tigers Under 12A'],
    ['Trinity Tigers 12A', 'the school Tigers 12A'],
    ['Trinity Tigers Division U12A', 'the school Tigers Division U12A'],
    ['trinitytigersu12a', 'the school Tigers U12A'],
    ['trinitytigersbandu12a', 'the school Tigers Band U12A'],
    ['maryqueenofpeacetigersu12a', 'the school Tigers U12A'],
    ['holycrosstigersbandu12a', 'the school Tigers Band U12A'],
    ['trinitytigersbandu12live2026', 'the school Tigers Band U12 Live2026'],
    ['trinitytigersu12live2026', 'the school Tigers U12 Live2026'],
    ['trinitytigersu12u14', 'the school Tigers U12 U14'],
    ['trinitytigersbandchoiru12', 'the school Tigers Band Choir U12'],
    ['trinitytigerschoirbandu12', 'the school Tigers Choir Band U12'],
    ['trinitytigersbandu12choiru14', 'the school Tigers Band U12 Choir U14'],
    ['trinitytigersu12div1', 'the school Tigers U12 Div 1'],
    ['trinitytigersu12division1', 'the school Tigers U12 Division 1'],
  ]
  for (const [name, shown] of judged) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(isSchoolEnsembleOrganiser(name), false, `${name} age wins over ensemble`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
    assert.equal(redactCommunityPublic({ organiserName: name, title: 'Gig' }).organiserName, null,
      `${name} organiser withheld in redaction`)
  }
  const publicEnsembles = [
    'Trinity Tigers Band 80s Night', 'Trinity Tigers Band 90s',
    'Trinity Tigers Choir 70s', 'Trinity Tigers Band U2 Tribute',
    'Trinity Tigers Band', 'trinitytigersband',
  ]
  for (const name of publicEnsembles) {
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} public ensemble`)
    assert.equal(schoolContentTreatment({ organiserName: name }), false, `${name} no treatment`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
    assert.equal(redactCommunityPublic({ organiserName: name, title: 'Gig' }).organiserName, name,
      `${name} organiser rides redaction`)
  }
})

// ---- L2 Mary analogues + generalisation separators ----
test('L2 St Mary heads and comma/colon separators judge/treat/generalise', () => {
  const judged: Array<[string, string]> = [
    ['St Mary Queen of Peace Tigers U12', 'the school Tigers U12'],
    ['St Mary Help of Christians Tigers U12', 'the school Tigers U12'],
    ['St Mary Star of the Sea Tigers U12', 'the school Tigers U12'],
    ['Saint Mary Queen of Peace Tigers U12', 'the school Tigers U12'],
    ['stmaryqueenofpeacetigersu12', 'the school Tigers U12'],
    ['Mary Queen of Peace, Tigers U12', 'the school Tigers U12'],
    ['Mary, Queen of Peace Tigers U12', 'the school Tigers U12'],
    ['Holy Cross, Tigers U12', 'the school Tigers U12'],
    ['Mary Queen of Peace: Tigers U12', 'the school Tigers U12'],
    ['Holy Cross: Tigers U12', 'the school Tigers U12'],
    ['Mary Queen of Peace; Tigers U12', 'the school Tigers U12'],
    ['Our Lady Mary Queen of Peace Tigers U12', 'the school Tigers U12'],
    ['Our Lady Mary Help of Christians Tigers U12', 'the school Tigers U12'],
    ['Our Lady Mary Star of the Sea Tigers U12', 'the school Tigers U12'],
    ['ourladymaryqueenofpeacetigersu12', 'the school Tigers U12'],
  ]
  for (const [name, shown] of judged) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises, no raw school organiser`)
  }
  for (const name of ['St Mary Queen of Peace Church', 'St Mary Help of Christians Church',
    'St Mary Star of the Sea Church', 'Mary Queen of Peace Church',
    'Our Lady Mary Queen of Peace Church']) {
    assert.equal(schoolContentTreatment({ organiserName: name }), false, `${name} church public`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
    assert.equal(redactSchoolNames(name), name, `${name} unredacted`)
  }
  assert.equal(schoolContentTreatment({ organiserName: 'St Mary Queen of Peace' }), true, 'bare St Mary site')
  assert.equal(schoolContentTreatment({ venueName: 'St Mary Queen of Peace' }), true, 'bare St Mary venue')
  assert.equal(publicOrganiserName('St Mary Queen of Peace'), 'the school', 'bare St Mary generalises')
  assert.equal(schoolContentTreatment({ title: 'St Mary Queen of Peace Fete' }), true, 'St Mary Fete title')
  assert.equal(redactSchoolNames('St Mary Queen of Peace Fete'), 'the school Fete', 'St Mary Fete redacts')
  assert.equal(redactSchoolNames('Mary, Queen of Peace Fete'), 'the school Fete', 'comma Fete redacts')
})

// ---- L3 partner leading-trim parity ----
test('L3 partner JS/SQL parity on leading trim spellings', () => {
  const held = [
    ' qa test gig', ' app test gig', ' [qa] gig', ' [app test] gig',
    '\u00a0test0 gig', ' test event_gig', ' test gig', ' [qa. gig',
    'Gig [model pending]', '[Testing] Workshop',
  ]
  // [Testing] is genuine-live on the partner surface too now.
  for (const title of held.slice(0, -1)) {
    assert.equal(partnerTitleHeldBack(title), true, `${JSON.stringify(title)} partner JS held`)
    assert.equal(partnerSqlHeldBack(title), true, `${JSON.stringify(title)} partner SQL held`)
  }
  assert.equal(partnerTitleHeldBack('[Testing] Workshop'), false, 'partner [Testing] JS live')
  assert.equal(partnerSqlHeldBack('[Testing] Workshop'), false, 'partner [Testing] SQL live')
  for (const lead of TITLE_TRIM_LEADS) {
    for (const base of ['qa test gig', 'app test gig', 'test gig', 'test', 'qa test', 'app test']) {
      const title = `${lead}${base}`
      assert.equal(partnerTitleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
      assert.equal(partnerSqlHeldBack(title), true, `${JSON.stringify(title)} SQL held`)
    }
  }
  for (const title of [' Testing Workshop', '[QAGOMA] After Dark',
    'The Greatest Event of the Year', '[App Testing] Workshop', 'App Testing Workshop']) {
    assert.equal(partnerTitleHeldBack(title), false, `${title} partner JS live`)
    assert.equal(partnerSqlHeldBack(title), false, `${title} partner SQL live`)
  }
})

// ---- L4 LIKE escaping census ----
test('L4 census: generated LIKE values escaped across every surface', () => {
  const likeValues: string[] = []
  const collect = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if ((k === 'contains' || k === 'startsWith' || k === 'endsWith') && typeof v === 'string') {
        likeValues.push(v)
      } else collect(v)
    }
  }
  const boardArgs: BoardArgs = {
    page: 1, limit: 20, search: 'a_b 100%', categories: [], subTags: [], suburb: '',
    isFree: false, maxPrice: null, isLGBTI: false, dateFrom: '', dateTo: '',
    sortBy: 'date', city: 'Canberra', promoterId: '',
  }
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
  collect(boardWhere(boardArgs))
  collect(boardWhere({ ...boardArgs, city: 'Sydney' }))
  collect(askTextWhere(['a_b', '100%'], true))
  collect(askPublicVisibilityAnd())
  assert.ok(likeValues.length > 1500, `LIKE arms collected ${likeValues.length}`)
  for (const value of likeValues) {
    assert.ok(!/(?<!\\)[%_]/.test(value), `unescaped wildcard in ${JSON.stringify(value)}`)
    assert.ok(!/(?<!\\)\\(?![%_\\])/.test(value), `stray escape in ${JSON.stringify(value)}`)
  }
  // Audit dedupe arms: an underscore host/source must not
  // wildcard-match a different host/source and suppress the
  // escalation audit (behavioural LIKE simulation).
  const hostPattern = likeRegex(`${escapeLikePattern('a_b.example —')}%`)
  assert.equal(hostPattern.test('a_b.example — held'), true, 'literal host matches itself')
  assert.equal(hostPattern.test('aXb.example — held'), false, 'underscore host does not wildcard-match')
  const sourcePattern = likeRegex(`${escapeLikePattern('my_source:')}%`)
  assert.equal(sourcePattern.test('my_source: held'), true, 'literal source matches itself')
  assert.equal(sourcePattern.test('myXsource: held'), false, 'underscore source does not wildcard-match')
  assert.equal(sourcePattern.test('my_source2: held'), false, 'bounded separator: prefix source does not match')
})

// Boundary (RED 808 P2): this is a line-shaped source
// census. It classifies LIKE arms written on one line in
// lib/app/components/scripts; a multiline arm, a template
// literal spanning lines, or a value computed into a
// variable before the arm is outside its shape and is
// NOT claimed covered — the generated-arm collect above
// (behavioural, over the built where-objects) is the
// proof for the builder surfaces, and red808 pins the
// builder files with a multiline scan. No "everywhere"
// claim is made for shapes neither census enumerates.
test('L4 source census: every one-line LIKE arm in the codebase is escaped or a literal', () => {
  const root = new URL('../', import.meta.url).pathname
  const offenders: string[] = []
  let scanned = 0
  const walk = (dir: string, rel: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules') walk(join(dir, entry.name), childRel)
      } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        const src = readFileSync(join(dir, entry.name), 'utf8')
        src.split('\n').forEach((line, index) => {
          const trimmed = line.trim()
          if (trimmed.startsWith('//') || trimmed.startsWith('*')) return
          const m = line.match(/\b(?:startsWith|contains|endsWith):\s*(.+?)(?:,|\}|$)/)
          if (!m) return
          scanned++
          const value = m[1].trim()
          if (value.startsWith('escapeLikePattern(') || value.startsWith('likeSafe(')) return
          const literal = value.match(/^(['"])((?:(?!\1).)*)\1$/)
          if (literal && !/[%_\\]/.test(literal[2])) return
          if (value === 'HOME_PASSTHROUGH_HANDLE') return
          // Type declarations / parameter names, not arms.
          if (value === 'string' || value.startsWith('string;') || value.startsWith('string)')) return
          offenders.push(`${childRel}:${index + 1}: ${trimmed}`)
        })
      }
    }
  }
  for (const top of ['lib', 'app', 'components', 'scripts']) {
    try { walk(join(root, top), top) } catch { /* sparse checkout */ }
  }
  assert.ok(scanned > 60, `LIKE arm lines scanned ${scanned}`)
  assert.deepEqual(offenders, [], 'no unescaped generated LIKE value in the one-line shapes this census enumerates')
  // The one named-constant arm carries no wildcard.
  assert.match(read('./images/display-backfill.ts'),
    /HOME_PASSTHROUGH_HANDLE = '[0-9a-f-]+'/, 'passthrough handle is a wildcard-free literal')
  // SEO topic arms ride the escaping ci() builder on literals.
  const seo = read('./seo-server.ts')
  assert.match(seo, /const ci = \(s: string\) => \(\{ title: \{ contains: escapeLikePattern\(s\)/,
    'seo ci() escapes')
  for (const m of seo.matchAll(/\bci\('([^']*)'\)/g)) {
    assert.ok(!/[%_\\]/.test(m[1]), `seo topic literal ${m[1]} wildcard-free`)
  }
  // Audit/partner/ai-search arms are in the scan above; pin
  // the named files so the claim cannot silently shrink.
  for (const [file, needle] of [
    ['./link-health.ts', 'escapeLikePattern(`${host} —`)'],
    ['./retirement.ts', 'escapeLikePattern(`${source}:`)'],
    ['./verification-pass.ts', 'escapeLikePattern(`${held.source}:`)'],
    ['./partner-scope.ts', 'bracketMarkerArms({ includeApp: true })'],
    ['./title-judgement.ts', 'escapeLikePattern(value)'],
  ] as const) {
    assert.ok(read(file).includes(needle), `${file} carries ${needle}`)
  }
})

// ---- Cache keys bumped with the judgement change ----
test('judgement cache keys bumped this slice (RED 805)', () => {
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
