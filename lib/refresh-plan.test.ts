import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vercel from '../vercel.json'
import { SOURCE_NAMES } from './refresh'
import {
  HOURLY_SIDE_MINUTES,
  REFRESH_CHUNKS,
  REFRESH_CYCLE_WINDOW_MS,
  FINALIZE_POST_BUDGET_MS,
  LOCAL_IMPORT_BUDGET_MS,
  QUALITY_PASS_BUDGET_MS,
  SOURCE_BUDGET_MAX_MS,
  TOTALS_WARM_BUDGET_MS,
  assessRefreshCycle,
  postStepBudget,
  attachSweepProgress,
  burstIdleMinutes,
  isBudgetSkip,
  isPartialRefresh,
  readSweepProgress,
  refreshFailure,
  sweepFlagsFromLog,
  withSweepMark,
  type CycleLog,
} from './refresh-plan'

const NAMES = ['Ticketmaster', 'Frontier Touring']

function row(partial: Partial<CycleLog> & Pick<CycleLog, 'status'>): CycleLog {
  return {
    endedAt: new Date(),
    errors: null,
    eventsAdded: 3,
    startedAt: new Date(),
    ...partial,
  }
}

test('finalize post-steps stay well inside the 300s function limit', () => {
  assert.equal(postStepBudget(0), QUALITY_PASS_BUDGET_MS)
  assert.ok(QUALITY_PASS_BUDGET_MS <= FINALIZE_POST_BUDGET_MS)
  assert.ok(FINALIZE_POST_BUDGET_MS <= 180_000)
  assert.ok(300_000 - FINALIZE_POST_BUDGET_MS >= 90_000)
  assert.equal(REFRESH_CHUNKS.find((chunk) => chunk.finalize)?.budgetMs, FINALIZE_POST_BUDGET_MS)
  assert.equal(postStepBudget(QUALITY_PASS_BUDGET_MS), QUALITY_PASS_BUDGET_MS)
  assert.equal(postStepBudget(FINALIZE_POST_BUDGET_MS - 4_000), null)
  // The local import has its own invocation, budgeted at the same ceiling
  // as a source chunk, so its walk plus the heartbeat write still fits.
  const local = REFRESH_CHUNKS.find((chunk) => chunk.localImport)
  assert.equal(local?.budgetMs, LOCAL_IMPORT_BUDGET_MS)
  assert.ok(LOCAL_IMPORT_BUDGET_MS <= SOURCE_BUDGET_MAX_MS)
})

test('local import runs as its own cron chunk, not a finalize post-step', () => {
  // The import used to be a finalize post-step whose unguarded queries and
  // budget-blind page fetches could hold the finalize invocation until the
  // platform killed it, taking retirement, the image pass and cache
  // invalidation with it. Pin the placement at source level like the
  // totals warm's: no CI step type-checks, and the placement is the design.
  const src = readFileSync(new URL('./refresh.ts', import.meta.url), 'utf8')
  const fin = src.slice(src.indexOf('async function finalizeCycle'))
  assert.equal(fin.includes('importLocalFromBoard'), false, 'finalize no longer runs the local import')
  const post = src.slice(src.indexOf('async function runPostSteps'), src.indexOf('async function reportFullRunFaults'))
  assert.equal(post.includes('importLocalFromBoard'), false, 'the finalize post-steps no longer run the local import')
  const chunk = src.slice(src.indexOf('export function runRefreshChunk'), src.indexOf('export function refreshAllSources'))
  assert.ok(chunk.includes('chunk.localImport'), 'runRefreshChunk branches on the local-import chunk flag')
  assert.ok(chunk.includes('runLocalImport()'), 'the local-import branch runs the local import runner')
  assert.ok(chunk.includes('runWithJobPrisma'), 'the local import runs on the job pool like every other chunk')
  const runner = src.slice(src.indexOf('export async function runLocalImport'), src.indexOf('export type TotalsWarmOutcome'))
  assert.ok(runner.includes('runWithSourceBudget'), 'the import runs inside its source budget, which its loop and fetches cooperate with')
  assert.ok(runner.includes('importLocalFromBoard()'), 'the runner runs the import')
  assert.equal(runner.includes('throw'), false, 'the runner never rejects: a failed import is reported in the result so the route still records the run')
})

test('finalize records the cycle before the quality pass', () => {
  const src = readFileSync(new URL('./refresh.ts', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('async function finalizeCycle'))
  assert.ok(body.includes('Record the cycle before post-steps'))
  assert.ok(body.indexOf('assessRefreshCycle') < body.indexOf('refreshLog.create'))
  assert.ok(body.indexOf('refreshLog.create') < body.indexOf('runPostSteps'))
  assert.equal(body.includes('refreshLog.create({ data: {} })'), false)
})

test('the duplicate scan stops on the quality budget instead of copying groups', () => {
  const src = readFileSync(new URL('./quality-pass.ts', import.meta.url), 'utf8')
  const merge = src.slice(src.indexOf('const groups = new Map'), src.indexOf('let linkedFill'))
  assert.match(merge, /yieldIfBudget\('duplicate grouping'\)/)
  assert.match(merge, /setImmediate/)
  assert.equal(merge.includes('[...(groups.get'), false)
  assert.match(src, /readOpenListings/)
  assert.match(src, /take: DUP_PAGE/)
  assert.match(src, /DUP_SCAN_CAP/)
  assert.match(src, /WRITE_CONCURRENCY = Math\.min\(3, JOB_CONNECTION_LIMIT\)/)
})

test('an abort is a real failure and a budget stop is not', () => {
  assert.equal(isBudgetSkip('Moshtix: This operation was aborted'), false)
  assert.equal(isBudgetSkip('Moshtix: time budget reached after saving 634 events'), true)
  assert.equal(isPartialRefresh('Moshtix: time budget reached after saving 634 events'), true)
  assert.equal(isPartialRefresh('Moshtix: upstream 504 after saving 796 events; continuing next run'), true)
  assert.equal(isPartialRefresh('Moshtix: Moshtix API 504'), false)
  assert.equal(isPartialRefresh('Moshtix: Moshtix API 400'), false)
  assert.equal(REFRESH_CHUNKS.find((chunk) => chunk.id === 'moshtix')?.budgetMs, SOURCE_BUDGET_MAX_MS)
})

test('chunks list every source once, then the cycle step, then local import, then the totals warm', () => {
  const listed = REFRESH_CHUNKS.flatMap((c) => c.sources ?? [])
  assert.deepEqual(listed, [...SOURCE_NAMES])
  assert.equal(REFRESH_CHUNKS.filter((c) => c.finalize).length, 1)
  assert.equal(REFRESH_CHUNKS.filter((c) => c.warm).length, 1)
  assert.equal(REFRESH_CHUNKS.filter((c) => c.localImport).length, 1)
  assert.equal(REFRESH_CHUNKS.at(-1)?.id, 'totals-warm')
  const popular = REFRESH_CHUNKS.find((chunk) => chunk.id === 'popular-regulars')
  const brisbane = REFRESH_CHUNKS.find((chunk) => chunk.id === 'brisbane')
  const finalize = REFRESH_CHUNKS.find((chunk) => chunk.finalize)
  const warm = REFRESH_CHUNKS.find((chunk) => chunk.warm)
  const local = REFRESH_CHUNKS.find((chunk) => chunk.localImport)
  assert.deepEqual(popular?.sources, ['Popular regulars'])
  assert.deepEqual(brisbane?.sources, ['Brisbane City Council'])
  assert.equal(popular?.minute, 18)
  assert.equal(brisbane?.minute, 20)
  assert.equal(finalize?.minute, 23)
  // Local import is its own invocation at minute 25: after the source
  // chunks (minute 20 plus their budgets) and finalize's start, on the
  // first free minute that keeps it clear of synthetic (31) and the
  // totals warm (29), whose scans it must not crowd.
  assert.equal(local?.minute, 25)
  assert.ok(REFRESH_CHUNKS.indexOf(local!) > REFRESH_CHUNKS.indexOf(finalize!))
  assert.ok(REFRESH_CHUNKS.indexOf(local!) < REFRESH_CHUNKS.indexOf(warm!))
  assert.equal(local?.budgetMs, LOCAL_IMPORT_BUDGET_MS)
  // The warm is its own invocation, after finalize's latest possible end
  // (minute 23 plus the 300s function limit is minute 28) and before
  // price lookup at minute 31, so no finalize post-step can starve it.
  assert.equal(warm?.minute, 29)
  assert.ok(warm!.minute * 60_000 >= finalize!.minute * 60_000 + 300_000)
  assert.equal(warm?.budgetMs, TOTALS_WARM_BUDGET_MS)
  // Each source has its own invocation, so a slow one cannot push the next past finalize.
  for (const chunk of REFRESH_CHUNKS) {
    if (chunk.finalize || chunk.warm || chunk.localImport) continue
    assert.equal(chunk.sources?.length, 1)
    assert.ok(chunk.minute * 60_000 + chunk.budgetMs < finalize!.minute * 60_000, chunk.id)
  }
  for (const chunk of REFRESH_CHUNKS) {
    if (!chunk.warm) {
      assert.ok(chunk.budgetMs <= SOURCE_BUDGET_MAX_MS)
      assert.ok(chunk.budgetMs <= 220_000)
    }
    assert.equal([0, 15, 30, 45].includes(chunk.minute), false)
  }
  for (let i = 1; i < REFRESH_CHUNKS.length; i++) {
    const gap = REFRESH_CHUNKS[i].minute - REFRESH_CHUNKS[i - 1].minute
    // Finalize waits one extra minute so Brisbane's own budget ends before
    // assessment. The warm follows local import by four minutes; the
    // binding invariant — it starts after finalize's whole function
    // limit — is asserted above, not by the gap.
    assert.equal(gap, REFRESH_CHUNKS[i].finalize ? 3 : REFRESH_CHUNKS[i].warm ? 4 : 2)
  }
})

test('vercel.json runs each chunk daily at the burst hour, gated to 48 hours in-route', () => {
  const crons = vercel.crons.filter((c) => c.path.startsWith('/api/cron/refresh'))
  assert.equal(crons.length, REFRESH_CHUNKS.length)
  for (const chunk of REFRESH_CHUNKS) {
    const cron = crons.find((c) => c.path === `/api/cron/refresh/${chunk.id}`)
    assert.ok(cron, `missing cron for ${chunk.id}`)
    assert.equal(cron?.schedule, `${chunk.minute} 20 * * *`, 'daily at 20 UTC; lib/refresh-cadence parity makes it 48-hourly')
  }
  const taken = new Set(vercel.crons.filter((c) => !c.path.startsWith('/api/cron/refresh')).map((c) => c.schedule))
  for (const chunk of REFRESH_CHUNKS) {
    assert.equal(taken.has(`${chunk.minute} 20 * * *`), false)
  }
  const activity = [...REFRESH_CHUNKS.map((chunk) => chunk.minute), ...HOURLY_SIDE_MINUTES]
  const idle = burstIdleMinutes(activity, REFRESH_CHUNKS[0].minute)
  assert.ok(idle >= 30, `idle gap ${idle} min is too short to suspend`)
  assert.ok(REFRESH_CYCLE_WINDOW_MS < 60 * 60 * 1000)
  assert.ok(REFRESH_CYCLE_WINDOW_MS > (REFRESH_CHUNKS.at(-1)!.minute - REFRESH_CHUNKS[0].minute) * 60 * 1000)
  const ownerMinute = Number(vercel.crons.find((c) => c.path === '/api/cron/owner-alerts')?.schedule.split(' ')[0])
  assert.ok(ownerMinute > REFRESH_CHUNKS.find((c) => c.finalize)!.minute)
  const finalize = REFRESH_CHUNKS.find((c) => c.finalize)!
  const priceMinute = Number(vercel.crons.find((c) => c.path === '/api/cron/price-enrich')?.schedule.split(' ')[0])
  assert.ok(priceMinute * 60_000 >= finalize.minute * 60_000 + finalize.budgetMs, 'price lookup overlaps finalize')
  for (const cron of vercel.crons) {
    // Weekly and monthly jobs are not part of the hourly awake window.
    if (!/^\d+ \* \* \* \*$/.test(cron.schedule)) continue
    const minute = Number(cron.schedule.split(' ')[0].split(',')[0])
    assert.ok(minute >= REFRESH_CHUNKS[0].minute && minute <= Math.max(...HOURLY_SIDE_MINUTES))
  }
})

test('a finished cycle is successful when one source failed or hit its budget', () => {
  const partial = assessRefreshCycle(
    [
      row({ status: 'source:Ticketmaster', errors: null, eventsAdded: 10 }),
      row({ status: 'source:Frontier Touring', errors: 'Frontier Touring: time budget reached after saving 3 events', eventsAdded: 4 }),
    ],
    NAMES,
  )
  assert.equal(partial.ok, true)
  assert.deepEqual(partial.warned, ['Frontier Touring'])
  assert.deepEqual(partial.failed, [])
  assert.equal(partial.eventsAdded, 14)

  const oneDown = assessRefreshCycle(
    [
      row({ status: 'source:Ticketmaster', errors: 'Ticketmaster: API 500' }),
      row({ status: 'source:Frontier Touring', errors: null }),
    ],
    NAMES,
  )
  assert.equal(oneDown.ok, true)
  assert.deepEqual(oneDown.failed, ['Ticketmaster'])

  const paused = assessRefreshCycle(
    [
      row({ status: 'source:Ticketmaster', errors: null, eventsAdded: 10 }),
      row({ status: 'source:Frontier Touring', errors: 'Frontier Touring: upstream 504 after saving 4 events; continuing next run', eventsAdded: 4 }),
    ],
    NAMES,
  )
  assert.equal(paused.ok, true)
  assert.deepEqual(paused.warned, ['Frontier Touring'])
  assert.deepEqual(paused.failed, [])
})

test('a paused source writes a finished row, so the cycle completes with one failed source', () => {
  // A paused source writes a finished row (0 events, errors noting the
  // pause) instead of silence, so it is not "missing" — the cycle
  // completes, with the paused source counted as a single non-fatal
  // failure, exactly like a source that ran and hard-failed.
  const cycle = assessRefreshCycle(
    [
      row({ status: 'source:Ticketmaster', errors: null, eventsAdded: 10 }),
      row({ status: 'source:Frontier Touring', errors: 'Frontier Touring: paused; next try is in a few hours', eventsAdded: 0 }),
    ],
    NAMES,
  )
  assert.equal(cycle.ok, true)
  assert.deepEqual(cycle.missing, [])
  assert.deepEqual(cycle.failed, ['Frontier Touring'])
  assert.equal(cycle.eventsAdded, 10)
})

test('a paused row does not excuse a source that never reported', () => {
  const cycle = assessRefreshCycle(
    [row({ status: 'source:Frontier Touring', errors: 'Frontier Touring: paused; next try is in a few hours', eventsAdded: 0 })],
    NAMES,
  )
  assert.equal(cycle.ok, false)
  assert.deepEqual(cycle.missing, ['Ticketmaster'])
  assert.deepEqual(cycle.failed, ['Frontier Touring'])
})

test('a cycle with every source paused still fails', () => {
  // The all-paused watchdog pin: if nothing refreshed, the cycle must
  // fail and the 6h alert must still fire — a paused row is a failure,
  // never a free pass.
  const cycle = assessRefreshCycle(
    [
      row({ status: 'source:Ticketmaster', errors: 'Ticketmaster: paused; next try is in a few hours', eventsAdded: 0 }),
      row({ status: 'source:Frontier Touring', errors: 'Frontier Touring: paused; next try is in a few hours', eventsAdded: 0 }),
    ],
    NAMES,
  )
  assert.equal(cycle.ok, false)
  assert.deepEqual(cycle.missing, [])
  assert.deepEqual(cycle.failed, ['Ticketmaster', 'Frontier Touring'])
  assert.equal(cycle.eventsAdded, 0)
})

test('the pause branch writes a finished ledger row and does not re-count the failure', () => {
  const src = readFileSync(new URL('./refresh.ts', import.meta.url), 'utf8')
  const branch = src.slice(src.indexOf('if (!(await sourceShouldRunNow(name)))'), src.indexOf('const sourceLog = opts.chunk'))
  assert.ok(branch.includes('prisma.refreshLog'), 'the pause branch writes a ledger row')
  assert.ok(branch.includes('.create({'), 'the paused row is created, not updated')
  assert.ok(branch.includes('sourceLogStatus(name)'), 'the paused row carries the source status')
  assert.ok(branch.includes('endedAt'), 'the paused row is finished, not running')
  assert.ok(branch.includes('paused; next try is in a few hours'), 'the paused row says why the source did not run')
  assert.ok(branch.includes('eventsAdded: 0'), 'the paused row adds no events')
  assert.ok(branch.includes('.catch'), 'a failed paused-row write never rejects the invocation')
  assert.equal(branch.includes('noteSourceOutcome'), false, 'a pause is not a new failure, so the fail streak is not re-counted')
  assert.equal(branch.includes('noteVolume'), false, 'a paused source reports no volume')
  assert.equal(branch.includes('errors.push'), false, 'a pause is not pushed to the run errors')
})

test('a cycle is not successful when a chunk never finished or every source hard-failed', () => {
  const missing = assessRefreshCycle([row({ status: 'source:Ticketmaster', errors: null })], NAMES)
  assert.equal(missing.ok, false)
  assert.deepEqual(missing.missing, ['Frontier Touring'])

  const stillRunning = assessRefreshCycle(
    [
      row({ status: 'source:Ticketmaster', errors: null, endedAt: null }),
      row({ status: 'source:Frontier Touring', errors: null }),
    ],
    NAMES,
  )
  assert.equal(stillRunning.ok, false)
  assert.deepEqual(stillRunning.missing, ['Ticketmaster'])

  const allDown = assessRefreshCycle(
    [
      row({ status: 'source:Ticketmaster', errors: 'Ticketmaster: down' }),
      row({ status: 'source:Frontier Touring', errors: 'Frontier Touring: down' }),
    ],
    NAMES,
  )
  assert.equal(allDown.ok, false)
  assert.equal(allDown.missing.length, 0)
})

test('a sweep progress mark is not a source failure', () => {
  assert.equal(withSweepMark(null, {}), null)
  assert.equal(withSweepMark(null, { more: true }), '[sweep:more]')
  assert.equal(withSweepMark(null, { continuation: true }), '[sweep:continued]')
  assert.equal(withSweepMark(null, { continuation: true, more: true }), '[sweep:continued+more]')
  assert.equal(withSweepMark(null, { more: true, sweepId: 'AbC12' }), '[sweep:more id=abc12]')
  const budget = 'Moshtix: time budget reached after saving 634 events'
  assert.equal(withSweepMark(budget, { more: true }), `${budget} [sweep:more]`)
  assert.equal(withSweepMark(`${budget} [sweep:more]`, { more: true }), `${budget} [sweep:more]`)
  assert.equal(refreshFailure('[sweep:continued]'), null)
  assert.equal(refreshFailure('[sweep:continued id=abc12]'), null)
  assert.equal(refreshFailure(`${budget} [sweep:more]`), budget)
  assert.equal(isPartialRefresh(refreshFailure(`${budget} [sweep:more]`)), true)
  assert.deepEqual(sweepFlagsFromLog('[sweep:continued+more]'), { continuation: true, more: true, unmarked: false, sweepId: null })
  assert.deepEqual(sweepFlagsFromLog('[sweep:continued+more id=abc12]'), { continuation: true, more: true, unmarked: false, sweepId: 'abc12' })
  assert.deepEqual(sweepFlagsFromLog('Moshtix: upstream 504 after saving 796 events; continuing next run'), { continuation: false, more: true, unmarked: false, sweepId: null })
  assert.deepEqual(sweepFlagsFromLog(null), { continuation: false, more: false, unmarked: true, sweepId: null })
  const tagged = attachSweepProgress(new Error('Moshtix API 500'), { continuation: true, more: true, sweepId: 'abc12' })
  assert.equal(tagged.message, 'Moshtix API 500')
  assert.deepEqual(readSweepProgress(tagged), { continuation: true, more: true, sweepId: 'abc12' })

  const open = assessRefreshCycle(
    [
      row({ status: 'source:Ticketmaster', errors: '[sweep:more]', eventsAdded: 1014 }),
      row({ status: 'source:Frontier Touring', errors: null, eventsAdded: 2 }),
    ],
    NAMES,
  )
  assert.equal(open.ok, true)
  assert.deepEqual(open.warned, [])
  assert.deepEqual(open.failed, [])
  assert.equal(open.eventsAdded, 1016)

  const budgeted = assessRefreshCycle(
    [
      row({ status: 'source:Ticketmaster', errors: `${budget} [sweep:more]`, eventsAdded: 634 }),
      row({ status: 'source:Frontier Touring', errors: null }),
    ],
    NAMES,
  )
  assert.deepEqual(budgeted.warned, ['Ticketmaster'])
  assert.deepEqual(budgeted.failed, [])
})

test('the latest finished log for a source wins', () => {
  const cycle = assessRefreshCycle(
    [
      row({ status: 'source:Ticketmaster', errors: 'Ticketmaster: down', eventsAdded: 1, startedAt: new Date(Date.now() - 10_000) }),
      row({ status: 'source:Ticketmaster', errors: null, eventsAdded: 9, startedAt: new Date() }),
      row({ status: 'source:Frontier Touring', errors: null, eventsAdded: 2 }),
    ],
    NAMES,
  )
  assert.equal(cycle.ok, true)
  assert.deepEqual(cycle.failed, [])
  assert.equal(cycle.eventsAdded, 11)
})
