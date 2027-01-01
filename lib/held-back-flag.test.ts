import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { HELD_BACK_TITLE_ARMS, HELD_BACK_TITLE_NOT, NOT_CANCELLED_STATUS_WHERE, PUBLIC_EVENT_AND, titleHeldBack } from './community-shared'
import { heldBackTitleFlagSql, sqlLiteral } from './held-back-flag-sql'

/**
 * Saturation leg A (1 Jan 2027): the 499-arm NOT (OR of title ILIKE)
 * predicate is materialised into heldBackByTitle by a trigger generated
 * from the same arm list. These pins keep the three layers — arms,
 * generated SQL, public filter — from drifting, and pin the fixture
 * corpus: flag (old SQL predicate) vs JS shaping. SQL-held is a subset
 * of JS-held except declared trades; the accent specimen is JS-only
 * (safe direction: shaping holds it, the flag does not need to).
 * Real-Postgres execution of the trigger is NOT TESTED here; the
 * simulation implements Postgres LIKE semantics (%, _, backslash
 * escape, case-insensitive) as in lib/red804.test.ts.
 *
 * Simulation limits (RED M6), declared: flagHeld evaluates the
 * arms with a JS RegExp 'i', whose Unicode case folding is NOT
 * Postgres ILIKE folding under the production collation —
 * fullwidth capitals, long-s/Kelvin-sign class characters and
 * accented variants can fold differently in the two engines, in
 * either direction. Fixture expectations below are therefore
 * simulation claims, not Postgres facts. Equivalence of flag vs
 * OLD predicate does not rest on them (both run the same PG
 * ILIKE over the same patterns); it rests on the generated
 * SQL's verify block — mismatch counts against the arm
 * predicate on the real database MUST return 0 before merge.
 * The same limit applies to the status flag: its corpus lives
 * in lib/red796–red805.test.ts against
 * NOT_CANCELLED_STATUS_WHERE_ARMS, simulated the same way.
 */
function likeMatches(pattern: string, value: string): boolean {
  let re = '^'
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === '\\' && i + 1 < pattern.length) re += pattern[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    else if (c === '%') re += '[\\s\\S]*'
    else if (c === '_') re += '[\\s\\S]'
    else re += c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`${re}$`, 'i').test(value)
}

function flagHeld(title: string): boolean {
  return (HELD_BACK_TITLE_ARMS as { title: Record<string, string> }[]).some((arm) => {
    const t = arm.title
    if (typeof t.contains === 'string') return likeMatches(`%${t.contains}%`, title)
    if (typeof t.startsWith === 'string') return likeMatches(`${t.startsWith}%`, title)
    if (typeof t.endsWith === 'string') return likeMatches(`%${t.endsWith}`, title)
    if (typeof t.equals === 'string') return title.toLowerCase() === t.equals.toLowerCase()
    return false
  })
}

// [class, title, heldByFlag(old SQL), heldByJsShaping]
const FIXTURES: [string, string, boolean, boolean][] = [
  ["phrase contains", "Summer Private Event Showcase", true, true],
  ["phrase contains sep _", "private_event night", true, true],
  ["phrase contains sep backslash", "private\\event night", true, true],
  ["phrase near-miss glued", "privateevent night", false, false],
  ["phrase near-miss plural", "Private Events Showcase", true, true],
  ["invite only", "Invite Only: Rooftop", true, true],
  ["school formal", "Riverside School Formal 2027", true, true],
  ["graduation ball", "Graduation Ball", true, true],
  ["bracket contains", "Gig [QA] Night", true, true],
  ["bracket endsWith", "Gig [test", true, true],
  ["bracket glued filler", "[testgig] Live", true, true],
  ["bracket genuine Testing", "[Testing] Workshop", false, false],
  ["bracket genuine QAGOMA", "[QAGOMA] After Dark", false, false],
  ["bracket model pending", "[model pending] Gig", true, true],
  ["bracket model run sep", "[model  pending] Gig", true, true],
  ["bracket space after open", "[ qa] Gig", true, true],
  ["bracket digit", "[test2] Gig", true, true],
  ["bracket fullwidth", "［ｑａ］ Gig", true, true],
  ["startsWith test", "Test Gig", true, true],
  ["startsWith test_", "test_gig", true, true],
  ["startsWith near-miss Testing", "Testing Workshop", false, false],
  ["startsWith qa test dash", "QA Test — Lifecycle", true, true],
  ["leading space test", " Test Gig", true, true],
  ["equals test", "test", true, true],
  ["equals QA TEST case", "QA TEST", true, true],
  ["equals near-miss", "testy", false, false],
  ["qa fixture", "QA Rerun C2L Lifecycle EDITED", true, true],
  ["qa fixture bounded live", "QA Temporary Exhibition", false, false],
  ["qa genuine", "QA: Meet the Artist", false, false],
  ["q&a genuine", "Q&A Rerun of the Panel", false, false],
  ["fullwidth phrase", "Ｐｒｉｖａｔｅ　Ｅｖｅｎｔ", true, true],
  ["fullwidth startsWith", "ｔｅｓｔ　ｇｉｇ", true, true],
  ["LIKE metachar % in title", "100% Private Event", true, true],
  ["LIKE metachar _ near-miss", "testXgig", false, false],
  ["case variant", "pRiVaTe EvEnT", true, true],
  ["accent JS-only", "Prívate Évènt", false, true],
  ["zero-width JS/SQL", "Private​Event", true, true],
  ["empty", "", false, false],
  ["spaces only", "   ", false, false],
  ["unicode genuine", "Café del Mar — Ünïcode Night", false, false],
  ["test kitchen trade", "Test Kitchen Pop-Up", true, true],
  ["private party band trade", "Private Party (band) Live", true, true],
  ["tab separator", "private\tevent", true, true],
  ["nbsp separator", "private event", true, true],
  ["model pendington trade", "[model pendington] Gig", true, true],
  ["sqa near-miss", "SQA Test Prep Night", false, false],
  ["bracket LF separator", "Gig [qa\nNight", true, true],
  ["bracket CR separator", "Gig [test\rNight", true, true],
  ["leading-space equals JS-only", " test", false, true],]

test('fixture corpus: flag equals old SQL predicate, JS shaping as declared', () => {
  for (const [cls, title, flag, js] of FIXTURES) {
    assert.equal(flagHeld(title), flag, `${cls}: ${JSON.stringify(title)} flag`)
    assert.equal(titleHeldBack(title), js, `${cls}: ${JSON.stringify(title)} js`)
    if (flag) assert.equal(js, true, `${cls}: SQL-held must be JS-held`)
  }
})

test('public filter is the materialised flag, no arms ride reads', () => {
  // Flag + RED 811 L3 genuine-industry rescue negation: the
  // single NOT key keeps spread sites safe; only the 26
  // rescue title arms ride a public read.
  assert.deepEqual(HELD_BACK_TITLE_NOT.NOT.OR[0], { heldBackByTitle: true })
  assert.equal(HELD_BACK_TITLE_NOT.NOT.OR.length, 39, 'flag + 38 post-trigger arms')
  assert.equal(HELD_BACK_TITLE_NOT.NOT.NOT.OR.length, 26)
  assert.ok(PUBLIC_EVENT_AND.includes(HELD_BACK_TITLE_NOT))
  assert.equal(HELD_BACK_TITLE_ARMS.length, 499)
})

test('committed trigger SQL is exactly the generated SQL', () => {
  const committed = readFileSync(new URL('../prisma/sql/20270101_held_back_title_flag.sql', import.meta.url), 'utf8')
  assert.equal(committed, heldBackTitleFlagSql())
})

test('schema declares the flags: heldBackByTitle x2, statusSqlHidden x1 (Event only)', () => {
  const schema = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8')
  assert.equal(schema.match(/heldBackByTitle Boolean/g)?.length, 2)
  assert.equal(schema.match(/statusSqlHidden Boolean/g)?.length, 1)
})

test('public cancelled filter is the materialised flag, no arms ride reads', () => {
  assert.deepEqual(NOT_CANCELLED_STATUS_WHERE, { statusSqlHidden: false })
})

test('generated SQL is pure ASCII E-literals: no paste-mangleable bytes', () => {
  const sql = heldBackTitleFlagSql()
  assert.ok(!/[^\x00-\x7f]/.test(sql), 'no non-ASCII byte can be normalised away by a console paste')
  assert.ok(!/[\t\r]/.test(sql.replace(/--[^\n]*/g, '')), 'no literal tab/CR outside comments')
  // Pinned encoding spot-checks (RED H3 / BLUE M2).
  assert.equal(sqlLiteral('a\\b'), "E'a\\\\b'")
  assert.equal(sqlLiteral("it's"), "E'it''s'")
  assert.equal(sqlLiteral('\t\r\n\f'), "E'\\t\\r\\n\\f'")
  assert.equal(sqlLiteral('\v'), "E'\\u000B'", 'VT is \\u000B: Postgres E-strings have no \\v escape')
  assert.equal(sqlLiteral('\u00a0\u200b'), "E'\\u00A0\\u200B'")
})
