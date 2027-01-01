import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  HELD_BACK_TITLE_ARMS, POST_TRIGGER_HELD_ARMS, isPublicEventRow, isSchoolEnsembleOrganiser,
  isSchoolTeamOrganiser, publicImageAllowed, publicOrganiserName,
  redactCommunityPublic, savedRowTombstoned, schoolContentTreatment,
  titleHeldBack,
} from './community-shared'
import {
  titleHeldBack as partnerTitleHeldBack, titleHeldBackWhere,
} from './partner-scope'
import { QA_FIXTURE_WORDS, TITLE_TRIM_LEADS } from './title-judgement'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// Postgres LIKE simulation (as red804/red805): _ any one
// char, % any run, \ escapes the next char; equals literal.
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
function compileTitleArms(where: unknown): Array<(title: string) => boolean> {
  const arms: Array<(title: string) => boolean> = []
  const walk = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    const w = node as Record<string, unknown>
    if (w.title && typeof w.title === 'object') {
      const cond = w.title as Record<string, unknown>
      if (typeof cond.contains === 'string') {
        const re = likeRegex(`%${cond.contains}%`); arms.push((t) => re.test(t))
      } else if (typeof cond.startsWith === 'string') {
        const re = likeRegex(`${cond.startsWith}%`); arms.push((t) => re.test(t))
      } else if (typeof cond.endsWith === 'string') {
        const re = likeRegex(`%${cond.endsWith}`); arms.push((t) => re.test(t))
      } else if (typeof cond.equals === 'string') {
        const want = cond.equals.toLowerCase(); arms.push((t) => t.toLowerCase() === want)
      }
      return
    }
    Object.values(w).forEach(walk)
  }
  walk(where)
  return arms
}
// Flag arms + post-trigger delta arms = the SQL judgement.
const communityArms = compileTitleArms({ OR: [...HELD_BACK_TITLE_ARMS, ...POST_TRIGGER_HELD_ARMS] })
const partnerArms = compileTitleArms(titleHeldBackWhere())
const sqlHeldBack = (title: string) => communityArms.some((arm) => arm(title))
const partnerSqlHeldBack = (title: string) => partnerArms.some((arm) => arm(title))

// ---- M1 model-pending separator runs, both layers ----
test('M1 model-pending runs and zero-width-inside held in both layers', () => {
  const held = [
    '[model  pending] Gig', '[model - pending] Gig',
    '[model--pending] Gig', '[model\t pending] Gig',
    '[model\u00a0 pending] Gig', '[model pen\u200bding] Gig',
    '[model  unconfirmed] Gig', 'Gig [model - pending]',
    '[model -  pending] Gig', '[model__pending] Gig',
    '[mo\u200bdel pending] Gig', '[model pendin\u200bg] Gig',
    // Declared accepted trades (L4): held in BOTH layers.
    '[Testevents] Gig', '[Qashow] Gig', '[model pendington] Gig',
  ]
  for (const title of held) {
    assert.equal(titleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
    assert.equal(sqlHeldBack(title), true, `${JSON.stringify(title)} SQL held`)
    assert.equal(isPublicEventRow({ title }), false, `${JSON.stringify(title)} not public`)
    assert.equal(savedRowTombstoned({ title }), true, `${JSON.stringify(title)} tombstone`)
    assert.equal(publicImageAllowed({ title, imageUrl: 'https://example.com/x.jpg' }), false,
      `${JSON.stringify(title)} image door closed`)
    assert.equal(partnerTitleHeldBack(title), true, `${JSON.stringify(title)} partner JS held`)
    assert.equal(partnerSqlHeldBack(title), true, `${JSON.stringify(title)} partner SQL held`)
  }
  for (const title of ['[Testing] Workshop', '[QAGOMA] After Dark',
    '[Testament] Live', 'Model Pendington Live']) {
    assert.equal(titleHeldBack(title), false, `${title} JS live`)
    assert.equal(sqlHeldBack(title), false, `${title} SQL live`)
  }
})

test('M1 partner vendor phrases on separator runs held in both layers', () => {
  const held = [
    'Gig test\tevent', 'test  event', 'test\u00a0event',
    '[app  test] gig', 'Gig test  event Night',
    'test\tevent gig', '[test\tevent]', 'Gig [test\u00a0event] Night',
    'test\tgig', 'qa  test gig', 'app\u00a0test gig',
  ]
  for (const title of held) {
    assert.equal(partnerTitleHeldBack(title), true, `${JSON.stringify(title)} partner JS held`)
    assert.equal(partnerSqlHeldBack(title), true, `${JSON.stringify(title)} partner SQL held`)
  }
  for (const title of ['The Greatest Event of the Year', 'App Testing Workshop',
    '[App Testing] Workshop', 'Crash Test Dummies Live']) {
    assert.equal(partnerTitleHeldBack(title), false, `${title} partner JS live`)
    assert.equal(partnerSqlHeldBack(title), false, `${title} partner SQL live`)
  }
})

// ---- M2 QA-fixture titles ----
test('M2 QA-fixture shape held both layers, genuine Q&A live both layers', () => {
  const held = [
    'QA Rerun C2L Lifecycle EDITED', 'QA Rerun Gig', 'QA Lifecycle Gig',
    'QA Fixture Gig', 'QA Regression Night', 'QA E2E Gig',
    'QA Seeded Listing', 'QA Edited Gig', 'QA C2L Gig',
    // Non-space QA separators are JS-held/SQL-live since
    // RED 809 (arm economy, declared in lib/title-judgement
    // and pinned in lib/red809.test.ts).
    ' QA Rerun Gig',
    'qa rerun c2l lifecycle edited',
  ]
  for (const word of QA_FIXTURE_WORDS) held.push(`QA ${word} Gig`)
  for (const title of held) {
    assert.equal(titleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
    assert.equal(sqlHeldBack(title), true, `${JSON.stringify(title)} SQL held`)
    assert.equal(isPublicEventRow({ title }), false, `${JSON.stringify(title)} not public`)
    assert.equal(savedRowTombstoned({ title }), true, `${JSON.stringify(title)} tombstone`)
    assert.equal(publicImageAllowed({ title, imageUrl: 'https://example.com/x.jpg' }), false,
      `${JSON.stringify(title)} image door closed`)
    assert.equal(partnerTitleHeldBack(title), true, `${JSON.stringify(title)} partner JS held`)
    assert.equal(partnerSqlHeldBack(title), true, `${JSON.stringify(title)} partner SQL held`)
  }
  const live = [
    'QA Session with the Director', 'QA: Meet the Artist',
    'QA Night at the Gallery', 'Q&A Rerun of the Panel',
    'Q&A with the Cast', 'QA Testing Workshop',
    'The QA Department Presents', 'Gig QA Session',
  ]
  for (const title of live) {
    assert.equal(titleHeldBack(title), false, `${title} JS live`)
    assert.equal(sqlHeldBack(title), false, `${title} SQL live`)
    assert.equal(isPublicEventRow({ title }), true, `${title} public row`)
  }
})

// ---- L1/L4 age tails, adult ceiling, decade ----
test('L1 division-letter and spaced-letter tails judge, joined too', () => {
  const judged: Array<[string, string]> = [
    ['Trinity Tigers Band U12AB', 'the school Tigers Band U12AB'],
    ['Trinity Tigers Band Division 1A', 'the school Tigers Band Division 1A'],
    ['Trinity Tigers Band Div 1A', 'the school Tigers Band Div 1A'],
    ['Trinity Tigers Band 12 A', 'the school Tigers Band 12 A'],
    ['Trinity Tigers Band U12 A', 'the school Tigers Band U12 A'],
    ['trinitytigersbandu12ab', 'the school Tigers Band U12AB'],
    ['trinitytigersbanddivision1a', 'the school Tigers Band Division 1A'],
    ['trinitytigersbanddiv1a', 'the school Tigers Band Div 1A'],
    ['trinitytigersband12a', 'the school Tigers Band 12A'],
    ['trinitytigers12ab', 'the school Tigers 12AB'],
    // Division-only tail: declared accepted trade, judges.
    ['Trinity Tigers Band Division 1', 'the school Tigers Band Division 1'],
  ]
  for (const [name, shown] of judged) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(isSchoolEnsembleOrganiser(name), false, `${name} age wins`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
    assert.equal(redactCommunityPublic({ organiserName: name, title: 'Gig' }).organiserName, null,
      `${name} withheld in redaction`)
  }
})

test('L4 decade 10s and adult grades stay public whole', () => {
  const publicNames = [
    'Trinity Tigers Band 10s Night', 'Trinity Tigers Band U40',
    'Trinity Tigers Band Under 40', 'Trinity Tigers Band U99',
    'Trinity Tigers Band 80s Night', 'trinitytigersbandu40',
    'Trinity Tigers Band Under 21',
  ]
  for (const name of publicNames) {
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} public`)
    assert.equal(schoolContentTreatment({ organiserName: name }), false, `${name} no treatment`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
  }
  // School-age plurals still judge.
  assert.equal(isSchoolTeamOrganiser('Trinity Tigers Band 12s'), true, '12s judges')
  assert.equal(isSchoolTeamOrganiser('Trinity Tigers Band U18'), true, 'U18 judges')
})

// ---- L2 fail-closed organiser generalisation ----
test('L2 bracket/quote heads generalise, never raw', () => {
  const judged: Array<[string, string]> = [
    ['(Holy Cross) Tigers U12', 'the school Tigers U12'],
    ['[Holy Cross] Tigers U12', 'the school Tigers U12'],
    ['"Holy Cross" Tigers U12', 'the school Tigers U12'],
    ["'Holy Cross' Tigers U12", 'the school Tigers U12'],
    ['(Trinity) Tigers Band U12AB', 'the school Tigers Band U12AB'],
  ]
  for (const [name, shown] of judged) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    const out = publicOrganiserName(name)
    assert.equal(out, shown, `${name} generalises`)
    assert.ok(out && !/holy cross|trinity/i.test(out), `${name} no raw institution`)
  }
})

// ---- L3 partner both-edges trim + app-internal parity ----
test('L3 partner equals arms hold on both-edge trims, app-internal separators', () => {
  for (const lead of TITLE_TRIM_LEADS) {
    for (const trail of TITLE_TRIM_LEADS) {
      for (const base of ['test', 'qa test', 'app test']) {
        const title = `${lead}${base}${trail}`
        assert.equal(partnerTitleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
        assert.equal(partnerSqlHeldBack(title), true, `${JSON.stringify(title)} SQL held`)
      }
    }
  }
  for (const title of ['[app\ttest] gig', '[app|test] gig',
    '[app—test] gig', '[app\u00a0test] gig', '[app  test] gig']) {
    assert.equal(partnerTitleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
    assert.equal(partnerSqlHeldBack(title), true, `${JSON.stringify(title)} SQL held`)
  }
})

// ---- P1/P2 census boundaries + builder-file multiline scan ----
test('P1/P2 census boundary declarations present, builder arms escaped multiline', () => {
  const surfaces = read('./public-surfaces.test.ts')
  assert.match(surfaces, /Declared boundary \(accurate as of RED 811 L4\)/)
  assert.match(surfaces, /Proxy\/Map\/WeakMap\/class-field\/getter/)
  assert.match(surfaces, /join\/atob\/Buffer\/decodeURIComponent/)
  const red805 = read('./red805.test.ts')
  assert.match(red805, /Boundary \(RED 808 P2\)/)
  // Multiline scan of the three judgement builder files
  // (extended RED 809 P1): every contains/startsWith/
  // endsWith value token — literal key, computed key
  // (['contains']: / [`contains`]:), value on the next
  // line, or shorthand ({ contains }) — is an
  // escapeLikePattern/likeSafe call or a wildcard-free
  // literal. Shorthand passes only when the same file
  // defines that name from an escaping call. Declared
  // boundary, precisely: runtime-constructed keys (a
  // variable key, Object.assign, spread of a computed
  // object) and values built in another file are NOT
  // covered by this scan; the public-surfaces census and
  // the executed arm collection in red804/red805 cover
  // the generated arms themselves.
  const unescapedLikeValues = (src: string): string[] => {
    const bad: string[] = []
    const check = (raw: string) => {
      const value = raw.trim()
      if (value.startsWith('escapeLikePattern(') || value.startsWith('likeSafe(')) return
      if (value.startsWith('string')) return // type position, not an arm
      const literal = value.match(/^(['"])((?:(?!\1).)*)\1/)
      if (!(literal && !/[%_\\]/.test(literal[2]))) bad.push(value)
    }
    for (const m of src.matchAll(/(?:\b(?:contains|startsWith|endsWith)|\[\s*['"`](?:contains|startsWith|endsWith)['"`]\s*\])\s*:\s*\n?\s*([^\n,]+)/g)) {
      check(m[1])
    }
    for (const m of src.matchAll(/[{,]\s*(contains|startsWith|endsWith)\s*(?=[,}])/g)) {
      const name = m[1]
      if (!new RegExp(`(?:const|let|var)\\s+${name}\\s*=\\s*(?:escapeLikePattern|likeSafe)\\(`).test(src)) {
        bad.push(`shorthand ${name}`)
      }
    }
    return bad
  }
  // Self-check fixtures: the extended shapes really scan.
  assert.equal(unescapedLikeValues("{ title: { ['contains']: rawValue } }").length, 1,
    'computed key unescaped caught')
  assert.equal(unescapedLikeValues('{ title: { [`startsWith`]: rawValue } }').length, 1,
    'template computed key unescaped caught')
  assert.equal(unescapedLikeValues('{ title: { contains } }').length, 1,
    'shorthand unescaped caught')
  assert.equal(unescapedLikeValues(
    'const contains = escapeLikePattern(raw)\nconst x = { title: { contains } }').length, 0,
    'shorthand from escaping call passes')
  assert.equal(unescapedLikeValues('{ title: { contains:\n  rawValue } }').length, 1,
    'multiline value unescaped caught')
  assert.equal(unescapedLikeValues(
    "{ title: { ['contains']: escapeLikePattern(raw) } }").length, 0,
    'computed key escaped passes')
  for (const file of ['./title-judgement.ts', './community-shared.ts', './partner-scope.ts']) {
    assert.deepEqual(unescapedLikeValues(read(file)), [], `${file} LIKE values escaped`)
  }
  // Arm-count guard: the generated lists stay bounded.
  assert.ok(communityArms.length < 700, `community arms ${communityArms.length}`) // RED 811: 554 incl. rescue arms, featured carries the cheap prefilter instead
  assert.ok(partnerArms.length < 3200, `partner arms ${partnerArms.length}`)
})

// ---- Cache keys bumped with the judgement change ----
test('judgement cache keys bumped this slice (RED 809)', () => {
  assert.match(read('../app/api/featured/route.ts'), /'featured-v33'/)
  assert.match(read('./board-feed.ts'), /'board-events-v37'/)
  assert.match(read('../app/api/events/stats/route.ts'), /'event-stats-v20'/)
  assert.match(read('./event-detail.ts'), /'event-core-v40'/)
  const seo = read('./seo-server.ts')
  for (const key of ['landing-data-v19', 'topic-total-v16', 'city-suburbs-v17',
    'city-suburb-totals-v17', 'guide-model-v20']) {
    assert.ok(seo.includes(`'${key}'`), `seo key ${key}`)
  }
})
