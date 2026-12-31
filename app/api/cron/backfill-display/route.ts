import { NextResponse } from 'next/server'
import { cronAuthorized } from '@/lib/cron-auth'
import { backfillReport, runBackfillBatch } from '@/lib/images/display-backfill-run'
import { runWithJobPrisma } from '@/lib/prisma'
import { getSessionUser } from '@/lib/session'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Stop starting new rows at 240s; a row in flight finishes atomically, unstarted rows stay queued. */
const BATCH_DEADLINE_MS = 240_000

async function authorized(req: Request): Promise<boolean> {
  const me = await getSessionUser().catch(() => null)
  return cronAuthorized(req, me?.role)
}

/** Count only. No downloads, no uploads, no row updates. */
export async function GET(req: Request) {
  if (!(await authorized(req))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const report = await runWithJobPrisma(() => backfillReport(new Date()))
  console.log('[backfill-display] report', JSON.stringify(report))
  return NextResponse.json({ report })
}

/**
 * Without apply, the same count-only report as GET. With ?apply=1 (or a
 * JSON body of {apply: true}), one bounded batch of derivative writes.
 * A storage-target refusal comes back as 409 before any processing.
 */
export async function POST(req: Request) {
  if (!(await authorized(req))) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  let apply = new URL(req.url).searchParams.get('apply') === '1'
  if (!apply) {
    const body = (await req.json().catch(() => null)) as { apply?: unknown } | null
    apply = body?.apply === true
  }
  if (!apply) {
    const report = await runWithJobPrisma(() => backfillReport(new Date()))
    console.log('[backfill-display] report', JSON.stringify(report))
    return NextResponse.json({ report })
  }
  const result = await runWithJobPrisma(() => runBackfillBatch(new Date(), undefined, BATCH_DEADLINE_MS))
  if (!result.ok) return NextResponse.json({ error: result.message }, { status: 409 })
  console.log('[backfill-display] batch', JSON.stringify(result))
  return NextResponse.json({ batch: result })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
