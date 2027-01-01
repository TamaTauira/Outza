import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  HELD_BACK_TITLE_NOT, isPublicEventRow, isSchoolEnsembleOrganiser,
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
const communityArms = compileTitleArms(HELD_BACK_TITLE_NOT)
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
    'QA  Rerun Gig', 'QA\tRerun Gig', 'QA-Rerun Gig', ' QA Rerun Gig',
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
  assert.match(surfaces, /Declared boundary \(accurate as of RED 808 P1\)/)
  assert.match(surfaces, /Proxy\/Map\/WeakMap\/class-field\/getter/)
  assert.match(surfaces, /join\/atob\/Buffer\/decodeURIComponent/)
  const red805 = read('./red805.test.ts')
  assert.match(red805, /Boundary \(RED 808 P2\)/)
  // Multiline scan of the three judgement builder files:
  // every contains/startsWith/endsWith value token is an
  // escapeLikePattern call or a wildcard-free literal.
  for (const file of ['./title-judgement.ts', './community-shared.ts', './partner-scope.ts']) {
    const src = read(file)
    for (const m of src.matchAll(/\b(?:contains|startsWith|endsWith):\s*([^\n,]+)/g)) {
      const value = m[1].trim()
      if (value.startsWith('escapeLikePattern(') || value.startsWith('likeSafe(')) continue
      if (value.startsWith('string')) continue // type position, not an arm
      const literal = value.match(/^(['"])((?:(?!\1).)*)\1/)
      assert.ok(literal && !/[%_\\]/.test(literal[2]),
        `${file} unescaped LIKE value ${value}`)
    }
  }
  // Arm-count guard: the generated lists stay bounded.
  assert.ok(communityArms.length < 700, `community arms ${communityArms.length}`)
  assert.ok(partnerArms.length < 3200, `partner arms ${partnerArms.length}`)
})

// ---- Cache keys bumped with the judgement change ----
test('judgement cache keys bumped this slice (RED 808)', () => {
  assert.match(read('../app/api/featured/route.ts'), /'featured-v31'/)
  assert.match(read('./board-feed.ts'), /'board-events-v35'/)
  assert.match(read('../app/api/events/stats/route.ts'), /'event-stats-v18'/)
  assert.match(read('./event-detail.ts'), /'event-core-v38'/)
  const seo = read('./seo-server.ts')
  for (const key of ['landing-data-v17', 'topic-total-v14', 'city-suburbs-v15',
    'city-suburb-totals-v15', 'guide-model-v18']) {
    assert.ok(seo.includes(`'${key}'`), `seo key ${key}`)
  }
})
