import { NextResponse } from 'next/server'
import { cronAuthorized } from '@/lib/cron-auth'
import { runBackfillBatch } from '@/lib/images/display-backfill-run'
import { runWithJobPrisma } from '@/lib/prisma'
import { getSessionUser } from '@/lib/session'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Stop starting new rows at 240s; a row in flight finishes atomically, unstarted rows stay queued. */
const BATCH_DEADLINE_MS = 240_000

/**
 * One bounded backfill batch per call. This path exists so Vercel Cron —
 * GET only, with the CRON_SECRET bearer attached automatically — can
 * drain the derivative queue without a query string. The vercel.json
 * entry driving it is temporary and is removed once the queue drains;
 * the route itself stays for future admin use. A storage-target refusal
 * comes back as 409 before any processing.
 */
export async function GET(req: Request) {
  const me = await getSessionUser().catch(() => null)
  if (!cronAuthorized(req, me?.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const result = await runWithJobPrisma(() => runBackfillBatch(new Date(), undefined, BATCH_DEADLINE_MS))
  if (!result.ok) return NextResponse.json({ error: result.message }, { status: 409 })
  console.log('[backfill-display] batch', JSON.stringify(result))
  return NextResponse.json({ batch: result })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
