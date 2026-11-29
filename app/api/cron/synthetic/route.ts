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
 * The run's own deadline, well inside maxDuration. Every step is bounded (a
 * statement timeout on the opening query, a timeout on each probe), and this
 * budget is the backstop: if anything still hangs, the run stops, records its
 * heartbeat and returns, instead of dying at the platform cap with nothing
 * written — the failure that stalled this job from 28 Nov 2026, when the cap
 * was 60s and the heartbeat was the last statement of an unbounded run.
 */
const RUN_BUDGET_MS = 45_000
const QUERY_TIMEOUT_MS = 15_000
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

async function doRun(req: Request): Promise<NextResponse> {
  const me = await getSessionUser().catch(() => null)
  if (!cronAuthorized(req, me?.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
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
  console.log(`[synthetic] picked event ${pickedPath ?? '(none)'} from ${candidates.length} candidates`)
  const checks = await runSyntheticChecks({ origin: siteUrl(), eventPath: pickedPath })
  for (const check of checks) {
    console.log(`[synthetic] check ${check.name} ${check.ok ? 'ok' : 'FAILED'} (${check.detail})`)
  }
  const failed = checks.filter((check) => !check.ok)
  if (failed.length) {
    await reportFault({
      area: 'Synthetic checks',
      key: `synthetic-${failed.map((check) => check.name).sort().join('-')}`,
      route: '/admin/ops',
      title: `Public check failed: ${failed.map((check) => check.name).join(', ')}`,
      detail: failed.map((check) => `${check.name}: ${check.detail}`).join('\n'),
    })
  }
  await markHeartbeat()
  console.log(`[synthetic] done: ${checks.length - failed.length}/${checks.length} checks ok`)
  return NextResponse.json({ ok: failed.length === 0, checks })
}

/** Hourly check of the public pages. A failure becomes a fault for the existing responder. */
async function run(req: Request) {
  console.log('[synthetic] start')
  const work = (async (): Promise<{ response: NextResponse } | { error: unknown }> => {
    try {
      return { response: await doRun(req) }
    } catch (err) {
      return { error: err }
    }
  })()
  const outcome = await withinBudget(work)
  if (!outcome.done) {
    console.error(`[synthetic] run budget ${RUN_BUDGET_MS}ms exhausted; recording heartbeat and returning`)
    await markHeartbeat()
    return NextResponse.json({ ok: false, budgetExceeded: true })
  }
  if ('error' in outcome.value) throw outcome.value.error
  return outcome.value.response
}

export async function GET(req: Request) { return run(req) }
export async function POST(req: Request) { return run(req) }
