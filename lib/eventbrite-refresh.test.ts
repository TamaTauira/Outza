import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  EB_FRESH_POSITION,
  compareEbPositions,
  decodeEventbriteUnit,
  ebLeafResume,
  ebSweepEndPosition,
  ebSweepFinished,
  encodeEventbriteUnit,
  eventbritePreviousSweepOpen,
  eventbriteSweepPlan,
  eventbriteUnitCount,
  eventbriteWindowStarts,
  newEventbriteSweepId,
  packEventbriteLeaf,
  unpackEventbriteLeaf,
  type EbPosition,
} from './eventbrite-refresh'

// fetchEventbriteEvents used to restart its deterministic walk from
// the first city on every run and die at the source time budget, so
// events past the prefix were never re-verified. These pins hold the
// continuation: a run that stops mid-walk leaves a position the next
// run resumes from — past the first run's prefix.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const TODAY = '2026-12-03'
const STARTS = eventbriteWindowStarts(TODAY)

test('the window geometry matches the walk the source has always made', () => {
  assert.equal(STARTS.length, 24)
  assert.equal(STARTS[0], TODAY)
  assert.equal(STARTS[1], '2027-01-03')
  assert.equal(STARTS[STARTS.length - 1], '2028-11-15')
  // Units run cities × listings × windows, in walk order.
  assert.equal(eventbriteUnitCount(3, STARTS.length), 3 * 2 * 24)
  assert.deepEqual(decodeEventbriteUnit(encodeEventbriteUnit(2, 1, 5, STARTS.length), STARTS.length), { cityIdx: 2, listingIdx: 1, windowIdx: 5 })
  assert.equal(encodeEventbriteUnit(0, 1, 0, STARTS.length), STARTS.length, 'the free listing of city 0 follows its all-events windows')
})

test('leaf positions pack into the watermark integer and round-trip', () => {
  const windowStart = STARTS[3]
  const pos: EbPosition = { unit: 9, leafStart: '2027-03-15', leafEnd: '2027-03-20', nextPage: 7 }
  // windowStart is 2027-03-06 (today + 3*31d): leaf starts 9 days in, spans 5.
  assert.equal(windowStart, '2027-03-06')
  const packed = packEventbriteLeaf(pos, windowStart)
  assert.ok(packed > 0)
  assert.deepEqual(unpackEventbriteLeaf(packed, windowStart), { leafStart: '2027-03-15', leafEnd: '2027-03-20', nextPage: 7 })
  // The completion marker (start one day past a window-final leaf, zero span) round-trips too.
  const marker: EbPosition = { unit: 9, leafStart: '2027-04-06', leafEnd: '2027-04-06', nextPage: 1 }
  assert.deepEqual(unpackEventbriteLeaf(packEventbriteLeaf(marker, windowStart), windowStart), { leafStart: '2027-04-06', leafEnd: '2027-04-06', nextPage: 1 })
  // No leaf in the unit packs to 0, and 0 unpacks to no leaf.
  assert.equal(packEventbriteLeaf({ unit: 9, leafStart: null, leafEnd: null, nextPage: 1 }, windowStart), 0)
  assert.equal(unpackEventbriteLeaf(0, windowStart), null)
})

test('the previous sweep is open exactly when Moshtix would call it open', () => {
  assert.equal(eventbritePreviousSweepOpen({ more: true, unmarked: false }), true)
  assert.equal(eventbritePreviousSweepOpen({ more: false, unmarked: false }), false, 'a marked, completed sweep is closed')
  assert.equal(eventbritePreviousSweepOpen({ more: false, unmarked: true, partial: true }), true, 'an unmarked budget cut is still open')
  assert.equal(eventbritePreviousSweepOpen({ more: false, unmarked: true, partial: false }), false)
  assert.equal(eventbritePreviousSweepOpen(null), false)
})

const UNIT_COUNT = eventbriteUnitCount(9, STARTS.length)
const storedAt = (unit: number, leaf: EbPosition | null, sweepId: string | null = 'ebabc123') => ({
  unit,
  leaf: leaf && leaf.leafStart && leaf.leafEnd ? { leafStart: leaf.leafStart, leafEnd: leaf.leafEnd, nextPage: leaf.nextPage } : null,
  sweepId,
})

test('a second run resumes past the first run\'s prefix', () => {
  // Run 1 stopped inside unit 5, mid-leaf, with page 3 next.
  const endOfRun1: EbPosition = { unit: 5, leafStart: '2026-12-13', leafEnd: '2026-12-18', nextPage: 3 }
  const plan = eventbriteSweepPlan({
    todayKey: TODAY,
    storedDateKey: TODAY,
    stored: storedAt(endOfRun1.unit, endOfRun1),
    previousOpen: true,
    unitCount: UNIT_COUNT,
    nextSweepId: 'ebfresh999',
  })
  assert.equal(plan.continuation, true)
  assert.equal(plan.sweepId, 'ebabc123', 'a continuation keeps the open sweep\'s id')
  assert.deepEqual(plan.position, endOfRun1, 'run 2 starts exactly where run 1 stopped')

  // Inside the resume unit, every leaf before the resume point is
  // skipped unfetched, the resume leaf resumes at its next page, and
  // later leaves walk from page 1.
  assert.deepEqual(ebLeafResume(plan.position, 5, '2026-12-03', '2026-12-09'), { action: 'skip' })
  assert.deepEqual(ebLeafResume(plan.position, 5, '2026-12-10', '2026-12-12'), { action: 'skip' })
  assert.deepEqual(ebLeafResume(plan.position, 5, '2026-12-13', '2026-12-18'), { action: 'walk', fromPage: 3 })
  assert.deepEqual(ebLeafResume(plan.position, 5, '2026-12-19', '2026-12-25'), { action: 'walk', fromPage: 1 })
  // A leaf that merely contains the resume point (the split changed)
  // re-walks from page 1 rather than risking a skip.
  assert.deepEqual(ebLeafResume(plan.position, 5, '2026-12-03', '2026-12-31'), { action: 'walk', fromPage: 1 })
  // Other units are unaffected by the resume point.
  assert.deepEqual(ebLeafResume(plan.position, 6, '2026-12-03', '2026-12-09'), { action: 'walk', fromPage: 1 })
  assert.deepEqual(ebLeafResume(null, 5, '2026-12-03', '2026-12-09'), { action: 'walk', fromPage: 1 })
})

test('a fresh sweep starts when the previous one closed, the date rolled, or nothing was stored', () => {
  const stopped: EbPosition = { unit: 5, leafStart: '2026-12-13', leafEnd: '2026-12-18', nextPage: 3 }
  const base = { todayKey: TODAY, storedDateKey: TODAY, stored: storedAt(5, stopped), previousOpen: true, unitCount: UNIT_COUNT, nextSweepId: 'ebfresh999' }
  const closed = eventbriteSweepPlan({ ...base, previousOpen: false })
  assert.equal(closed.continuation, false)
  assert.deepEqual(closed.position, EB_FRESH_POSITION)
  assert.equal(closed.sweepId, 'ebfresh999', 'a fresh sweep takes a fresh id')

  const rolled = eventbriteSweepPlan({ ...base, storedDateKey: '2026-12-02' })
  assert.equal(rolled.continuation, false, 'a new Sydney date restarts the walk — the window geometry hangs off it')

  const outside = eventbriteSweepPlan({ ...base, stored: storedAt(UNIT_COUNT + 4, stopped) })
  assert.equal(outside.continuation, false, 'a stored unit outside today\'s walk cannot resume')

  const noProgress = eventbriteSweepPlan({ ...base, stored: storedAt(0, null) })
  assert.equal(noProgress.continuation, false, 'a stored cursor with no progress is a fresh sweep')

  const none = eventbriteSweepPlan({ ...base, stored: null, storedDateKey: null })
  assert.equal(none.continuation, false)

  assert.match(newEventbriteSweepId(1765000000000, 42), /^[a-z0-9]+$/, 'sweep ids stay inside the watermark/mark charset')
})

test('a failed page caps the saved position at the gap, however far the walk read', () => {
  const furthest: EbPosition = { unit: 9, leafStart: null, leafEnd: null, nextPage: 1 }
  const gap: EbPosition = { unit: 5, leafStart: '2026-12-13', leafEnd: '2026-12-18', nextPage: 3 }
  // Walk order: unit, then leaf start, then page; a unit not yet
  // entered precedes its leaves.
  assert.ok(compareEbPositions(gap, furthest) < 0)
  assert.ok(compareEbPositions({ unit: 5, leafStart: null, leafEnd: null, nextPage: 1 }, gap) < 0)
  assert.ok(compareEbPositions({ ...gap, nextPage: 4 }, gap) > 0)
  assert.equal(compareEbPositions(gap, gap), 0)
  // The persisted position is the gap, not the furthest read; with no
  // failure it is the furthest read.
  assert.deepEqual(ebSweepEndPosition(furthest, gap), gap)
  assert.deepEqual(ebSweepEndPosition(furthest, null), furthest)
  assert.deepEqual(ebSweepEndPosition(gap, furthest), gap, 'a failure past the furthest read cannot move the cursor forward')
  // And a run with a gap is never a finished sweep, even at the end
  // of the walk; neither is a budget-stopped one.
  assert.equal(ebSweepFinished({ unit: 432, leafStart: null, leafEnd: null, nextPage: 1 }, 432, false, null), true)
  assert.equal(ebSweepFinished({ unit: 432, leafStart: null, leafEnd: null, nextPage: 1 }, 432, false, gap), false)
  assert.equal(ebSweepFinished({ unit: 432, leafStart: null, leafEnd: null, nextPage: 1 }, 432, true, null), false)
  assert.equal(ebSweepFinished({ unit: 431, leafStart: null, leafEnd: null, nextPage: 1 }, 432, false, null), false)
})

test('the source wires the continuation end to end', () => {
  const src = read('./sources/eventbrite.ts')
  assert.match(src, /readJobMark\('eventbrite'\)/, 'the run reads its stored walk position')
  assert.match(src, /writeJobCursor\('eventbrite'/, 'the run persists its walk position')
  assert.match(src, /eventbriteSweepPlan\(/, 'the start position comes from the sweep plan')
  assert.match(src, /attachSweepProgress\(err/, 'a thrown run still carries its sweep progress')
  assert.match(src, /const more = !finished \|\| incomplete/, 'an unfinished or under-covered run still reads as more, never a completed sweep')
  assert.match(src, /EB_STOP_RESERVE_MS/, 'the walk stops cooperatively with headroom instead of dying at the budget')
  assert.match(src, /await sleep\(EB_DELAY_MS\)/, 'the 2s page delay is preserved')
  assert.match(src, /ebSweepFinished\(walk\.pos, unitCount, walk\.stopped, walk\.failedAt\)/, 'a run with a failed page never counts as a finished sweep')
  assert.match(src, /ebSweepEndPosition\(walk\.pos, walk\.failedAt\)/, 'the persisted cursor is capped at the earliest failed page')
  assert.ok((src.match(/ebNoteFailure\(walk/g) ?? []).length >= 2, 'both page-fetch failure sites record the gap')
  assert.match(src, /ebNoteFailure\(walk, start, end, resume\.action === 'walk' \? resume\.fromPage : 1\)/, 'a failed first page records the leaf\'s first unread page')
  assert.match(src, /ebNoteFailure\(walk, start, end, page\)/, 'a failed later page records that exact page as the gap')
})

test('a failure park survives the watermark with its provenance; a completion marker does not', () => {
  const windowStart = '2026-12-03'
  // The aliasing pair: a park at leaf [Dec 10, Dec 10] and the
  // completion marker for leaf [Dec 9, Dec 9] are the same coordinates.
  // Only the park may claim provenance — a run resumed at a completion
  // marker was never "sent back" to re-read the leaf it points at.
  const parked = packEventbriteLeaf({ unit: 0, leafStart: '2026-12-10', leafEnd: '2026-12-10', nextPage: 1, parked: true }, windowStart)
  assert.deepEqual(unpackEventbriteLeaf(parked, windowStart), { leafStart: '2026-12-10', leafEnd: '2026-12-10', nextPage: 1, parked: true })
  const marker = packEventbriteLeaf({ unit: 0, leafStart: '2026-12-10', leafEnd: '2026-12-10', nextPage: 1 }, windowStart)
  assert.deepEqual(unpackEventbriteLeaf(marker, windowStart), { leafStart: '2026-12-10', leafEnd: '2026-12-10', nextPage: 1 })
  assert.notEqual(parked, marker)
  // Provenance is encoded only for page-1 parks: a mid-leaf park packs
  // its real page and makes no provenance claim.
  const midLeaf = packEventbriteLeaf({ unit: 0, leafStart: '2026-12-10', leafEnd: '2026-12-12', nextPage: 5, parked: true }, windowStart)
  assert.deepEqual(unpackEventbriteLeaf(midLeaf, windowStart), { leafStart: '2026-12-10', leafEnd: '2026-12-12', nextPage: 5 })
  // The plan threads provenance into the resume position.
  const plan = eventbriteSweepPlan({
    todayKey: TODAY,
    storedDateKey: TODAY,
    stored: { unit: 3, leaf: unpackEventbriteLeaf(parked, windowStart), sweepId: 'eb-test' },
    previousOpen: true,
    unitCount: 432,
    nextSweepId: 'eb-next',
  })
  assert.equal(plan.continuation, true)
  assert.equal(plan.position.parked, true)
  assert.equal(plan.position.leafStart, '2026-12-10')
  const planFromMarker = eventbriteSweepPlan({
    todayKey: TODAY,
    storedDateKey: TODAY,
    stored: { unit: 3, leaf: unpackEventbriteLeaf(marker, windowStart), sweepId: 'eb-test' },
    previousOpen: true,
    unitCount: 432,
    nextSweepId: 'eb-next',
  })
  assert.equal(planFromMarker.position.parked, undefined)
})
