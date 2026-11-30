import { NextResponse } from 'next/server'
import { runAutoResolve } from '@/lib/ops/auto-resolve'
import { writeHeartbeat } from '@/lib/job-watermark'
import { getSessionUser } from '@/lib/session'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

/**
 * Hourly auto-resolver run. The daily quality cron also runs the
 * resolver after the quality pass; this keeps the approvals queue
 * draining between quality runs instead of once a day.
 */
async function run(req: Request) {
  const secret = process.env.CRON_SECRET
  const bearer = req.headers.get('authorization')
  const header = req.headers.get('x-cron-secret')
  const me = await getSessionUser().catch(() => null)
  const authed = !!secret && (bearer === `Bearer ${secret}` || header === secret)
  if (!authed && me?.role !== 'ADMIN') return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const ops = await runAutoResolve()
  console.log('[ops-resolve]', JSON.stringify(ops))
  await writeHeartbeat('ops-resolve').catch(() => {})
  return NextResponse.json({ ops })
}

export async function GET(req: Request) { return run(req) }
export async function POST(req: Request) { return run(req) }
