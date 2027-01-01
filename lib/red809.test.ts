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
import { QA_FIXTURE_WORDS } from './title-judgement'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// Postgres LIKE simulation (as red804/red805/red808): _ any
// one char, % any run, \ escapes the next char; equals
// literal. Real Postgres execution is NOT TESTED (no DB
// access).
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

function assertHeldBothLayers(title: string) {
  assert.equal(titleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
  assert.equal(sqlHeldBack(title), true, `${JSON.stringify(title)} SQL held`)
  assert.equal(isPublicEventRow({ title }), false, `${JSON.stringify(title)} not public`)
  assert.equal(savedRowTombstoned({ title }), true, `${JSON.stringify(title)} tombstone`)
  assert.equal(publicImageAllowed({ title, imageUrl: 'https://example.com/x.jpg' }), false,
    `${JSON.stringify(title)} image door closed`)
  assert.equal(partnerTitleHeldBack(title), true, `${JSON.stringify(title)} partner JS held`)
  assert.equal(partnerSqlHeldBack(title), true, `${JSON.stringify(title)} partner SQL held`)
}
function assertLiveBothLayers(title: string) {
  assert.equal(titleHeldBack(title), false, `${JSON.stringify(title)} JS live`)
  assert.equal(sqlHeldBack(title), false, `${JSON.stringify(title)} SQL live`)
  assert.equal(isPublicEventRow({ title }), true, `${JSON.stringify(title)} public row`)
}

// ---- M1 QA-fixture JS grammar is a superset of SQL ----
test('M1 plural/digit/glued fixture tails held in both layers', () => {
  for (const title of [
    'QA Rerun2 Gig', 'QA Reruns Gig', 'QA Fixtures Gig',
    'QA Edited2 Gig', 'QA test-run2 Gig', 'QA Rerun\u200bGig',
    'QA Rerun C2L Lifecycle EDITED', 'QA Lifecycle2 Gig',
    'QA Seeded2 Listing', 'qa reruns gig',
  ]) assertHeldBothLayers(title)
  // Genuine QA/Q&A titles stay live in both layers.
  for (const title of [
    'QA Session with the Director', 'QA: Meet the Artist',
    'QA Night at the Gallery', 'Q&A Rerun of the Panel',
    'Q&A with the Cast', 'QA Testing Workshop',
    'The QA Department Presents', 'Gig QA Session',
    'SQA Rerun Gig',
  ]) assertLiveBothLayers(title)
  // Declared residual: non-space QA separators are
  // JS-held/SQL-live (arm economy, lib/title-judgement).
  for (const title of ['QA-Rerun Gig', 'QA\tRerun Gig', 'QA  Rerun Gig',
    'QA:Rerun Gig', 'QA_Rerun Gig']) {
    assert.equal(titleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
    assert.equal(sqlHeldBack(title), false, `${JSON.stringify(title)} SQL-live declared`)
    assert.equal(isPublicEventRow({ title }), false, `${JSON.stringify(title)} JS door holds`)
  }
})

// ---- L1 widened QA-fixture vocabulary ----
test('L1 widened fixture vocabulary held both layers, genuine live', () => {
  for (const title of [
    'QA Smoke Gig', 'QA Dummy Gig', 'QA Placeholder Gig',
    'QA Automation Gig', 'QA UAT Gig', 'QA Sandbox Gig',
    'QA Delete Gig', 'QA Temp Gig', 'QA Internal Gig',
    'QA Playwright Gig', 'QA Sample Gig', 'QA Staging Gig',
    'QA smoke_test Gig', 'Q A Rerun Gig', 'Q A Smoke Gig',
    'Gig QA Rerun Night', 'Spring Gig QA Fixture Night',
    'QA\u200bRerun Gig', 'QA\u200bSmoke Gig',
    'QA Temps Gig', 'QA Samples Gig', 'QA Dummy2 Gig',
  ]) assertHeldBothLayers(title)
  for (const word of QA_FIXTURE_WORDS) assertHeldBothLayers(`QA ${word} Gig`)
  // Bounded words: genuine longer words stay live both
  // layers; the same words without the QA marker are
  // ordinary public titles.
  for (const title of [
    'QA Temporary Exhibition', 'QA Deleted Scenes Q&A',
    'Sample Sale', 'Smoke Show', 'Staging the Play',
    'Dummy Run Theatre', 'Placeholder Gallery Opening',
    'Internal Affairs Live', 'Sandbox Festival',
    'Automation Nation Tour', 'Temp Agency Social',
  ]) assertLiveBothLayers(title)
})

// ---- L2 invisible characters ----
test('L2 U+034F specimens held both layers, other invisibles JS-held', () => {
  for (const title of [
    '[model pen\u034fding] Gig', '[te\u034fst] Gig',
    'Gig [model pen\u034fding]',
  ]) assertHeldBothLayers(title)
  // U+FE0F / U+180E / U+061C strip in JS; SQL parity for
  // these spellings is the declared JS-held/SQL-live
  // residual (arm budget), never a JS-door leak.
  for (const title of [
    '[model pen\ufe0fding] Gig', '[te\ufe0fst] Gig',
    '[model pen\u180eding] Gig', '[te\u180est] Gig',
    '[model pen\u061cding] Gig', '[te\u061cst] Gig',
    'QA\u034fRerun Gig', 'QA\ufe0fRerun Gig',
  ]) {
    assert.equal(titleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
    assert.equal(isPublicEventRow({ title }), false, `${JSON.stringify(title)} JS door holds`)
    assert.equal(savedRowTombstoned({ title }), true, `${JSON.stringify(title)} tombstone`)
  }
  for (const title of ['[Testing] Workshop', '[QAGOMA] After Dark']) {
    assertLiveBothLayers(title)
  }
})

// ---- L3 age-grade tail grammar ----
test('L3 U12ABC/Division 1AB/12A1/U12A1/Year 7/Grade 7 tails judge', () => {
  const judged: Array<[string, string]> = [
    ['Trinity Tigers Band U12ABC', 'the school Tigers Band U12ABC'],
    ['Trinity Tigers Band Division 1AB', 'the school Tigers Band Division 1AB'],
    ['Trinity Tigers Band Div 1AB', 'the school Tigers Band Div 1AB'],
    ['Trinity Tigers Band 12A1', 'the school Tigers Band 12A1'],
    ['Trinity Tigers Band U12A1', 'the school Tigers Band U12A1'],
    ['Trinity Tigers Band Year 7', 'the school Tigers Band Year 7'],
    ['Trinity Tigers Band Grade 7', 'the school Tigers Band Grade 7'],
    ['Trinity Tigers Year 12', 'the school Tigers Year 12'],
    ['trinitytigersbandu12abc', 'the school Tigers Band U12ABC'],
    ['trinitytigersbanddivision1ab', 'the school Tigers Band Division 1AB'],
    ['trinitytigersband12a1', 'the school Tigers Band 12A1'],
    ['trinitytigersbandu12a1', 'the school Tigers Band U12A1'],
    ['trinitytigersbandyear7', 'the school Tigers Band Year 7'],
    ['trinitytigersbandgrade7', 'the school Tigers Band Grade 7'],
  ]
  for (const [name, shown] of judged) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(isSchoolEnsembleOrganiser(name), false, `${name} age wins over ensemble`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
    assert.equal(redactCommunityPublic({ organiserName: name, title: 'Gig' }).organiserName, null,
      `${name} withheld in redaction`)
  }
  // Adult grades and decade ensembles stay public whole.
  for (const name of [
    'Trinity Tigers Band U40', 'Trinity Tigers Band U99',
    'Trinity Tigers Band Under 40', 'Trinity Tigers Band 80s Night',
    'Trinity Tigers Band 90s Night', 'Trinity Tigers Band 10s Night',
    'Trinity Tigers Band Year 2026', 'trinitytigersbandu40',
  ]) {
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} public`)
    assert.equal(schoolContentTreatment({ organiserName: name }), false, `${name} no treatment`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
  }
})

// ---- L4 second institution mention in the tail ----
test('L4 organiser tail second institution mention sanitised', () => {
  const judged: Array<[string, string]> = [
    ['Holy Cross Tigers Holy Cross U12', 'the school Tigers U12'],
    ['Holy Cross Tigers St Joseph U12', 'the school Tigers U12'],
    ['Trinity Tigers Band Trinity U12', 'the school Tigers Band U12'],
    ['Holy Cross Tigers Holy Cross College U12', 'the school Tigers U12'],
  ]
  for (const [name, shown] of judged) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    const out = publicOrganiserName(name)
    assert.equal(out, shown, `${name} generalises without the repeat`)
    assert.ok(out && !/holy cross|st joseph|trinity/i.test(out),
      `${name} no raw institution in output`)
  }
  // A second mention with no age tail still never rides raw.
  const out = publicOrganiserName('Holy Cross Tigers Our Lady of Lourdes U12')
  assert.ok(out && !/holy cross|our lady|lourdes/i.test(out),
    `Our Lady repeat sanitised, got ${out}`)
})

// ---- Arm budget + cache keys ----
test('arm budget inside RED 791 ceiling, cache keys bumped (RED 809)', () => {
  // RED 811 M1 supersedes the <500 ceiling: featured no
  // longer carries this list (cheap title prefilter +
  // JS judgement + refill), so the binding constraint is
  // gone. 554 arms including the 26 rescue arms; the
  // featured where is pinned small in lib/red811.test.ts.
  assert.ok(communityArms.length < 560, `community arms ${communityArms.length}`)
  assert.ok(partnerArms.length < 3200, `partner arms ${partnerArms.length}`)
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
