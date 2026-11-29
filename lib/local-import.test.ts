import assert from 'node:assert/strict'
import test from 'node:test'
import { LOCAL_IMPORT_BATCH_SIZE, LOCAL_IMPORT_MAX_BATCH_ATTEMPTS, localImportWindowFingerprint, planLocalImportBatch } from './local-import'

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
