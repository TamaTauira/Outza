import assert from 'node:assert/strict'
import test from 'node:test'
import { LOCAL_IMPORT_BATCH_SIZE, LOCAL_IMPORT_MAX_BATCH_ATTEMPTS, localImportWindowFingerprint, localImportWindowMark, parseLocalImportWindowMark, planLocalImportBatch } from './local-import'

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
