import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { LOCAL_IMPORT_BATCH_SIZE, LOCAL_IMPORT_MAX_BATCH_ATTEMPTS, dedupeRowFacts, groupDedupeRows, localImportWindowFingerprint, localImportWindowMark, parseLocalImportWindowMark, planBucketDrafts, planLocalImportBatch, priorCandidateKeys, windowFor, type DedupeGroupRow, type DedupeRowFacts, type PriorSeriesListing } from './local-import'
import { addDaysStr, diffDays, localDupKey, occurrences, todayIn } from './local-shared'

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
  assert.deepEqual(pages, [25, 50, 62], 'batches of 25, 25, then the last 12')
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

/** Facts built exactly as dedupeLocalListings builds them: production windowFor, one window per city. */
function factsFor(rows: readonly DedupeGroupRow[]): Map<string, DedupeRowFacts> {
  const facts = new Map<string, DedupeRowFacts>()
  const windows = new Map<string, readonly [string, string]>()
  for (const r of rows) {
    let w = windows.get(r.city)
    if (!w) { w = windowFor(r.city); windows.set(r.city, w) }
    facts.set(r.id, dedupeRowFacts(r, w[0], w[1]))
  }
  return facts
}

/**
 * The pre-fix pair test, verbatim in behaviour: both rows' occurrences
 * recomputed per comparison, window taken from the candidate row's
 * city (the old grouping called sharesDate(k, r, r.city)).
 */
function referenceSharesDate(k: DedupeGroupRow, r: DedupeGroupRow): boolean {
  const [from, to] = windowFor(r.city)
  const mine = new Set(occurrences(k, from, to))
  return occurrences(r, from, to).some((x) => mine.has(x))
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
const linkCount = (m: Map<string, string[]>) => [...m.values()].flat().length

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
    // A weekly that starts before the window and straddles its edge.
    dedupeTestRow({ startDate: d(-14), recurrence: 'WEEKLY', recurUntil: d(28) }),
    // A 41-day span: occurrences() caps at 31 dates, so the span's tail
    // (past d(31)) is invisible to the pair test in both implementations.
    dedupeTestRow({ startDate: d(1), endDate: d(41) }),
    dedupeTestRow({ startDate: d(20) }),
    dedupeTestRow({ startDate: d(35) }),
    // Same title/suburb/city but a different start time: a different group entirely.
    dedupeTestRow({ startDate: d(7), startTime: '10:00' }),
    // Same title in another city: a different group.
    dedupeTestRow({ city: 'Melbourne', suburb: 'Fitzroy', startDate: d(7) }),
    // Entirely before the window: no in-window dates, can never link.
    dedupeTestRow({ startDate: d(-30) }),
    // An organiser submission (null sourceName) sorts ahead of imports in its group.
    dedupeTestRow({ startDate: d(21), sourceName: null }),
    dedupeTestRow({ startDate: d(21) }),
    // Fortnightly twins in their own group.
    dedupeTestRow({ title: 'Glebe Markets', suburb: 'Glebe', startTime: '10:00', startDate: d(9), recurrence: 'FORTNIGHTLY', recurUntil: d(37) }),
    dedupeTestRow({ title: 'Glebe Markets', suburb: 'Glebe', startTime: '10:00', startDate: d(9), recurrence: 'FORTNIGHTLY', recurUntil: d(37) }),
    // Monthly-nth twins in their own group.
    dedupeTestRow({ title: 'Surry Hills Markets', suburb: 'Surry Hills', startTime: '10:00', startDate: d(12), recurrence: 'MONTHLY_NTH' }),
    dedupeTestRow({ title: 'Surry Hills Markets', suburb: 'Surry Hills', startTime: '10:00', startDate: d(12), recurrence: 'MONTHLY_NTH' }),
  ]
  const grouping = groupDedupeRows(rows, factsFor(rows))
  assert.equal(grouping.braked, false)
  assert.deepEqual(linkEntries(grouping.links), linkEntries(referenceDedupeLinks(rows)), 'identical links, identical kept rows, identical order')
  assert.ok(grouping.links.size >= 4, 'the fixture actually produces links across several groups')
  assert.ok(linkCount(grouping.links) >= 6, 'the fixture actually links several copies')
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
  const pattern = (i: number) => { const start = addDaysStr(today, i % 170); return { startDate: start, endDate: addDaysStr(start, 1) } }
  const rows: DedupeGroupRow[] = []
  for (let i = 0; i < 400; i++) rows.push(dedupeTestRow(pattern(i)))
  const factsStartedAt = Date.now()
  const facts = factsFor(rows)
  const factsMs = Date.now() - factsStartedAt
  const startedAt = Date.now()
  const grouping = groupDedupeRows(rows, facts)
  const elapsed = Date.now() - startedAt
  assert.equal(grouping.braked, false, 'the optimised phase must not need its own brake at real-world scale')
  assert.ok(grouping.links.size > 0, 'the overlapping pattern produces links')
  assert.ok(elapsed < 5_000, `grouping took ${elapsed}ms`)
  assert.ok(factsMs < 5_000, `fact precompute took ${factsMs}ms`)
  // Same pattern at a size the verbatim reference can recompute quickly:
  // decisions must still be identical, not merely fast.
  const smaller = Array.from({ length: 120 }, (_, i) => dedupeTestRow(pattern(i)))
  assert.deepEqual(linkEntries(groupDedupeRows(smaller, factsFor(smaller)).links), linkEntries(referenceDedupeLinks(smaller)), 'decisions identical at 120 rows of the same pattern')
})

test('the brake defers a pathological group without changing decisions for the rows it did examine', () => {
  const today = todayIn('Australia/Sydney')
  const rows: DedupeGroupRow[] = []
  // 300 rows entirely before the window (no in-window dates, never
  // linked), refreshed most recently so the group sort examines them
  // first and the kept list grows to full size.
  for (let i = 0; i < 300; i++) rows.push(dedupeTestRow({ startDate: addDaysStr(today, -400 - i), updatedAt: new Date(1_800_000_000_000 + i * 1000) }))
  // Then a 300-copy cluster on one in-window date: in the unbraked
  // algorithm the first copy examined is kept and the other 299 link
  // to it — real links the brake will have to defer mid-cluster.
  for (let i = 0; i < 300; i++) rows.push(dedupeTestRow({ startDate: addDaysStr(today, 10), updatedAt: new Date(1_700_000_000_000 + i * 1000) }))
  // Clock: the phase starts at 0; the first brake check (at 256 rows
  // examined) sees 5s elapsed and does not trip; the second (at 512)
  // sees 25s and trips — before row 512 is processed, so 511 rows are
  // examined: all 300 dateless rows, then 211 cluster copies, of which
  // the first is kept and 210 link.
  const times = [0, 5_000, 25_000]
  let tick = 0
  const grouping = groupDedupeRows(rows, factsFor(rows), { brakeMs: 20_000, now: () => times[Math.min(tick++, times.length - 1)] })
  assert.equal(grouping.braked, true, 'the tripped brake reports itself')
  const reference = referenceDedupeLinks(rows)
  assert.equal(linkCount(reference), 299, 'the unbraked algorithm links the whole cluster but one')
  assert.equal(linkCount(grouping.links), 210, 'the braked run links only the copies it examined before the brake')
  const [canon, brakedIds] = [...grouping.links.entries()][0]
  assert.deepEqual(brakedIds, reference.get(canon)?.slice(0, brakedIds.length), 'the links it did decide are exactly the unbraked decisions, in order — the rest are deferred, not changed')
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

// ---------- cross-run recurrence: planBucketDrafts ----------

let priorSeq = 0
function priorListing(patch: Partial<PriorSeriesListing> & { startDate: string }): PriorSeriesListing {
  priorSeq++
  return { id: `prior-${priorSeq}`, sourceKey: `import:prior-${priorSeq}`, endDate: null, recurrence: 'NONE', recurUntil: null, startTime: '09:00', ...patch }
}

test('four Saturdays arriving in four separate runs collapse into one weekly plan', () => {
  // The Salamanca pattern: each December Saturday was imported by a
  // different batched window, so each became its own one-off listing.
  // The run that sees the last Saturday must recognise the series
  // from the three listings the earlier runs left behind.
  const d5 = priorListing({ startDate: '2026-12-05' })
  const d12 = priorListing({ startDate: '2026-12-12' })
  const d19 = priorListing({ startDate: '2026-12-19' })
  const plan = planBucketDrafts(['2026-12-26'], [d19, d5, d12])
  assert.equal(plan.weekly, true)
  assert.deepEqual(plan.chainDates, ['2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26'])
  assert.equal(plan.hasPriorWeekly, false)
  assert.equal(plan.convertFromId, d5.id, 'the earliest one-off in the chain becomes the series listing')
})

test('a gap in the prior dates bounds the chain to the contiguous run', () => {
  // Dec 12 is missing, so Dec 5 is a separate earlier one-off beyond
  // the gap; the chain is the contiguous run that contains the
  // in-scan date: Dec 19 + Dec 26, the two-date threshold.
  const d19 = priorListing({ startDate: '2026-12-19' })
  const plan = planBucketDrafts(['2026-12-26'], [priorListing({ startDate: '2026-12-05' }), d19])
  assert.equal(plan.weekly, true)
  assert.deepEqual(plan.chainDates, ['2026-12-19', '2026-12-26'])
  assert.equal(plan.convertFromId, d19.id)
  // With nothing contiguous at all, the bucket stays one-off.
  const alone = planBucketDrafts(['2026-12-26'], [priorListing({ startDate: '2026-12-05' })])
  assert.equal(alone.weekly, false, 'a lone prior a fortnight and a gap away starts no chain')
  assert.equal(alone.convertFromId, null)
})

test('genuinely distinct one-offs at the same venue are not merged', () => {
  // Saturdays a fortnight apart each side: real one-offs that happen
  // to share a venue and weekday, with no weekly run between them.
  const plan = planBucketDrafts(['2026-12-26'], [priorListing({ startDate: '2026-11-28' }), priorListing({ startDate: '2026-12-12' })])
  assert.equal(plan.weekly, false, 'gaps of 14 and 14 days are not a weekly chain')
  const single = planBucketDrafts(['2026-12-26'], [priorListing({ startDate: '2026-12-12' })])
  assert.equal(single.weekly, false, 'one prior date a fortnight back is not a series')
})

test('a prior listing on another weekday neither joins nor breaks the chain', () => {
  const sat12 = priorListing({ startDate: '2026-12-12' })
  const sat19 = priorListing({ startDate: '2026-12-19' })
  const thu24 = priorListing({ startDate: '2026-12-24' })
  const plan = planBucketDrafts(['2026-12-26'], [sat12, thu24, sat19])
  assert.equal(plan.weekly, true)
  assert.deepEqual(plan.chainDates, ['2026-12-12', '2026-12-19', '2026-12-26'])
  assert.equal(plan.convertFromId, sat12.id)
})

test('an in-scan weekly chain is never demoted by a stray prior date', () => {
  const plan = planBucketDrafts(['2026-12-05', '2026-12-12'], [priorListing({ startDate: '2026-11-21' })])
  assert.equal(plan.weekly, true, 'the two in-scan Saturdays already prove the run')
  assert.deepEqual(plan.chainDates, ['2026-12-05', '2026-12-12'], 'the stray a fortnight before the chain does not extend it')
})

test('a contiguous prior one-off extends an in-scan chain and is converted', () => {
  const d5 = priorListing({ startDate: '2026-12-05' })
  const plan = planBucketDrafts(['2026-12-12', '2026-12-19'], [d5])
  assert.equal(plan.weekly, true)
  assert.deepEqual(plan.chainDates, ['2026-12-05', '2026-12-12', '2026-12-19'])
  assert.equal(plan.convertFromId, d5.id)
})

test('an existing weekly listing carries the series and is never truncated', () => {
  const weekly = priorListing({ startDate: '2026-12-05', recurrence: 'WEEKLY', recurUntil: '2027-01-09' })
  const plan = planBucketDrafts(['2026-12-19'], [weekly])
  assert.equal(plan.weekly, true)
  assert.equal(plan.hasPriorWeekly, true)
  assert.equal(plan.convertFromId, null, 'the weekly listing is refreshed by its own key, not converted')
  assert.deepEqual(plan.chainDates, ['2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26', '2027-01-02', '2027-01-09'], 'the chain runs to the listing\u2019s recurUntil, so the refresh keeps every future date')
})

test('a finished weekly series does not swallow a later one-off', () => {
  const weekly = priorListing({ startDate: '2026-12-05', recurrence: 'WEEKLY', recurUntil: '2026-12-12' })
  const plan = planBucketDrafts(['2027-01-02'], [weekly])
  assert.equal(plan.weekly, false, 'the series ended Dec 12; a lone date three weeks later starts no chain')
  assert.equal(plan.hasPriorWeekly, true)
  assert.equal(plan.convertFromId, null)
})

test('no priors: behaviour is exactly the old in-scan rule', () => {
  assert.equal(planBucketDrafts(['2026-12-26'], []).weekly, false)
  const plan = planBucketDrafts(['2026-12-05', '2026-12-12'], [])
  assert.equal(plan.weekly, true)
  assert.deepEqual(plan.chainDates, ['2026-12-05', '2026-12-12'])
  assert.equal(plan.convertFromId, null)
  assert.equal(planBucketDrafts(['2026-12-05', '2026-12-19'], []).weekly, false, 'a 14-day in-scan gap was never weekly')
})

test('a stray same-weekday one-off beyond a gap cannot poison the series', () => {
  // An unrelated Saturday one-off at the same venue a fortnight before
  // the series starts: it sits beyond a missing Saturday (Dec 5), so
  // the contiguous chain is Dec 12 onward and the stray stays out.
  const stray = priorListing({ startDate: '2026-11-28' })
  const d12 = priorListing({ startDate: '2026-12-12' })
  const d19 = priorListing({ startDate: '2026-12-19' })
  const plan = planBucketDrafts(['2026-12-26'], [stray, d12, d19])
  assert.equal(plan.weekly, true)
  assert.deepEqual(plan.chainDates, ['2026-12-12', '2026-12-19', '2026-12-26'])
  assert.equal(plan.convertFromId, d12.id)
  assert.deepEqual(plan.linkIds, [d19.id])
})

test('a prior one-off fills a gap between two in-scan dates', () => {
  const d12 = priorListing({ startDate: '2026-12-12' })
  const plan = planBucketDrafts(['2026-12-05', '2026-12-19'], [d12])
  assert.equal(plan.weekly, true)
  assert.deepEqual(plan.chainDates, ['2026-12-05', '2026-12-12', '2026-12-19'])
  assert.equal(plan.convertFromId, d12.id, 'the middle one-off becomes the series listing; its dates move to the chain')
})

test('a future one-off neither breaks nor extends the chain', () => {
  // Jan 9 is already imported (the source published ahead) but Jan 2
  // is not: as a one-off after the last in-scan date it is not
  // evidence about this scan's series and stays out entirely.
  const plan = planBucketDrafts(['2026-12-26'], [
    priorListing({ startDate: '2026-12-05' }),
    priorListing({ startDate: '2026-12-12' }),
    priorListing({ startDate: '2026-12-19' }),
    priorListing({ startDate: '2027-01-09' }),
  ])
  assert.equal(plan.weekly, true)
  assert.deepEqual(plan.chainDates, ['2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26'])
  // And it cannot stretch an in-scan chain's recurUntil either.
  const stretched = planBucketDrafts(['2026-12-05', '2026-12-12'], [priorListing({ startDate: '2026-12-19' })])
  assert.equal(stretched.weekly, true)
  assert.deepEqual(stretched.chainDates, ['2026-12-05', '2026-12-12'])
})

test('a weekly series older than the lookback keeps its real start date', () => {
  const weekly = priorListing({ startDate: '2026-10-03', recurrence: 'WEEKLY', recurUntil: '2026-12-26' })
  const plan = planBucketDrafts(['2026-12-26'], [weekly])
  assert.equal(plan.weekly, true)
  assert.equal(plan.chainDates[0], '2026-10-03', 'the refreshed listing keeps the start it already had')
  assert.equal(plan.chainDates[plan.chainDates.length - 1], '2026-12-26')
})

test('linkIds names the in-chain one-offs at the bucket time, and only those', () => {
  const d5 = priorListing({ startDate: '2026-12-05' })
  const d12 = priorListing({ startDate: '2026-12-12' })
  const d19 = priorListing({ startDate: '2026-12-19' })
  const plan = planBucketDrafts(['2026-12-26'], [d5, d12, d19], { startTime: '09:00' })
  assert.equal(plan.convertFromId, d5.id)
  assert.deepEqual(plan.linkIds, [d12.id, d19.id], 'the remaining copies link to the converted listing')
  // A copy at a different start time is a different session: the
  // chain still forms on dates, but that copy neither converts nor
  // links (the dedupe key, which includes the time, agrees).
  const otherTime = priorListing({ startDate: '2026-12-19', startTime: '10:00' })
  const timed = planBucketDrafts(['2026-12-26'], [d5, d12, otherTime], { startTime: '09:00' })
  assert.equal(timed.weekly, true)
  assert.deepEqual(timed.chainDates, ['2026-12-05', '2026-12-12', '2026-12-19', '2026-12-26'])
  assert.equal(timed.convertFromId, d5.id)
  assert.deepEqual(timed.linkIds, [d12.id])
})

test('a fortnightly prior is a deliberate pattern, not one-off evidence', () => {
  const fortnightly = priorListing({ startDate: '2026-12-05', recurrence: 'FORTNIGHTLY', recurUntil: '2026-12-19' })
  const plan = planBucketDrafts(['2026-12-12'], [fortnightly])
  assert.equal(plan.weekly, false, 'its start date alone must not pair with an in-scan date into a weekly chain')
  assert.equal(plan.hasPriorWeekly, false)
})

test('two one-offs exactly seven days apart plan weekly -- the two-date threshold the in-scan rule has always used', () => {
  const plan = planBucketDrafts(['2026-12-26'], [priorListing({ startDate: '2026-12-19' })])
  assert.equal(plan.weekly, true)
  assert.deepEqual(plan.chainDates, ['2026-12-19', '2026-12-26'])
})

test('prior candidate keys cover the weekly key and every anchor a prior draft could have used', () => {
  const g = 'humanitix|Hobart|salamanca market|convention centre'
  const k = (...p: string[]) => createHash('sha1').update(p.join('|')).digest('hex').slice(0, 20)
  const keys = priorCandidateKeys(g, 6, ['2026-12-26'])
  assert.ok(keys.includes(`import:${k(g, '6')}`), 'the bucket weekly key')
  assert.ok(keys.includes(`import:${k(g, 'once', '2026-12-26')}`), 'the in-scan date itself')
  assert.ok(keys.includes(`import:${k(g, 'once', '2026-11-28')}`), 'the lookback edge')
  assert.ok(keys.includes(`import:${k(g, 'once', '2027-01-26')}`), 'a span anchored a month after the last in-scan date')
  assert.equal(new Set(keys).size, keys.length, 'no duplicate keys')
  assert.equal(keys.length, 61, 'one weekly key plus one once-key per day in the window')
})

test('a weekly series longer than the display recurrence cap still refreshes whole', () => {
  // occurrences() caps a run at MAX_RECUR_DAYS (182) for display; the
  // planner must not inherit that cap. A year-round market listed
  // since last December, re-scanned on a single December Saturday:
  // the plan is the full run, start and recurUntil intact.
  const weekly = priorListing({ startDate: '2025-12-06', recurrence: 'WEEKLY', recurUntil: '2026-12-26' })
  const plan = planBucketDrafts(['2026-12-26'], [weekly])
  assert.equal(plan.weekly, true, 'a single in-scan date on the run is recognised, not filed as a fresh one-off')
  assert.equal(plan.chainDates[0], '2025-12-06')
  assert.equal(plan.chainDates[plan.chainDates.length - 1], '2026-12-26')
  assert.ok(plan.chainDates.length > 40, `the full 55-week run is in the chain (${plan.chainDates.length} dates), not a 182-day slice`)
  for (let i = 1; i < plan.chainDates.length; i++) assert.equal(diffDays(plan.chainDates[i - 1], plan.chainDates[i]), 7)
})

test('in-scan dates split by an unfillable gap plan no weekly draft', () => {
  const plan = planBucketDrafts(['2026-12-05', '2026-12-26'], [])
  assert.equal(plan.weekly, false, 'Dec 12 and Dec 19 are missing and no prior fills them: the two clusters are not one series this scan can prove')
})

test('a prior weekly bridges two in-scan clusters', () => {
  const weekly = priorListing({ startDate: '2026-11-28', recurrence: 'WEEKLY', recurUntil: '2026-12-19' })
  const plan = planBucketDrafts(['2026-12-05', '2026-12-19'], [weekly])
  assert.equal(plan.weekly, true)
  assert.deepEqual(plan.chainDates, ['2026-11-28', '2026-12-05', '2026-12-12', '2026-12-19'], 'the weekly run supplies the Dec 12 date neither cluster has')
  assert.equal(plan.hasPriorWeekly, true)
  assert.equal(plan.convertFromId, null)
})

test('with a weekly already carrying the series, in-chain one-offs link to it', () => {
  const weekly = priorListing({ startDate: '2026-12-05', recurrence: 'WEEKLY', recurUntil: '2026-12-26' })
  const strayCopy = priorListing({ startDate: '2026-12-12' })
  const plan = planBucketDrafts(['2026-12-26'], [weekly, strayCopy])
  assert.equal(plan.weekly, true)
  assert.equal(plan.hasPriorWeekly, true)
  assert.equal(plan.convertFromId, null, 'nothing converts: the weekly listing is the series home')
  assert.deepEqual(plan.linkIds, [strayCopy.id], 'the duplicate one-off on a series date links to the weekly listing')
})

test('a weekly run ending the week before the segment still restores its start', () => {
  // The run ended Nov 21, one-offs carried Nov 28 onward, and the
  // lookback starts Nov 28: no week is missing anywhere, so the
  // series is one — the refreshed listing keeps the run's start.
  const weekly = priorListing({ startDate: '2026-09-05', recurrence: 'WEEKLY', recurUntil: '2026-11-21' })
  const n28 = priorListing({ startDate: '2026-11-28' })
  const d5 = priorListing({ startDate: '2026-12-05' })
  const d12 = priorListing({ startDate: '2026-12-12' })
  const d19 = priorListing({ startDate: '2026-12-19' })
  const plan = planBucketDrafts(['2026-12-26'], [weekly, n28, d5, d12, d19])
  assert.equal(plan.weekly, true)
  assert.equal(plan.chainDates[0], '2026-09-05')
  assert.equal(plan.chainDates[plan.chainDates.length - 1], '2026-12-26')
  assert.equal(plan.hasPriorWeekly, true)
  assert.equal(plan.convertFromId, null)
  assert.deepEqual(plan.linkIds, [n28.id, d5.id, d12.id, d19.id], 'the one-offs that carried the series link to the weekly listing')
  // But a run that ended a fortnight before the segment has a real
  // missing week: no restoration, the chain starts at the segment.
  const ended = priorListing({ startDate: '2026-09-05', recurrence: 'WEEKLY', recurUntil: '2026-11-14' })
  const gapped = planBucketDrafts(['2026-12-26'], [ended, n28, d5, d12, d19])
  assert.equal(gapped.weekly, true)
  assert.equal(gapped.chainDates[0], '2026-11-28')
})
