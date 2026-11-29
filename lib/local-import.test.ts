import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { LOCAL_IMPORT_BATCH_SIZE, LOCAL_IMPORT_MAX_BATCH_ATTEMPTS, dedupeRowFacts, firstUnprocessedKey, groupDedupeRows, localImportWindowMark, parseLocalImportWindowMark, planBucketDrafts, planLocalImportBatch, priorCandidateKeys, windowFor, type DedupeGroupRow, type DedupeRowFacts, type PriorSeriesListing } from './local-import'
import { addDaysStr, diffDays, localDupKey, occurrences, todayIn } from './local-shared'

/** Draft keys in ascending order: `import:` + a zero-padded 20-digit suffix, so index order is sort order. */
const draftKeys = (n: number, step = 1, from = 0) => Array.from({ length: n }, (_, i) => `import:${String((from + i) * step).padStart(20, '0')}`)

test('batch plan starts at zero when there is no stored progress', () => {
  const plan = planLocalImportBatch({ keys: draftKeys(62), resumeKey: null, attempts: 0 })
  assert.equal(plan.start, 0)
  assert.equal(plan.end, LOCAL_IMPORT_BATCH_SIZE)
  assert.equal(plan.attempts, 0)
  assert.equal(plan.skipSuspect, false)
  assert.equal(plan.completesWindow, false)
})

test('batch plan resumes after the stored key and caps the batch', () => {
  const keys = draftKeys(62)
  const plan = planLocalImportBatch({ keys, resumeKey: keys[24], attempts: 0 })
  assert.equal(plan.start, 25)
  assert.equal(plan.end, 50)
  assert.equal(plan.completesWindow, false)
  const last = planLocalImportBatch({ keys, resumeKey: keys[49], attempts: 0 })
  assert.equal(last.end, 62)
  assert.equal(last.completesWindow, true)
  const small = planLocalImportBatch({ keys: draftKeys(3), resumeKey: null, attempts: 0 })
  assert.equal(small.end, 3)
  assert.equal(small.completesWindow, true)
})

test('batch plan at a fully processed window has nothing to do and nothing to skip', () => {
  const keys = draftKeys(62)
  const plan = planLocalImportBatch({ keys, resumeKey: keys[61], attempts: 0 })
  assert.equal(plan.start, 62)
  assert.equal(plan.end, 62)
  assert.equal(plan.skipSuspect, false)
  assert.equal(plan.completesWindow, true)
})

test('progress survives the draft set changing between invocations', () => {
  // Window of 62 drafts (even suffixes); the first invocation finished
  // the 25 lowest. Before the next invocation the set churns the way
  // the source chunks churn it: drafts leave and join on BOTH sides of
  // the resume key. The old fingerprint design reset progress to zero
  // here; keyed progress must resume at the first unprocessed draft.
  const before = draftKeys(62, 2)
  const resumeKey = before[24]
  const after = before.filter((_, i) => i !== 0 && i !== 1 && i !== 2) // three processed drafts leave
  after.push(`import:${'0'.repeat(19)}1`, `import:${'0'.repeat(19)}3`) // two join below the resume key
  after.push(`import:${'0'.repeat(18)}49`) // one joins just above it
  after.sort()
  const plan = planLocalImportBatch({ keys: after, resumeKey, attempts: 0 })
  assert.equal(after[plan.start], `import:${'0'.repeat(18)}49`, 'the first unprocessed draft is the one that joined above the resume key — not draft zero')
  assert.equal(plan.start, 24, 'the 22 surviving processed drafts plus the 2 below-key joiners are all behind the resume point')
  assert.equal(plan.skipSuspect, false)
})

test('a draft that stalls the threshold of consecutive invocations is skipped, then the window can finish', () => {
  // The caller stores an attempt marker naming the draft before it
  // runs; a death leaves the marker in place, a completed draft is
  // stored with zero attempts. Simulate two deaths at key index 50.
  const keys = draftKeys(62)
  let stored = { resumeKey: keys[49], attempts: 0 }
  for (let death = 0; death < LOCAL_IMPORT_MAX_BATCH_ATTEMPTS; death++) {
    const plan = planLocalImportBatch({ keys, resumeKey: stored.resumeKey, attempts: stored.attempts })
    assert.equal(plan.skipSuspect, false, `death ${death + 1}: no skip yet`)
    assert.equal(plan.start, 50)
    stored = { resumeKey: keys[plan.start], attempts: plan.attempts + 1 } // marker written, invocation dies at draft 50
  }
  const plan = planLocalImportBatch({ keys, resumeKey: stored.resumeKey, attempts: stored.attempts })
  assert.equal(plan.skipSuspect, true)
  assert.equal(plan.start, 51, 'the suspect is behind the resume point now')
  assert.equal(plan.attempts, 0, 'the counter restarts for the next draft')
  assert.equal(plan.end, 62)
  assert.equal(plan.completesWindow, true, 'the rest of the window can complete in the same invocation')
})

test('a single stall does not skip: the count stays bound to the stalled draft', () => {
  const keys = draftKeys(62)
  const plan = planLocalImportBatch({ keys, resumeKey: keys[50], attempts: 1 })
  assert.equal(plan.skipSuspect, false)
  assert.equal(plan.start, 50, 'an in-progress key resumes at itself, not after itself')
  assert.equal(plan.attempts, 1, 'the surviving attempt count is carried into the plan')
})

test('an attempt count dies with a suspect that leaves the set', () => {
  // The suspect aged out (or its bucket changed shape) between the
  // death and the next run: its count must not land on the innocent
  // draft that now sits after its key — even at the skip threshold.
  const keys = draftKeys(62)
  const gone = `import:${'0'.repeat(18)}2a` // sorts between keys[29] and keys[30]; not in the set
  const plan = planLocalImportBatch({ keys, resumeKey: gone, attempts: LOCAL_IMPORT_MAX_BATCH_ATTEMPTS })
  assert.equal(plan.skipSuspect, false)
  assert.equal(plan.attempts, 0)
  assert.equal(plan.start, 30, 'progress resumes at the first draft after the departed key')
  const done = planLocalImportBatch({ keys, resumeKey: gone, attempts: 0 })
  assert.equal(done.start, 30, 'a departed completed key resumes in the same place')
})

test('window mark round-trips the window start and the resume key inside the sweep id', () => {
  const mark = localImportWindowMark(1_795_900_000, 'import:0123456789abcdef0123')
  assert.equal(mark.length, 30, 'start (10 digits) + key suffix (20 hex) fits the watermark sweep id')
  assert.match(mark, /^[0-9a-f]{30}$/, 'digits and hex survive the watermark sanitisation untouched')
  const parsed = parseLocalImportWindowMark(mark, 1_795_900_000 + 3_600)
  assert.equal(parsed?.windowStartSec, 1_795_900_000)
  assert.equal(parsed?.resumeKey, 'import:0123456789abcdef0123')
  assert.equal(parsed?.checkedPrefix, null)
  // A completion-check rewind appends the first 8 hex of the draft
  // that caused it; the mark still fits and round-trips.
  const rewound = localImportWindowMark(1_795_900_000, 'import:0123456789abcdef0123', '89abcdef')
  assert.equal(rewound.length, 38)
  const parsedRewound = parseLocalImportWindowMark(rewound, 1_795_900_000 + 3_600)
  assert.equal(parsedRewound?.resumeKey, 'import:0123456789abcdef0123')
  assert.equal(parsedRewound?.checkedPrefix, '89abcdef')
  // A rewind before the window's first draft stores no key, only the
  // checked prefix — and still parses unambiguously.
  const bareRewound = parseLocalImportWindowMark(localImportWindowMark(1_795_900_000, '', '89abcdef'), 1_795_900_000 + 3_600)
  assert.equal(bareRewound?.resumeKey, null)
  assert.equal(bareRewound?.checkedPrefix, '89abcdef')
  assert.equal(parseLocalImportWindowMark(null, 1_795_900_000), null)
  assert.equal(parseLocalImportWindowMark('', 1_795_900_000), null, 'a legacy empty sweep id is no mark')
  assert.equal(parseLocalImportWindowMark('z'.repeat(40), 1_795_900_000), null, 'a non-mark sweep id is ignored')
  assert.equal(parseLocalImportWindowMark(localImportWindowMark(1, 'import:0123456789abcdef0123'), 1_795_900_000), null, 'an implausibly old start is not a mark')
  assert.equal(parseLocalImportWindowMark(localImportWindowMark(1_795_900_000 + 200_000, 'import:0123456789abcdef0123'), 1_795_900_000), null, 'a start far in the future is not a mark')
  // The pre-fix mark format (start + 30 fingerprint chars, 40 total)
  // is not a mark in the new shape: the window it belonged to restarts
  // once, safely, because every draft is an idempotent upsert.
  assert.equal(parseLocalImportWindowMark('1795900000' + 'a'.repeat(30), 1_795_900_000 + 3_600), null, 'a legacy fingerprint mark is not read as keyed progress')
  // A key in an unexpected shape stores no suffix: a window, no progress.
  const bare = parseLocalImportWindowMark(localImportWindowMark(1_795_900_000, 'some-other-key'), 1_795_900_000 + 3_600)
  assert.equal(bare?.windowStartSec, 1_795_900_000)
  assert.equal(bare?.resumeKey, null)
})

/**
 * Mirrors the caller's persist protocol in importLocalFromBoard: before
 * draft i the invocation stores a marker naming that draft (attempts
 * carried in for the batch's first draft, + 1), and completing draft i
 * stores the same key with 0. A death leaves the marker in place.
 * Returns the stored state, whether the window completed, and the keys
 * this invocation processed.
 */
function runKeyedInvocation(stored: { resumeKey: string | null; attempts: number }, keys: string[], dieAtKey: string | null) {
  const plan = planLocalImportBatch({ keys, resumeKey: stored.resumeKey, attempts: stored.attempts })
  let state = { resumeKey: stored.resumeKey, attempts: stored.attempts }
  if (plan.skipSuspect) state = { resumeKey: keys[plan.start - 1], attempts: 0 }
  const processed: string[] = []
  for (let i = plan.start; i < plan.end; i++) {
    state = { resumeKey: keys[i], attempts: (i === plan.start ? plan.attempts : 0) + 1 }
    if (dieAtKey === keys[i]) return { state, completed: false, skippedSuspect: plan.skipSuspect, processed }
    state = { resumeKey: keys[i], attempts: 0 }
    processed.push(keys[i])
  }
  return { state, completed: plan.end >= keys.length, skippedSuspect: plan.skipSuspect, processed }
}

test('a poison draft mid-batch is skipped after exactly two deaths, wherever it sits', () => {
  // Window of 62, progress already at 25, the draft at index 30 kills
  // every invocation that reaches it (the marker-before-each-draft
  // protocol: a marker written only at batch start would leave the
  // first death at a mid-batch draft uncounted, needing a third death).
  const keys = draftKeys(62)
  let stored = { resumeKey: keys[24], attempts: 0 }
  let run = runKeyedInvocation(stored, keys, keys[30])
  assert.deepEqual(run.state, { resumeKey: keys[30], attempts: 1 }, 'first death: the marker names draft 30 itself')
  stored = run.state
  run = runKeyedInvocation(stored, keys, keys[30])
  assert.deepEqual(run.state, { resumeKey: keys[30], attempts: 2 }, 'second death at the same draft')
  stored = run.state
  run = runKeyedInvocation(stored, keys, null)
  assert.equal(run.skippedSuspect, true, 'third invocation skips the suspect')
  assert.deepEqual(run.state, { resumeKey: keys[55], attempts: 0 }, 'and finishes its batch past it')
  stored = run.state
  run = runKeyedInvocation(stored, keys, null)
  assert.equal(run.completed, true, 'the window completes on the next invocation')
})

test('a crash mid-batch resumes at the crashed draft, not at zero and not past it', () => {
  const keys = draftKeys(62)
  let stored = { resumeKey: keys[24], attempts: 0 }
  const run = runKeyedInvocation(stored, keys, keys[41])
  assert.deepEqual(run.processed, keys.slice(25, 41), 'the drafts before the crash stay processed')
  const plan = planLocalImportBatch({ keys, resumeKey: run.state.resumeKey, attempts: run.state.attempts })
  assert.equal(plan.start, 41, 'the crashed draft is retried first')
  assert.equal(plan.attempts, 1)
})

test('a healthy window walks to completion in batch-sized invocations', () => {
  const keys = draftKeys(62)
  let stored = { resumeKey: null as string | null, attempts: 0 }
  const resumePoints: (string | null)[] = []
  for (let n = 0; n < 5; n++) {
    const run = runKeyedInvocation(stored, keys, null)
    stored = run.state
    resumePoints.push(stored.resumeKey)
    if (run.completed) break
  }
  assert.deepEqual(resumePoints, [keys[24], keys[49], keys[61]], 'batches of 25, 25, then the last 12')
})

test('a late-sorting draft is reached in bounded runs even when the set churns every run', () => {
  // The 2026-11-30 starvation shape: 159 drafts, and between every
  // pair of invocations the set changes (a processed low draft leaves,
  // a new lower draft joins) — the churn that reset the old
  // fingerprint-keyed progress to zero every single run. Keyed
  // progress must still advance a full batch per run and reach the
  // highest key (the Salamanca position) within ceil(159 / 25) runs.
  let keys = draftKeys(159, 1, 1000)
  const topKey = keys[keys.length - 1]
  let stored = { resumeKey: null as string | null, attempts: 0 }
  const processed = new Set<string>()
  let runs = 0
  let completed = false
  while (runs < 10 && !completed) {
    const run = runKeyedInvocation(stored, keys, null)
    stored = run.state
    for (const k of run.processed) processed.add(k)
    runs++
    completed = run.completed
    // Churn: the lowest draft leaves; a new, lower one joins.
    const minSuffix = Math.min(...keys.map((k) => Number(k.slice('import:'.length))))
    keys = keys.slice(1)
    keys.push(`import:${String(minSuffix - 1).padStart(20, '0')}`)
    keys.sort()
  }
  assert.ok(processed.has(topKey), `the highest draft was processed after ${runs} runs`)
  assert.ok(runs <= Math.ceil(159 / LOCAL_IMPORT_BATCH_SIZE), `reached in ${runs} runs, inside the un-churned bound`)
  assert.ok(completed, 'the window completes despite the churn')
})

test('completion check flags only owed drafts with no listing', () => {
  const facts = [
    { sourceKey: 'import:done', owed: true }, // walked: has a listing
    { sourceKey: 'import:joiner', owed: true }, // appeared below the resume point, never walked
    { sourceKey: 'import:resaved', owed: false }, // row re-saved during the window: owed next window
    { sourceKey: 'import:past', owed: false }, // past-dated: upsertDraft turns it away before any write
    { sourceKey: 'import:alsodone', owed: true },
  ]
  const existing = new Set(['import:done', 'import:alsodone'])
  assert.equal(firstUnprocessedKey(facts, existing), 'import:joiner', 'the first owed draft with no listing, in sorted order')
  assert.equal(firstUnprocessedKey(facts, new Set([...existing, 'import:joiner'])), null, 'no flag once every owed draft has a listing')
  assert.equal(firstUnprocessedKey([], existing), null)
})

/**
 * Mirrors the caller's completion protocol in importLocalFromBoard on
 * top of runKeyedInvocation's walk: an invocation that reaches the end
 * of the list runs the completion check; a flagged draft rewinds the
 * stored progress to just before it (remembering its key prefix), and
 * a draft flagged twice — the rewind's retry pass has walked it and
 * it still has no listing — completes the window anyway. `existing`
 * models the listings table: walking a draft adds its key, except
 * keys in `failForever`, whose upserts never leave one.
 */
function runGatedInvocation(
  stored: { resumeKey: string | null; attempts: number; checkedPrefix: string },
  keys: string[],
  existing: Set<string>,
  failForever: Set<string>,
) {
  const run = runKeyedInvocation(stored, keys, null)
  for (const k of run.processed) if (!failForever.has(k)) existing.add(k)
  let state = { resumeKey: run.state.resumeKey, attempts: run.state.attempts, checkedPrefix: stored.checkedPrefix }
  if (!run.completed) return { state, completed: false, rewoundFor: null as string | null }
  const failing = firstUnprocessedKey(keys.map((sourceKey) => ({ sourceKey, owed: true })), existing)
  if (!failing) return { state, completed: true, rewoundFor: null as string | null }
  const prefix = failing.slice('import:'.length, 'import:'.length + 8)
  if (state.checkedPrefix && prefix === state.checkedPrefix) {
    return { state, completed: true, rewoundFor: null as string | null } // second sighting: accept, with the caller's warning
  }
  const idx = keys.indexOf(failing)
  state = { resumeKey: idx <= 0 ? null : keys[idx - 1], attempts: 0, checkedPrefix: prefix }
  return { state, completed: false, rewoundFor: failing }
}

test('a weekly draft appearing below the resume point rewinds the window instead of being lost', () => {
  // The shape-change case: a bucket's one-offs are walked in
  // invocation 1; the listings that creates flip the bucket to a
  // weekly draft whose key sorts BELOW the resume point, on rows that
  // predate the window — the next window would never re-read them.
  const keys = draftKeys(30, 2) // even suffixes 0..58
  const weekly = `import:${'0'.repeat(18)}21` // sorts between keys[10] (20) and keys[11] (22)
  const existing = new Set<string>()
  const failForever = new Set<string>()
  let stored = { resumeKey: null as string | null, attempts: 0, checkedPrefix: '' }
  let run = runGatedInvocation(stored, keys, existing, failForever)
  assert.equal(run.completed, false)
  stored = run.state
  assert.equal(stored.resumeKey, keys[24], 'the first batch walked to key 24')
  // The flip: the weekly draft joins the set below the resume point.
  const withWeekly = [...keys, weekly].sort()
  run = runGatedInvocation(stored, withWeekly, existing, failForever)
  assert.equal(run.completed, false, 'the walk reached the end, but the window must not complete past the unprocessed weekly draft')
  assert.equal(run.rewoundFor, weekly)
  stored = run.state
  assert.equal(stored.resumeKey, keys[10], 'progress rewound to just before the weekly draft')
  run = runGatedInvocation(stored, withWeekly, existing, failForever)
  assert.equal(run.completed, true, 'the retry pass walks the weekly draft and the window completes')
  assert.ok(existing.has(weekly), 'the weekly draft was processed, not bypassed')
})

test('a draft whose upsert never leaves a listing rewinds once, then the window completes', () => {
  // The escape: a permanently erroring draft is walked, flagged,
  // rewound for, walked again — and then accepted, so it cannot hold
  // the window open forever.
  const keys = draftKeys(10)
  const broken = keys[5]
  const existing = new Set<string>()
  const failForever = new Set([broken])
  let stored = { resumeKey: null as string | null, attempts: 0, checkedPrefix: '' }
  let run = runGatedInvocation(stored, keys, existing, failForever)
  assert.equal(run.completed, false)
  assert.equal(run.rewoundFor, broken)
  stored = run.state
  run = runGatedInvocation(stored, keys, existing, failForever)
  assert.equal(run.completed, true, 'the second sighting completes the window (the caller logs a warning)')
  assert.equal(run.rewoundFor, null)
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
