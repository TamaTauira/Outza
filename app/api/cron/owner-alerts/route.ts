import { NextResponse } from 'next/server'
import { runIdeasDigest, runHealthChecks } from '@/lib/owner-alerts'
import { runLegalNotices } from '@/lib/legal-notice'
import { cronAuthorized } from '@/lib/cron-auth'
import { getSessionUser } from '@/lib/session'
import { writeHeartbeat } from '@/lib/job-watermark'

export const dynamic = 'force-dynamic'

/** Owner ideas summary and fault checks. Vercel Cron calls GET; `?force=1` sends the ideas summary now. */
async function run(req: Request) {
  const me = await getSessionUser().catch(() => null)
  if (!cronAuthorized(req, me?.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const force = new URL(req.url).searchParams.get('force') === '1'
  const ideas = await runIdeasDigest({ force })
  const legal = await runLegalNotices().catch((err) => {
    console.error('[legal] notice', err instanceof Error ? err.message : err)
    return []
  })
  await runHealthChecks()
  await writeHeartbeat('owner-alerts').catch(() => {})
  return NextResponse.json({ ideas, legal })
}

export async function GET(req: Request) { return run(req) }
export async function POST(req: Request) { return run(req) }

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
