import { NextResponse } from 'next/server'
import { cronAuthorized } from '@/lib/cron-auth'
import { withStatementTimeout } from '@/lib/db-guard'
import { writeHeartbeat } from '@/lib/job-watermark'
import { eventPath } from '@/lib/seo'
import { pickPublicEvent, runSyntheticChecks } from '@/lib/ops/synthetic'
import { reportFault } from '@/lib/owner-alerts'
import { sydneyToday } from '@/lib/event-store'
import { getSessionUser } from '@/lib/session'
import { siteUrl } from '@/lib/site-url'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * The run's own deadline, well inside maxDuration. Every step is bounded: the
 * session lookup, the opening query (statement timeout), each probe (its own
 * timeout), the fault report and the heartbeat write. This budget is the
 * backstop for anything left over. If it fires, the run stops and returns 500
 * and reports the exhaustion as its own fault — and the completion heartbeat
 * is not written: it lives in run(), after the budget race, so a run that
 * never finishes (including a zombie continuation of this one) has no path
 * to it and stays visible to the watchdog. Before this, the cap was 60s,
 * nothing inside was bounded, and the heartbeat was the last statement: from
 * 28 Nov 2026 every run died at the platform cap with nothing written, and
 * only the watchdog's lateness alert told anyone.
 */
const RUN_BUDGET_MS = 60_000
const SESSION_TIMEOUT_MS = 10_000
const QUERY_TIMEOUT_MS = 15_000
const REPORT_TIMEOUT_MS = 15_000
const HEARTBEAT_TIMEOUT_MS = 10_000

/** Bounded heartbeat write: the write itself must not be the thing that hangs. */
async function markHeartbeat(): Promise<void> {
  try {
    await withStatementTimeout(HEARTBEAT_TIMEOUT_MS, async () => {
      await writeHeartbeat('synthetic')
      return null
    })
  } catch (err) {
    console.error('[synthetic] heartbeat write failed', err instanceof Error ? err.message : err)
  }
}

/** Bounded fault report: a saturated database must not let the report eat the run. */
async function reportBounded(args: Parameters<typeof reportFault>[0]): Promise<void> {
  try {
    await withStatementTimeout(REPORT_TIMEOUT_MS, async () => {
      await reportFault(args)
      return null
    })
  } catch (err) {
    console.error('[synthetic] fault report failed', err instanceof Error ? err.message : err)
  }
}

/** Race the run against the budget. The run returns its outcome, never rejects. */
async function withinBudget<T>(work: Promise<T>): Promise<{ done: true; value: T } | { done: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<{ done: false }>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), RUN_BUDGET_MS)
  })
  try {
    return await Promise.race([work.then((value): { done: true; value: T } => ({ done: true, value })), deadline])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

type RunOutcome = { response: NextResponse; completed: boolean }

async function doRun(req: Request): Promise<RunOutcome> {
  const me = await withStatementTimeout(SESSION_TIMEOUT_MS, () => getSessionUser()).catch(() => null)
  if (!cronAuthorized(req, me?.role)) {
    return { response: NextResponse.json({ error: 'Not allowed' }, { status: 403 }), completed: false }
  }
  // Take a few upcoming listings and keep the first the public page still serves. A same-day event that has
  // already finished is hidden from the public, so the earliest row by date is not always viewable.
  const candidates = await withStatementTimeout(QUERY_TIMEOUT_MS, (db) => db.event.findMany({
    where: {
      date: { gte: sydneyToday() },
      duplicateOfId: null,
      hidden: false,
      deletedAt: null,
      AND: [
        { OR: [{ moderationStatus: null }, { moderationStatus: 'approved' }] },
        { OR: [{ approvalState: null }, { approvalState: 'APPROVED' }] },
      ],
    },
    select: { id: true, title: true, city: true, date: true, endDate: true, time: true, endTime: true, endsAt: true },
    orderBy: { date: 'asc' },
    take: 60,
  })).catch(() => [])
  const event = pickPublicEvent(candidates)
  const pickedPath = event ? eventPath(event) : null
  const checks = await runSyntheticChecks({ origin: siteUrl(), eventPath: pickedPath })
  for (const check of checks) {
    if (!check.ok) console.log(`[synthetic] check ${check.name} FAILED (${check.detail})`)
  }
  const failed = checks.filter((check) => !check.ok)
  if (failed.length) {
    await reportBounded({
      area: 'Synthetic checks',
      key: `synthetic-${failed.map((check) => check.name).sort().join('-')}`,
      route: '/admin/ops',
      title: `Public check failed: ${failed.map((check) => check.name).join(', ')}`,
      detail: failed.map((check) => `${check.name}: ${check.detail}`).join('\n'),
    })
  }
  console.log(`[synthetic] done: ${checks.length - failed.length}/${checks.length} checks ok`)
  return { response: NextResponse.json({ ok: failed.length === 0, checks }), completed: true }
}

/** Hourly check of the public pages. A failure becomes a fault for the existing responder. */
async function run(req: Request) {
  const work = (async (): Promise<{ result: RunOutcome } | { error: unknown }> => {
    try {
      return { result: await doRun(req) }
    } catch (err) {
      return { error: err }
    }
  })()
  const outcome = await withinBudget(work)
  if (!outcome.done) {
    console.error(`[synthetic] run budget ${RUN_BUDGET_MS}ms exhausted; reporting the fault and returning`)
    await reportBounded({
      area: 'Synthetic checks',
      key: 'synthetic-budget-exceeded',
      route: '/admin/ops',
      title: 'Synthetic checks did not finish inside their budget',
      detail: `The hourly synthetic run exceeded its ${RUN_BUDGET_MS}ms internal budget and was cut short, so no check results were recorded for this run.`,
    })
    return NextResponse.json({ ok: false, budgetExceeded: true }, { status: 500 })
  }
  if ('error' in outcome.value) throw outcome.value.error
  // Only a run that finished inside its budget marks itself finished. This is
  // the one call to markHeartbeat, and a budget-loser's continuation of doRun
  // cannot reach it — doRun has no heartbeat code path of its own.
  if (outcome.value.result.completed) await markHeartbeat()
  return outcome.value.result.response
}

export async function GET(req: Request) { return run(req) }
export async function POST(req: Request) { return run(req) }

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
