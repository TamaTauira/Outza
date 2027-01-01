import { NextResponse } from 'next/server'
import { runAutoResolve } from '@/lib/ops/auto-resolve'
import { writeHeartbeat } from '@/lib/job-watermark'
import { cronAuthorized } from '@/lib/cron-auth'
import { runWithJobPrisma } from '@/lib/prisma'
import { getSessionUser } from '@/lib/session'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * Hourly auto-resolver run. The daily quality cron also runs the
 * resolver after the quality pass; this keeps the approvals queue
 * draining between quality runs instead of once a day.
 */
async function run(req: Request) {
  const me = await getSessionUser().catch(() => null)
  if (!cronAuthorized(req, me?.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  // Hourly queue work on the job pool: its per-row queries must
  // not hold interactive connections page reads need.
  const ops = await runWithJobPrisma(() => runAutoResolve())
  console.log('[ops-resolve]', JSON.stringify(ops))
  await writeHeartbeat('ops-resolve').catch(() => {})
  return NextResponse.json({ ops })
}

export async function GET(req: Request) { return run(req) }
export async function POST(req: Request) { return run(req) }

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
