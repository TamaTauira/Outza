import assert from 'node:assert/strict'
import test from 'node:test'
import { LOCAL_IMPORT_BATCH_SIZE, LOCAL_IMPORT_MAX_BATCH_ATTEMPTS, dedupeRowFacts, groupDedupeRows, localImportWindowFingerprint, localImportWindowMark, parseLocalImportWindowMark, planLocalImportBatch, type DedupeGroupRow, type DedupeRowFacts } from './local-import'
import { addDaysStr, localDupKey, occurrences, todayIn } from './local-shared'
import { cityDef } from './cities'

test('window fingerprint is a sweep-id-shaped hash of the draft set, not its order', () => {
  const a = localImportWindowFingerprint(['import:aaa', 'import:bbb', 'import:ccc'])
  assert.match(a, /^[0-9a-f]{40}$/, 'sha1 hex fits the watermark sweep id (40 chars, alphanumeric)')
  assert.equal(a, localImportWindowFingerprint(['import:ccc', 'import:aaa', 'import:bbb']), 'row re-saves re-sort the window between runs; the set is what matters')
  assert.notEqual(a, localImportWindowFingerprint(['import:aaa', 'import:bbb']), 'a draft leaving the set changes the fingerprint')
  assert.notEqual(a, localImportWindowFingerprint(['import:aaa', 'import:bbb', 'import:ddd']), 'a draft joining the set changes the fingerprint')
  assert.equal(localImportWindowFingerprint([]), localImportWindowFingerprint([]), 'the empty window is stable')
})

test('batch plan starts at zero when there is no matching stored progress', () => {
  const plan = planLocalImportBatch({ total: 62, page: 40, attempts: 1, fingerprintMatches: false })
  assert.equal(plan.start, 0)
  assert.equal(plan.end, LOCAL_IMPORT_BATCH_SIZE)
  assert.equal(plan.attempts, 0)
  assert.equal(plan.skipSuspect, false)
  assert.equal(plan.completesWindow, false)
})

test('batch plan resumes at the stored page and caps the batch', () => {
  const plan = planLocalImportBatch({ total: 62, page: 25, attempts: 0, fingerprintMatches: true })
  assert.equal(plan.start, 25)
  assert.equal(plan.end, 50)
  assert.equal(plan.completesWindow, false)
  const last = planLocalImportBatch({ total: 62, page: 50, attempts: 0, fingerprintMatches: true })
  assert.equal(last.end, 62)
  assert.equal(last.completesWindow, true)
  const small = planLocalImportBatch({ total: 3, page: 0, attempts: 0, fingerprintMatches: true })
  assert.equal(small.end, 3)
  assert.equal(small.completesWindow, true)
})

test('batch plan treats a stored page past the end of the window as a reset', () => {
  const plan = planLocalImportBatch({ total: 10, page: 40, attempts: 0, fingerprintMatches: true })
  assert.equal(plan.start, 0)
  assert.equal(plan.end, 10)
})

test('batch plan at a fully processed window has nothing to do and nothing to skip', () => {
  const plan = planLocalImportBatch({ total: 62, page: 62, attempts: LOCAL_IMPORT_MAX_BATCH_ATTEMPTS, fingerprintMatches: true })
  assert.equal(plan.start, 62)
  assert.equal(plan.end, 62)
  assert.equal(plan.skipSuspect, false)
  assert.equal(plan.completesWindow, true)
})

test('a draft that stalls the threshold of consecutive invocations is skipped, then the window can finish', () => {
  // The caller stores plan.attempts + 1 as an attempt marker before the
  // batch; a death leaves it in place, a completed draft resets it to 0.
  // Simulate two deaths at draft index 50 of 62 (the 2026-11-29 shape).
  let stored = { page: 50, attempts: 0 }
  for (let death = 0; death < LOCAL_IMPORT_MAX_BATCH_ATTEMPTS; death++) {
    const plan = planLocalImportBatch({ total: 62, page: stored.page, attempts: stored.attempts, fingerprintMatches: true })
    assert.equal(plan.skipSuspect, false, `death ${death + 1}: no skip yet`)
    assert.equal(plan.start, 50)
    stored = { page: plan.start, attempts: plan.attempts + 1 } // marker written, invocation dies at draft 50
  }
  const plan = planLocalImportBatch({ total: 62, page: stored.page, attempts: stored.attempts, fingerprintMatches: true })
  assert.equal(plan.skipSuspect, true)
  assert.equal(plan.start, 51, 'the suspect is behind the page now')
  assert.equal(plan.attempts, 0, 'the counter restarts for the new page')
  assert.equal(plan.end, 62)
  assert.equal(plan.completesWindow, true, 'the rest of the window can complete in the same invocation')
})

test('a single stall does not skip: progress past the draft resets the count', () => {
  const first = planLocalImportBatch({ total: 62, page: 50, attempts: 1, fingerprintMatches: true })
  assert.equal(first.skipSuspect, false)
  assert.equal(first.attempts, 1, 'the surviving attempt count is carried into the plan')
})

test('window mark round-trips the window start and the fingerprint prefix inside the sweep id', () => {
  const fingerprint = localImportWindowFingerprint(['import:aaa', 'import:bbb'])
  const mark = localImportWindowMark(1_795_900_000, fingerprint)
  assert.equal(mark.length, 40, 'the mark exactly fills the watermark sweep id')
  assert.match(mark, /^[0-9a-f]{40}$/, 'digits and hex survive the watermark sanitisation untouched')
  const parsed = parseLocalImportWindowMark(mark, 1_795_900_000 + 3_600)
  assert.equal(parsed?.windowStartSec, 1_795_900_000)
  assert.equal(parsed?.fingerprintPrefix, fingerprint.slice(0, 30))
  assert.equal(parseLocalImportWindowMark(null, 1_795_900_000), null)
  assert.equal(parseLocalImportWindowMark('', 1_795_900_000), null, 'a legacy empty sweep id is no mark')
  assert.equal(parseLocalImportWindowMark('z'.repeat(40), 1_795_900_000), null, 'a non-mark sweep id is ignored')
  assert.equal(parseLocalImportWindowMark(localImportWindowMark(1, fingerprint), 1_795_900_000), null, 'an implausibly old start is not a mark')
  assert.equal(parseLocalImportWindowMark(localImportWindowMark(1_795_900_000 + 200_000, fingerprint), 1_795_900_000), null, 'a start far in the future is not a mark')
})

/**
 * Mirrors the caller's persist protocol in importLocalFromBoard: before
 * draft i the invocation stores a marker (i, attemptsAt(i) + 1) — where
 * attemptsAt is the plan's attempts for the batch's first draft and 0
 * after any completion — and completing draft i stores (i + 1, 0). A
 * death leaves the marker in place. Returns the stored state and whether
 * the window completed.
 */
function runInvocation(stored: { page: number; attempts: number }, total: number, dieAt: number | null) {
  const plan = planLocalImportBatch({ total, page: stored.page, attempts: stored.attempts, fingerprintMatches: true })
  let state = { page: stored.page, attempts: stored.attempts }
  if (plan.skipSuspect) state = { page: plan.start, attempts: 0 }
  for (let i = plan.start; i < plan.end; i++) {
    state = { page: i, attempts: (i === plan.start ? plan.attempts : 0) + 1 }
    if (dieAt === i) return { state, completed: false, skippedSuspect: plan.skipSuspect }
    state = { page: i + 1, attempts: 0 }
  }
  return { state, completed: state.page >= total, skippedSuspect: plan.skipSuspect }
}

test('a poison draft mid-batch is skipped after exactly two deaths, wherever it sits', () => {
  // Window of 62, progress already at 25, draft index 30 kills every
  // invocation that reaches it (the marker-before-each-draft protocol:
  // a marker written only at batch start would leave the first death
  // at a mid-batch draft uncounted, needing a third death).
  let stored = { page: 25, attempts: 0 }
  let run = runInvocation(stored, 62, 30)
  assert.deepEqual(run.state, { page: 30, attempts: 1 }, 'first death: marker for draft 30 survives')
  stored = run.state
  run = runInvocation(stored, 62, 30)
  assert.deepEqual(run.state, { page: 30, attempts: 2 }, 'second death at the same page')
  stored = run.state
  run = runInvocation(stored, 62, null)
  assert.equal(run.skippedSuspect, true, 'third invocation skips the suspect')
  assert.equal(run.state.page, 56, 'and finishes its batch past it')
  stored = run.state
  run = runInvocation(stored, 62, null)
  assert.equal(run.completed, true, 'the window completes on the next invocation')
})

test('a healthy window walks to completion in batch-sized invocations', () => {
  let stored = { page: 0, attempts: 0 }
  const pages: number[] = []
  for (let n = 0; n < 5; n++) {
    const run = runInvocation(stored, 62, null)
    stored = run.state
    pages.push(stored.page)
    if (run.completed) break
  }
  assert.deepEqual(pages, [25, 50, 62])
})

// ---------- dedupe grouping: precomputed facts + wall-clock brake ----------

let dedupeSeq = 0
function dedupeTestRow(patch: Partial<DedupeGroupRow> & { startDate: string }): DedupeGroupRow {
  dedupeSeq++
  return {
    id: `row-${dedupeSeq}`,
    title: 'Paddington Markets',
    suburb: 'Paddington',
    city: 'Sydney',
    startTime: '09:00',
    sourceName: 'Eventbrite',
    updatedAt: new Date(1_700_000_000_000 + dedupeSeq * 1000),
    endDate: null,
    recurrence: 'NONE',
    recurUntil: null,
    ...patch,
  }
}

/** Mirrors windowFor in local-import.ts (not exported): today in the city's zone, plus 180 days. */
const testWindow = (city: string) => { const t = todayIn(cityDef(city).tz); return [t, addDaysStr(t, 180)] as const }

function factsFor(rows: readonly DedupeGroupRow[]): Map<string, DedupeRowFacts> {
  const facts = new Map<string, DedupeRowFacts>()
  const windows = new Map<string, readonly [string, string]>()
  for (const r of rows) {
    let w = windows.get(r.city)
    if (!w) { w = testWindow(r.city); windows.set(r.city, w) }
    facts.set(r.id, dedupeRowFacts(r, w[0], w[1]))
  }
  return facts
}

/** The pre-fix pair test, verbatim in behaviour: both rows' occurrences recomputed per comparison. */
function referenceSharesDate(a: DedupeGroupRow, b: DedupeGroupRow): boolean {
  const [from, to] = testWindow(a.city)
  const mine = new Set(occurrences(a, from, to))
  return occurrences(b, from, to).some((x) => mine.has(x))
}

/** The pre-fix grouping, verbatim in behaviour: same key, same sort, same kept/twin walk, no brake. */
function referenceDedupeLinks(input: readonly DedupeGroupRow[]): Map<string, string[]> {
  const groups = new Map<string, DedupeGroupRow[]>()
  for (const r of input) { const k = `${localDupKey(r)}|${r.startTime}`; groups.set(k, [...(groups.get(k) ?? []), r]) }
  const links = new Map<string, string[]>()
  for (const list of groups.values()) {
    if (list.length < 2) continue
    list.sort((a, b) => Number(a.sourceName != null) - Number(b.sourceName != null) || b.updatedAt.getTime() - a.updatedAt.getTime())
    const kept: DedupeGroupRow[] = []
    for (const r of list) {
      const twin = kept.find((k) => referenceSharesDate(k, r))
      if (twin) links.set(twin.id, [...(links.get(twin.id) ?? []), r.id])
      else kept.push(r)
    }
  }
  return links
}

const linkEntries = (m: Map<string, string[]>) => [...m.entries()]

test('dedupe grouping decisions match the pre-fix recomputation on a mixed fixture', () => {
  const today = todayIn('Australia/Sydney')
  const d = (n: number) => addDaysStr(today, n)
  const rows: DedupeGroupRow[] = [
    // Same key, same single date: one copy links to the kept row.
    dedupeTestRow({ startDate: d(7) }),
    dedupeTestRow({ startDate: d(7) }),
    // Same key, a date nothing else is on.
    dedupeTestRow({ startDate: d(14) }),
    // A multi-day span overlapping other rows' dates.
    dedupeTestRow({ startDate: d(6), endDate: d(8) }),
    // A weekly recurring on the same weekday as the first rows.
    dedupeTestRow({ startDate: d(7), recurrence: 'WEEKLY', recurUntil: d(35) }),
    // A weekly on a different weekday.
    dedupeTestRow({ startDate: d(8), recurrence: 'WEEKLY', recurUntil: d(36) }),
    // Same title/suburb/city but a different start time: a different group entirely.
    dedupeTestRow({ startDate: d(7), startTime: '10:00' }),
    // Same title in another city: a different group.
    dedupeTestRow({ city: 'Melbourne', suburb: 'Fitzroy', startDate: d(7) }),
    // Entirely before the window: no in-window dates, can never link.
    dedupeTestRow({ startDate: addDaysStr(today, -30) }),
    // An organiser submission (null sourceName) sorts ahead of imports in its group.
    dedupeTestRow({ startDate: d(21), sourceName: null }),
    dedupeTestRow({ startDate: d(21) }),
  ]
  const grouping = groupDedupeRows(rows, factsFor(rows))
  assert.equal(grouping.braked, false)
  assert.deepEqual(linkEntries(grouping.links), linkEntries(referenceDedupeLinks(rows)), 'identical links, identical kept rows, identical order')
  assert.ok(grouping.links.size >= 3, 'the fixture actually produces links')
  assert.ok([...grouping.links.values()].flat().length >= 4, 'the fixture actually links several copies')
})

test('a large same-key group of non-overlapping rows completes fast and links nothing', () => {
  const today = todayIn('Australia/Sydney')
  const rows: DedupeGroupRow[] = []
  // Two-day spans three days apart: no two rows share a date, and all 60
  // fit inside the 180-day window — the shape that used to cost ~g²/2
  // full occurrences() recomputations with a fresh Intl.DateTimeFormat
  // apiece.
  for (let i = 0; i < 60; i++) {
    const start = addDaysStr(today, 3 * i)
    rows.push(dedupeTestRow({ startDate: start, endDate: addDaysStr(start, 1) }))
  }
  const startedAt = Date.now()
  const grouping = groupDedupeRows(rows, factsFor(rows))
  const elapsed = Date.now() - startedAt
  assert.equal(grouping.braked, false)
  assert.equal(grouping.links.size, 0)
  assert.equal(grouping.comparisons, (60 * 59) / 2, 'the full pairwise walk still happens — just on precomputed facts, not recomputations')
  assert.ok(elapsed < 5_000, `grouping took ${elapsed}ms`)
  assert.deepEqual(linkEntries(referenceDedupeLinks(rows)), [], 'the unbraked algorithm links nothing here either')
})

test('a census-scale same-key group (400 rows) finishes well inside the brake', () => {
  const today = todayIn('Australia/Sydney')
  const rows: DedupeGroupRow[] = []
  for (let i = 0; i < 400; i++) {
    const start = addDaysStr(today, i % 170)
    rows.push(dedupeTestRow({ startDate: start, endDate: addDaysStr(start, 1) }))
  }
  const factsStartedAt = Date.now()
  const facts = factsFor(rows)
  const factsMs = Date.now() - factsStartedAt
  const startedAt = Date.now()
  const grouping = groupDedupeRows(rows, facts)
  const elapsed = Date.now() - startedAt
  assert.equal(grouping.braked, false, 'the optimised phase must not need its own brake at real-world scale')
  assert.ok(elapsed < 5_000, `grouping took ${elapsed}ms`)
  assert.ok(factsMs < 5_000, `fact precompute took ${factsMs}ms`)
})

test('the brake defers a pathological group without changing decisions for the rows it did examine', () => {
  const today = todayIn('Australia/Sydney')
  const rows: DedupeGroupRow[] = []
  // A cluster of ten copies on one date, refreshed most recently so the
  // group sort examines them first: nine link to the first kept row.
  for (let i = 0; i < 10; i++) rows.push(dedupeTestRow({ startDate: addDaysStr(today, 10), updatedAt: new Date(1_800_000_000_000 + i * 1000) }))
  // Then 300 rows that share no date with anything: two-day spans three
  // days apart (most fall outside the window — still examined, still
  // never linked, exactly as the unbraked algorithm treats them).
  for (let i = 0; i < 300; i++) {
    const start = addDaysStr(today, 30 + 3 * i)
    rows.push(dedupeTestRow({ startDate: start, endDate: addDaysStr(start, 1), updatedAt: new Date(1_700_000_000_000 + i * 1000) }))
  }
  let ticks = 0
  const grouping = groupDedupeRows(rows, factsFor(rows), { brakeMs: 20_000, now: () => (ticks++ === 0 ? 0 : 1_000_000) })
  assert.equal(grouping.braked, true, 'the tripped brake reports itself')
  assert.ok(grouping.comparisons < (310 * 309) / 2, 'grouping stopped early instead of walking the whole group')
  assert.deepEqual(linkEntries(grouping.links), linkEntries(referenceDedupeLinks(rows)), 'links decided before the brake are exactly the unbraked decisions; the unexamined tail contributes none either way')
})

test('grouping reports group sizes by the dedupe key', () => {
  const today = todayIn('Australia/Sydney')
  const rows: DedupeGroupRow[] = [
    dedupeTestRow({ startDate: addDaysStr(today, 3) }),
    dedupeTestRow({ startDate: addDaysStr(today, 4) }),
    dedupeTestRow({ startDate: addDaysStr(today, 5) }),
    dedupeTestRow({ startTime: '10:00', startDate: addDaysStr(today, 3) }),
  ]
  const grouping = groupDedupeRows(rows, factsFor(rows))
  assert.equal(grouping.groupCount, 2, 'start time is part of the key')
  assert.equal(grouping.topGroups[0].size, 3)
  assert.ok(grouping.topGroups[0].key.endsWith('|09:00'), 'sizes are reported under the code\u2019s normalised key, start time included')
})
