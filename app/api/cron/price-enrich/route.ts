import { NextResponse } from 'next/server'
import { cronAuthorized, cronSecretAuthorized } from '@/lib/cron-auth'
import { ingestBurstDue } from '@/lib/refresh-cadence'
import { isDbSaturation } from '@/lib/db-guard'
import { PRICE_ENRICH_BUDGET_MS, runPriceEnrich } from '@/lib/price-enrich'
import { runWithJobPrisma } from '@/lib/prisma'
import { getSessionUser } from '@/lib/session'
import { writeHeartbeat } from '@/lib/job-watermark'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/**
 * One chunk of price lookups. Separate from /api/cron/refresh so it cannot
 * extend the listings refresh or the finalize step.
 */
async function run(req: Request) {
  // 48-hour ingest cadence (lib/refresh-cadence): price lookup
  // gates with the burst, before any session lookup, database
  // touch or heartbeat write. Admin sessions and ?force=1 bypass.
  if (new URL(req.url).searchParams.get('force') !== '1' && cronSecretAuthorized(req) && !ingestBurstDue(Date.now())) {
    return NextResponse.json({ skipped: true, reason: 'off-day: ingest runs every 48 hours' })
  }
  const me = await getSessionUser().catch(() => null)
  if (!cronAuthorized(req, me?.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  const requested = Number(new URL(req.url).searchParams.get('budgetMs'))
  const budgetMs = Number.isFinite(requested) && requested > 5_000 ? Math.min(requested, PRICE_ENRICH_BUDGET_MS) : PRICE_ENRICH_BUDGET_MS
  try {
    const report = await runWithJobPrisma(() => runPriceEnrich({ budgetMs }))
    await writeHeartbeat('price-enrich').catch(() => {})
    return NextResponse.json(report)
  } catch (err) {
    if (!isDbSaturation(err)) throw err
    console.warn('[price-enrich] skipped this run, database saturated', err instanceof Error ? err.message : err)
    return NextResponse.json({ skipped: true })
  }
}

export async function GET(req: Request) { return run(req) }
export async function POST(req: Request) { return run(req) }

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
