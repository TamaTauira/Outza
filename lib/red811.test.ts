import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  CHEAP_HELD_BACK_TITLE_NOT, FEATURED_PUBLIC_EVENT_AND, HELD_BACK_TITLE_ARMS,
  HELD_BACK_TITLE_NOT, POST_TRIGGER_HELD_ARMS,
  PUBLIC_EVENT_AND, isPublicEventRow, isSchoolEnsembleOrganiser,
  isSchoolTeamOrganiser, publicImageAllowed, publicOrganiserName,
  redactCommunityPublic, savedRowTombstoned, schoolContentTreatment,
  titleHeldBack,
} from './community-shared'
import { featuredPool, featuredRowLive } from './featured-pool'
import {
  titleHeldBack as partnerTitleHeldBack, titleHeldBackWhere,
} from './partner-scope'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// Postgres LIKE simulation (as red804/red805/red808/red809):
// _ any one char, % any run, \ escapes the next char; equals
// literal. Real Postgres execution is NOT TESTED (no DB
// access). RED 811: the evaluator honours Prisma where
// semantics (keys AND, OR any, NOT negates) so the
// genuine-industry rescue negation is modelled, not
// collected as held arms the way the older naive walk did.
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
function evalTitleWhere(where: unknown, title: string): boolean {
  if (Array.isArray(where)) return where.every((w) => evalTitleWhere(w, title))
  if (!where || typeof where !== 'object') return true
  return Object.entries(where as Record<string, unknown>).every(([key, value]) => {
    if (key === 'OR') return (value as unknown[]).some((w) => evalTitleWhere(w, title))
    if (key === 'AND') return (Array.isArray(value) ? value : [value])
      .every((w) => evalTitleWhere(w, title))
    if (key === 'NOT') return !(Array.isArray(value) ? value : [value])
      .some((w) => evalTitleWhere(w, title))
    if (key === 'title' && value && typeof value === 'object') {
      const cond = value as Record<string, unknown>
      const op = ['contains', 'startsWith', 'endsWith', 'equals']
        .find((k) => typeof cond[k] === 'string')
      if (!op) return true
      const pattern = cond[op] as string
      if (op === 'contains') return likeRegex(`%${pattern}%`).test(title)
      if (op === 'startsWith') return likeRegex(`${pattern}%`).test(title)
      if (op === 'endsWith') return likeRegex(`%${pattern}`).test(title)
      return title.toLowerCase() === pattern.toLowerCase()
    }
    return true // non-title keys assumed satisfied
  })
}
// Saturation leg A: the SQL layer is the heldBackByTitle flag
// (trigger over HELD_BACK_TITLE_ARMS) with the rescue negation
// in the filter shape. Simulate the flag from the arm list —
// the boolean itself carries no title to evaluate.
const sqlHeldBack = (title: string) =>
  (evalTitleWhere({ OR: HELD_BACK_TITLE_ARMS }, title)
    || evalTitleWhere({ OR: POST_TRIGGER_HELD_ARMS }, title))
  && !evalTitleWhere({ OR: HELD_BACK_TITLE_NOT.NOT.NOT.OR }, title)
const partnerSqlHeldBack = (title: string) => evalTitleWhere(titleHeldBackWhere(), title)
const cheapHeldBack = (title: string) => !evalTitleWhere(CHEAP_HELD_BACK_TITLE_NOT, title)

function countTitleArms(where: unknown): number {
  let n = 0
  const walk = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    const w = node as Record<string, unknown>
    if (w.title && typeof w.title === 'object') { n++; return }
    Object.values(w).forEach(walk)
  }
  walk(where)
  return n
}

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
  assert.equal(partnerTitleHeldBack(title), false, `${JSON.stringify(title)} partner JS live`)
  assert.equal(partnerSqlHeldBack(title), false, `${JSON.stringify(title)} partner SQL live`)
}

// ---- M1 featured cheap-title prefilter ----
test('M1 cheap prefilter hides only JS-held rows, where is bounded', () => {
  // Arm economy: featured carries 28 cheap arms (~1.7KB
  // where JSON) in place of the 499-arm held-back list
  // (~32KB) on each of its five cold queries. Saturation
  // leg A materialised that list into heldBackByTitle, so
  // the full filter is now the boolean + 26 rescue arms.
  assert.equal(countTitleArms(CHEAP_HELD_BACK_TITLE_NOT), 28, 'cheap arm count')
  assert.ok(JSON.stringify(FEATURED_PUBLIC_EVENT_AND).length < 2500,
    `featured where ${JSON.stringify(FEATURED_PUBLIC_EVENT_AND).length} bytes`)
  assert.ok(JSON.stringify(PUBLIC_EVENT_AND).length < 6000,
    'full filter is flag + 38 delta + 26 rescue arms, no 499-arm list')
  assert.equal(HELD_BACK_TITLE_ARMS.length, 499, 'trigger arm list')
  assert.equal(POST_TRIGGER_HELD_ARMS.length, 38, 'post-trigger delta arms')
  assert.equal(countTitleArms(HELD_BACK_TITLE_NOT), 64, '38 delta + 26 rescue arms ride the filter')
  // No duplicate rescue arms. (The 499-arm trigger list
  // keeps RED 811's 9 subsumed arms: zero-behaviour economy
  // not carried, trigger/SQL pinned to the 499 list.)
  const seen = new Set<string>()
  const dupes: string[] = []
  const walk = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!node || typeof node !== 'object') return
    const w = node as Record<string, unknown>
    if (w.title && typeof w.title === 'object') {
      const key = JSON.stringify(w.title)
      if (seen.has(key)) dupes.push(key)
      seen.add(key)
      return
    }
    Object.values(w).forEach(walk)
  }
  walk(HELD_BACK_TITLE_NOT)
  assert.deepEqual(dupes, [], 'no duplicate held-back arms')
  // Subset property over a corpus mixing held, genuine and
  // boundary titles: cheap-held always implies JS-held, so
  // the prefilter can never hide a JS-live row. JS-held
  // rows the cheap arms pass are judged on fetched rows
  // and refilled (next test).
  const corpus = [
    'Test Gig', 'test-gig', 'Test: Gig', 'test', 'QA Test Gig', 'qa test',
    '[test] Gig', '[qa] Gig', 'Gig [model pending]', '[model-unconfirmed] Gig',
    'Private Party', 'Gig Private Party Night', 'Private Event', 'Test Test Gig',
    'QA Rerun Gig', 'QA Fixture Gig', 'QA Mock Gig', 'QA Fake Gig',
    'Private Partying Live', 'Testing Workshop', '[Testing] Workshop',
    '[QAGOMA] After Dark', 'QA Automation Workshop', 'QA Sample Sale',
    'QA Session with the Director', 'Q&A Rerun of the Panel', 'Sample Sale',
    'Greatest Hits Live', 'Testament Live', 'Protest Songs', 'Gig Night',
    'QA Canary Gig', 'QA Synthetic Gig', '[te\u2063st] Gig', 'School Formal',
    'Invite Only Night', 'Graduation Dinner', 'QA Automation Gig',
  ]
  for (const title of corpus) {
    if (cheapHeldBack(title)) {
      assert.equal(titleHeldBack(title), true,
        `${JSON.stringify(title)} cheap-held implies JS-held`)
    }
  }
  // The featured route and boosts carry the cheap form,
  // never the full list; JS judgement stays on every pool.
  const featured = read('../app/api/featured/route.ts')
  assert.ok(featured.includes('FEATURED_PUBLIC_EVENT_AND'), 'featured cheap arms')
  assert.ok(!featured.includes('...PUBLIC_EVENT_AND'), 'featured drops the full list')
  assert.ok(featured.includes('featuredRowLive'), 'featured JS judgement')
  const sponsorship = read('./sponsorship-store.ts')
  assert.ok(sponsorship.includes('FEATURED_PUBLIC_EVENT_AND'), 'boosts cheap arms')
  assert.ok(sponsorship.includes('filterPublicEventRows'), 'boosts JS judgement')
})

test('M1 refill past held-back crowding fills the take, no leak', async () => {
  // 100 JS-held rows (cheap-passed fixture shapes and
  // school-redacted shapes are presentCard's job; here the
  // pool judgement is title/status) crowding the head,
  // then live rows: refill reaches the exact take with
  // only live rows, in order.
  const dead = Array.from({ length: 100 }, (_, i) => ({
    id: `dead-${i}`, title: `QA Canary Gig ${i}`, status: 'SCHEDULED',
  }))
  const live = Array.from({ length: 80 }, (_, i) => ({
    id: `live-${i}`, title: `Live Gig ${i}`, status: 'SCHEDULED',
  }))
  const all = [...dead, ...live]
  const pool = await featuredPool(
    async (skip, take) => all.slice(skip, skip + take),
    60, featuredRowLive, 'red811-crowding')
  assert.equal(pool.length, 60, 'pool fills past the held-back head')
  assert.ok(pool.every((row) => row.id.startsWith('live-')), 'no held-back row leaks')
  assert.deepEqual(pool.map((row) => row.id), live.slice(0, 60).map((row) => row.id),
    'order preserved')
})

// ---- L1 invisible strip, category-based ----
test('L1 invisible specimens held both layers, category strip in JS', () => {
  for (const title of [
    '[te\u2063st] Gig', '[model pen\u2063ding] Gig', 'QA\u2063Rerun Gig',
    '[te\ufe00st] Gig', 'Gig [te\u2063st]',
  ]) assertHeldBothLayers(title)
  // Category samples JS-held (SQL parity for these
  // spellings is the declared JS-held/SQL-live residual,
  // safe direction; the specimen arms above are the SQL
  // half): invisible operators U+2061-2064, bidi
  // U+2066-2069/U+202A-202E, variation selectors
  // U+FE00-FE0E, Hangul fillers, format/control chars.
  for (const ch of ['\u2061', '\u2062', '\u2064', '\u2066', '\u2069',
    '\u202a', '\u202e', '\ufe01', '\ufe0e', '\u115f', '\u1160',
    '\u3164', '\uffa0', '\u0007', '\u0085', '\u00ad', '\u061c']) {
    const title = `[te${ch}st] Gig`
    assert.equal(titleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
    assert.equal(isPublicEventRow({ title }), false, `${JSON.stringify(title)} JS door holds`)
    assert.equal(savedRowTombstoned({ title }), true, `${JSON.stringify(title)} tombstone`)
    assert.equal(partnerTitleHeldBack(title), true, `${JSON.stringify(title)} partner JS held`)
  }
  for (const title of ['[Testing] Workshop', '[QAGOMA] After Dark', 'QA Testing Workshop']) {
    assertLiveBothLayers(title)
  }
})

// ---- L2 SQL parity / totals-vs-list ----
test('L2 totals are shaped counts; parity residuals declared precisely', () => {
  // Count-consistency mitigation, pinned at the source:
  // every printed total is the shaped row count, never a
  // raw SQL count, so a JS-held/SQL-live row shapes out
  // of list AND total together. The board raw count only
  // chooses the scan plan (exact vs page, totalExact
  // flags the lower bound); stats/SEO totals likewise.
  assert.ok(read('./board-feed.ts').includes('total: outcome.rows.length'),
    'board total is the shaped count')
  assert.ok(read('../app/api/events/stats/route.ts').includes('total: visible.length'),
    'stats total is the shaped count')
  assert.ok(read('./seo-server.ts').includes('const total = clean.length'),
    'SEO total is the shaped count')
  // Declared residual, JS-held/SQL-live (safe direction;
  // list and total both exclude via shaping, only a
  // SQL-only count such as the partner held-back count
  // or the board scan-plan raw count can include them):
  for (const title of ['QA-Rerun Gig', 'QA\tRerun Gig', '[te\u2066st] Gig',
    'QA-Automation Workshop']) {
    assert.equal(titleHeldBack(title), true, `${JSON.stringify(title)} JS held`)
    assert.equal(sqlHeldBack(title), false, `${JSON.stringify(title)} SQL-live declared`)
  }
  // Declared residual, SQL-held/JS-live (genuine title
  // missing from list AND total together - consistent,
  // wrong): the phrase contains arms carry no word
  // boundary, so "Private Partying" is SQL-held while JS
  // shows it. Named here so the class is pinned, not
  // discovered later; closing it needs boundary arms the
  // arm budget does not fund this slice.
  assert.equal(titleHeldBack('Private Partying Live'), false, 'JS live')
  assert.equal(sqlHeldBack('Private Partying Live'), true, 'SQL-held declared')
  // The genuine classes RED 811 closes are live in both
  // layers, so they enter list and total together.
  for (const title of ['QA Automation Workshop', 'QA Sample Sale',
    'QA Testing Workshop', '[Testing] Workshop']) {
    assertLiveBothLayers(title)
  }
})

// ---- L3 QA vocabulary: genuine industry live, synonyms held ----
test('L3 genuine QA-industry titles live both layers', () => {
  for (const title of [
    'QA Automation Workshop', 'QA Automation Masterclass', 'QA Automation Training',
    'QA Playwright Workshop', 'QA Playwright Masterclass', 'QA Playwright Training',
    'QA UAT Workshop', 'QA UAT Masterclass', 'QA UAT Training',
    'QA Staging Workshop', 'QA Staging Masterclass', 'QA Staging Training',
    'QA Sample Sale', 'Gig QA Automation Workshop', 'QA Automation Workshops',
    'QA Sample Sales',
    // Unmarked genuine titles were always live.
    'Automation Workshop', 'Playwright Training', 'UAT Workshop',
    'Staging Masterclass', 'Sample Sale', 'QA Training', 'QA Workshop',
  ]) assertLiveBothLayers(title)
  // The same industry words in fixture shape stay held.
  for (const title of [
    'QA Automation Gig', 'QA Playwright Gig', 'QA UAT Gig', 'QA Staging Gig',
    'QA Sample Gig', 'QA Automation Rerun', 'Gig QA Automation Night',
  ]) assertHeldBothLayers(title)
  // A rescued occurrence does not rescue a second fixture
  // occurrence in the same title (JS); SQL rescue is
  // title-level, so that compound title is JS-held /
  // SQL-live, the safe direction, declared here.
  assert.equal(titleHeldBack('QA Automation Workshop QA Rerun Gig'), true,
    'second fixture occurrence still holds in JS')
})

test('L3 fixture synonyms held in fixture shape only', () => {
  for (const title of [
    'QA Mock Gig', 'QA Fake Gig', 'QA Canary Gig', 'QA Synthetic Gig',
    'QA Seed Gig', 'QA Seeds Gig', 'QA Dry Run Gig', 'QA Dry-Run Gig',
    'QA Lorem Gig', 'Gig QA Mock Night', 'Q A Mock Gig', 'QA Mock2 Gig',
    'QA Fakes Gig',
  ]) assertHeldBothLayers(title)
  for (const title of [
    'Mock Gig', 'Fake Gig', 'Canary Gig', 'Synthetic Gig', 'Seed Gig',
    'Dry Run Gig', 'Lorem Ipsum Gig', 'QA Seedling Gig', 'Mock Interview Night',
  ]) assertLiveBothLayers(title)
})

// ---- L4 census scan extension (tripwire, not census) ----
test('L4 LIKE builder scan catches static bypass shapes', () => {
  // Extended scanner (RED 811 L4): unicode-escaped
  // identifiers, concatenated computed keys, getters,
  // member assignment, defineProperty/Reflect.set and
  // shorthand reassignment join the RED 809 shapes
  // (computed/template keys, shorthand, multiline).
  // Declared boundary, honestly: this is a tripwire on
  // source shapes in the three builder files, not a
  // census proof - a runtime-constructed key (variable
  // key, spread of a computed object) or a value built
  // in another file is outside it; the executed arm
  // collection in red804/red805 and this file covers
  // the generated arms themselves.
  const LIKE_KEYS = new Set(['contains', 'startsWith', 'endsWith'])
  const unescapedLikeValues = (rawSrc: string): string[] => {
    const src = rawSrc
      .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/\\u([0-9a-fA-F]{4})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\\x([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    const bad: string[] = []
    const check = (raw: string) => {
      const value = raw.trim()
      if (value.startsWith('escapeLikePattern(') || value.startsWith('likeSafe(')) return
      if (value.startsWith('string')) return // type position, not an arm
      const literal = value.match(/^(['"])((?:(?!\1).)*)\1/)
      if (!(literal && !/[%_\\]/.test(literal[2]))) bad.push(value)
    }
    // Plain and computed keys, concatenated keys included.
    for (const m of src.matchAll(/(?:\b(?:contains|startsWith|endsWith)|\[\s*['"`](?:contains|startsWith|endsWith)['"`]\s*\])\s*:\s*\n?\s*([^\n,]+)/g)) {
      check(m[1])
    }
    for (const m of src.matchAll(/\[\s*((?:(['"`])[^'"`]*\2\s*\+\s*)+(['"`])[^'"`]*\3)\s*\]\s*:\s*\n?\s*([^\n,]+)/g)) {
      const parts = [...m[1].matchAll(/(['"`])([^'"`]*)\1/g)].map((x) => x[2])
      if (LIKE_KEYS.has(parts.join(''))) check(m[4])
    }
    // Getters: get contains() { return raw } and the
    // computed spelling.
    for (const m of src.matchAll(/\bget\s+(?:contains|startsWith|endsWith|\[\s*['"`](?:contains|startsWith|endsWith)['"`]\s*\])\s*\(\s*\)\s*\{\s*return\s+([^\n}]+)/g)) {
      check(m[1])
    }
    // Member assignment: x.contains = raw, x['contains']
    // = raw, x['cont' + 'ains'] = raw.
    for (const m of src.matchAll(/\.(?:contains|startsWith|endsWith)\s*=(?!=|=>)\s*([^\n;]+)/g)) {
      check(m[1])
    }
    for (const m of src.matchAll(/\[\s*['"`](?:contains|startsWith|endsWith)['"`]\s*\]\s*=(?!=|=>)\s*([^\n;]+)/g)) {
      check(m[1])
    }
    for (const m of src.matchAll(/\[\s*((?:(['"`])[^'"`]*\2\s*\+\s*)+(['"`])[^'"`]*\3)\s*\]\s*=(?!=|=>)\s*([^\n;]+)/g)) {
      const parts = [...m[1].matchAll(/(['"`])([^'"`]*)\1/g)].map((x) => x[2])
      if (LIKE_KEYS.has(parts.join(''))) check(m[4])
    }
    // defineProperty / Reflect.set with a literal key.
    for (const m of src.matchAll(/Object\s*\.\s*defineProperty\s*\([^,]+,\s*['"`](?:contains|startsWith|endsWith)['"`]\s*,\s*\{[^}]*?value\s*:\s*([^\n,}]+)/g)) {
      check(m[1])
    }
    for (const m of src.matchAll(/Reflect\s*\.\s*set\s*\([^,]+,\s*['"`](?:contains|startsWith|endsWith)['"`]\s*,\s*([^\n)]+)\)/g)) {
      check(m[1])
    }
    // Shorthand, reassignment-aware: the last assignment
    // to the name before the shorthand use must be an
    // escaping call.
    for (const m of src.matchAll(/[{,]\s*(contains|startsWith|endsWith)\s*(?=[,}])/g)) {
      const name = m[1]
      const before = src.slice(0, m.index)
      const assignments = [...before.matchAll(
        new RegExp(String.raw`(?:^|[;\n{])\s*(?:const|let|var)?\s*${name}\s*=(?!=|=>)\s*([^\n;]+)`, 'g'))]
      const last = assignments[assignments.length - 1]?.[1]?.trim() ?? ''
      if (!last.startsWith('escapeLikePattern(') && !last.startsWith('likeSafe(')) {
        bad.push(`shorthand ${name}`)
      }
    }
    return bad
  }
  // Self-check fixtures: every extended shape really scans.
  const caught: Array<[string, string]> = [
    ['{ title: { \\u0063ontains: rawValue } }', 'unicode-escaped identifier'],
    ["{ title: { ['\\u0063ontains']: rawValue } }", 'unicode-escaped string key'],
    ["{ title: { ['cont' + 'ains']: rawValue } }", 'concatenated computed key'],
    ['const x = { get contains() { return rawValue } }', 'getter'],
    ["const x = { get ['startsWith']() { return rawValue } }", 'computed getter'],
    ['x.contains = rawValue', 'member assignment'],
    ["x['contains'] = rawValue", 'bracket member assignment'],
    ["x['cont' + 'ains'] = rawValue", 'concatenated member assignment'],
    ["Object.defineProperty(x, 'contains', { value: rawValue })", 'defineProperty'],
    ["Reflect.set(x, 'contains', rawValue)", 'Reflect.set'],
    ['let contains = escapeLikePattern(raw)\ncontains = rawValue\nconst x = { title: { contains } }',
      'shorthand reassignment'],
    ['{ title: { contains } }', 'shorthand unescaped'],
  ]
  for (const [src, label] of caught) {
    assert.ok(unescapedLikeValues(src).length >= 1, `${label} caught`)
  }
  const clean: Array<[string, string]> = [
    ["{ title: { ['cont' + 'ains']: escapeLikePattern(raw) } }", 'concatenated key escaped'],
    ['x.contains = escapeLikePattern(raw)', 'member assignment escaped'],
    ["Reflect.set(x, 'contains', escapeLikePattern(raw))", 'Reflect.set escaped'],
    ['const contains = escapeLikePattern(raw)\nconst x = { title: { contains } }',
      'shorthand from escaping call'],
    ["{ title: { contains: 'plain' } }", 'wildcard-free literal'],
  ]
  for (const [src, label] of clean) {
    assert.deepEqual(unescapedLikeValues(src), [], `${label} passes`)
  }
  for (const file of ['./title-judgement.ts', './community-shared.ts', './partner-scope.ts']) {
    assert.deepEqual(unescapedLikeValues(read(file)), [], `${file} LIKE values escaped`)
  }
  // Census boundary is declared as a tripwire (RED 811 L4).
  const surfaces = read('./public-surfaces.test.ts')
  assert.match(surfaces, /Declared boundary \(accurate as of RED 811 L4\)/)
  assert.match(surfaces, /TRIPWIRE/)
})

// ---- L5 age-tail / organiser variants, both ways ----
test('L5 age tails judge, adult and decade forms stay public', () => {
  const judged: Array<[string, string]> = [
    ['Trinity Tigers Band U12ABCD', 'the school Tigers Band U12ABCD'],
    ['Trinity Tigers Band Division 1ABC', 'the school Tigers Band Division 1ABC'],
    ['Trinity Tigers Band Year 7A', 'the school Tigers Band Year 7A'],
    ['Trinity Tigers Band Grade 7B', 'the school Tigers Band Grade 7B'],
    ['Trinity Tigers Band Yr 7', 'the school Tigers Band Yr 7'],
    ['Trinity Tigers Band U-12', 'the school Tigers Band U-12'],
    ['Trinity Tigers Band Under 12s', 'the school Tigers Band Under 12s'],
    ['Trinity Tigers Band 12&Under', 'the school Tigers Band 12&Under'],
    ['Trinity Tigers Band Year 7/8', 'the school Tigers Band Year 7/8'],
    ['trinitytigersbandyear7a', 'the school Tigers Band Year 7A'],
    ['trinitytigersbandu12abcd', 'the school Tigers Band U12ABCD'],
    ['trinitytigersbanddivision1abc', 'the school Tigers Band Division 1ABC'],
    ['trinitytigersbandyr7', 'the school Tigers Band Yr 7'],
  ]
  for (const [name, shown] of judged) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(isSchoolEnsembleOrganiser(name), false, `${name} age wins over ensemble`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    assert.equal(publicOrganiserName(name), shown, `${name} generalises`)
    assert.equal(redactCommunityPublic({ organiserName: name, title: 'Gig' }).organiserName, null,
      `${name} withheld in redaction`)
  }
  for (const name of [
    // Adult club, no institution head: the division tail
    // never generalises a bare club name.
    'Rovers Division 1AB', 'Rovers Division 1ABC',
    'Trinity Tigers Band U40', 'Trinity Tigers Band Under 40',
    'Trinity Tigers Band 80s Night', 'Trinity Tigers Band 10s Night',
    'Trinity Tigers Band Year 2026', 'trinitytigersbandu40',
  ]) {
    assert.equal(isSchoolTeamOrganiser(name), false, `${name} public`)
    assert.equal(schoolContentTreatment({ organiserName: name }), false, `${name} no treatment`)
    assert.equal(publicOrganiserName(name), name, `${name} unchanged`)
  }
})

test('L5 organiser second mentions sanitised in every spelling', () => {
  const judged: Array<[string, string]> = [
    ['Holy Cross Tigers Holy Cross U12', 'the school Tigers U12'],
    ["Holy Cross Tigers Holy Cross's U12", 'the school Tigers U12'],
    ['Holy Cross Tigers (Holy Cross) U12', 'the school Tigers U12'],
    ['Holy Cross Tigers "Holy Cross" U12', 'the school Tigers U12'],
    ['Holy Cross Tigers HC U12', 'the school Tigers U12'],
    ['Holy Cross Tigers H.C. U12', 'the school Tigers U12'],
    // Third mention: two repeats, and a repeat beside a
    // different institution, all strip.
    ['Holy Cross Tigers Holy Cross Holy Cross U12', 'the school Tigers U12'],
    ['Holy Cross Tigers St Joseph Holy Cross U12', 'the school Tigers U12'],
  ]
  for (const [name, shown] of judged) {
    assert.equal(isSchoolTeamOrganiser(name), true, `${name} judges`)
    assert.equal(schoolContentTreatment({ organiserName: name }), true, `${name} treatment`)
    const out = publicOrganiserName(name)
    assert.equal(out, shown, `${name} generalises without the repeat`)
    assert.ok(out && !/holy cross|st joseph|\bHC\b/i.test(out),
      `${name} no raw institution in output`)
  }
})

// ---- Collections Allow + cache keys ----
test('collections 405s all carry Allow, cache keys bumped (RED 811)', () => {
  const collections = read('../app/api/app/v1/me/collections/route.ts')
  for (const method of ['PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    assert.match(collections,
      new RegExp(`export async function ${method}\\(\\) \\{ return json\\(\\{ error: 'Method not allowed', code: 'method_not_allowed' \\}, \\{ status: 405, headers: \\{ Allow: 'GET, HEAD, POST' \\} \\}\\) \\}`),
      `${method} 405 carries Allow inline (census-provable)`)
  }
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
