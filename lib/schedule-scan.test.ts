import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  SCHEDULE_SCAN_PAGE,
  scheduleScanCursorFromMark,
  scheduleScanNextCursor,
  scheduleScanWhere,
} from './schedule-scan'

// The SCHEDULE_CONFLICT scan starved behind the shared quality budget
// (it ran as the last, budget-gated block of runVerificationPass) and
// re-judged a fixed nearest-200 window every pass. These pins hold
// the fix: the scan is budget-free, has its own cap accounting, and
// its window rotates through the whole 21 days via the job watermark.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const today = new Date('2026-12-03T00:00:00.000Z')
const horizon = new Date(today.getTime() + 21 * 86400000)
const row = (day: number, id: string) => ({ date: new Date(today.getTime() + day * 86400000), id })

test('the cursor comes from the watermark only when both halves are stored', () => {
  assert.equal(scheduleScanCursorFromMark(null), null)
  assert.equal(scheduleScanCursorFromMark({ at: null, sweepId: 'abc' }), null)
  assert.equal(scheduleScanCursorFromMark({ at: today, sweepId: null }), null)
  assert.equal(scheduleScanCursorFromMark({ at: today, sweepId: '' }), null)
  assert.deepEqual(scheduleScanCursorFromMark({ at: today, sweepId: 'cm123' }), { date: today, id: 'cm123' })
  assert.deepEqual(
    scheduleScanCursorFromMark({ at: today.toISOString(), sweepId: 'cm123' }),
    { date: today, id: 'cm123' },
  )
})

test('without a cursor the page filter is the plain live multi-day window', () => {
  const where = scheduleScanWhere(null, today, horizon)
  assert.deepEqual(where.date, { gte: today, lte: horizon })
  assert.deepEqual(where.endDate, { not: null })
  assert.equal(where.duplicateOfId, null)
  assert.equal(where.deletedAt, null)
  assert.ok(!('OR' in where), 'no resume filter without a cursor')
})

test('with a cursor the page filter resumes strictly after the last scanned row', () => {
  const cursor = { date: new Date(today.getTime() + 5 * 86400000), id: 'cm999' }
  const where = scheduleScanWhere(cursor, today, horizon)
  assert.deepEqual(where.OR, [
    { date: { gt: cursor.date } },
    { date: cursor.date, id: { gt: 'cm999' } },
  ])
})

test('a full page advances the cursor to its last row; a short page wraps the walk', () => {
  const full = Array.from({ length: SCHEDULE_SCAN_PAGE }, (_, i) => row(1, `id${String(i).padStart(4, '0')}`))
  assert.deepEqual(scheduleScanNextCursor(full), { date: full[full.length - 1].date, id: full[full.length - 1].id })
  assert.equal(scheduleScanNextCursor(full.slice(0, SCHEDULE_SCAN_PAGE - 1)), null, 'short page: window walked, wrap')
  assert.equal(scheduleScanNextCursor([]), null, 'empty page: wrap')
})

test('successive pages walk the window in order and wrap — no row is the permanent window', () => {
  // Simulate three passes over a 450-row window: 200 + 200 + 50.
  const all = Array.from({ length: 450 }, (_, i) => row(Math.floor(i / 50), `id${String(i).padStart(4, '0')}`))
  let cursor = scheduleScanCursorFromMark(null)
  const seen: string[] = []
  for (let pass = 0; pass < 3; pass++) {
    const mark = cursor
    const remaining = mark
      ? all.filter((r) => r.date > mark.date || (r.date.getTime() === mark.date.getTime() && r.id > mark.id))
      : all
    const page = remaining.slice(0, SCHEDULE_SCAN_PAGE)
    seen.push(...page.map((r) => r.id))
    cursor = scheduleScanNextCursor(page)
  }
  assert.equal(cursor, null, 'the third, short page wraps the walk')
  assert.deepEqual(seen, all.map((r) => r.id), 'every row judged exactly once across the three passes')
})

function functionBody(src: string, marker: string): string {
  const start = src.indexOf(marker)
  assert.ok(start >= 0, `expected ${marker} to exist`)
  const next = src.indexOf('\nexport ', start + marker.length)
  return src.slice(start, next === -1 ? undefined : next)
}

test('the scan itself carries no budget gate, and runVerificationPass runs it before its first gate', () => {
  const src = read('./verification-pass.ts')
  const scan = functionBody(src, 'export async function runScheduleConflictScan')
  assert.doesNotMatch(scan, /yieldIfBudget/, 'the scan must execute even when the ambient budget is exhausted')
  assert.match(scan, /SCHEDULE_FLAG_CAP/, 'the scan keeps its own flag cap')
  assert.doesNotMatch(scan, /(?<![A-Z_])FLAG_CAP/, 'the scan must not share the exception loop\'s FLAG_CAP')
  assert.match(scan, /scheduleScanWhere\(/, 'the scan reads its window through the rotating cursor filter')
  assert.match(scan, /writeJobCursor\('scheduleScan'/, 'the scan persists its walk position')

  const pass = functionBody(src, 'export async function runVerificationPass')
  const scanAt = pass.indexOf('runScheduleConflictScan(now)')
  const gateAt = pass.indexOf("yieldIfBudget('verification')")
  assert.ok(scanAt >= 0 && gateAt > scanAt, 'the scan runs before the pass\'s first budget return')
  assert.doesNotMatch(pass, /take: 200/, 'the old fixed nearest-200 scan window must be gone')
  assert.doesNotMatch(pass, /classifyScheduleConflict/, 'the classifier call now lives in the scan, not the pass body')
})

test('the quality pass runs the scan before every early return — no gate can starve it', () => {
  // Production logs (2026-11-29 → 2026-12-02) showed every quality run
  // returning at the duplicate scan's resume gate, so a scan placed at
  // the verification step — however budget-proof — still never ran.
  // The scan must execute at the top of runQualityPassInner, ahead of
  // the first early return and ahead of that gate.
  const src = read('./quality-pass.ts')
  const inner = src.indexOf('async function runQualityPassInner()')
  assert.ok(inner >= 0, 'quality-pass must keep runQualityPassInner')
  const scanAt = src.indexOf('runScheduleConflictScan(new Date())', inner)
  const firstBail = src.indexOf('return unfinished', inner)
  const dupGate = src.indexOf('if (scanned.resumeAfter)', inner)
  assert.ok(scanAt > inner, 'runQualityPassInner must execute the scan itself')
  assert.ok(firstBail === -1 || scanAt < firstBail, 'the scan runs before the pass\'s first early return')
  assert.ok(dupGate === -1 || scanAt < dupGate, 'the scan runs before the duplicate-scan resume gate')
  assert.match(src, /verification\.flagged \+= scheduleFlagged/, 'the opening scan\'s flags land in the pass tally')
})
