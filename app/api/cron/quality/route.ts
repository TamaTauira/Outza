import { NextResponse } from 'next/server'
import { runQualityPass } from '@/lib/quality-pass'
import { runAutoResolve } from '@/lib/ops/auto-resolve'
import { writeHeartbeat } from '@/lib/job-watermark'
import { cronAuthorized } from '@/lib/cron-auth'
import { getSessionUser } from '@/lib/session'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Duplicate merge plus an expired-listing audit. Listings are flagged or hidden, never deleted. */
async function run(req: Request) {
  const me = await getSessionUser().catch(() => null)
  if (!cronAuthorized(req, me?.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const quality = await runQualityPass()
  const ops = await runAutoResolve().catch((err) => {
    console.error('[ops] auto-resolve failed', err instanceof Error ? err.message : err)
    return { error: 'auto-resolve failed' }
  })
  await writeHeartbeat('quality').catch(() => {})
  return NextResponse.json({ ...quality, ops })
}

export async function GET(req: Request) { return run(req) }
export async function POST(req: Request) { return run(req) }

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
