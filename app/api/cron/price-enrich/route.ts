import { NextResponse } from 'next/server'
import { cronAuthorized, cronSecretAuthorized } from '@/lib/cron-auth'
import { ingestBurstDue } from '@/lib/refresh-cadence'
import { isDbSaturation } from '@/lib/db-guard'
import { PRICE_ENRICH_BUDGET_MS, runPriceEnrich } from '@/lib/price-enrich'
import { runWithJobPrisma } from '@/lib/prisma'
import { getSessionUser } from '@/lib/session'
import { writeHeartbeat } from '@/lib/job-watermark'
import { drainChainDue, drainDepth, PRICE_ENRICH_DRAIN_MAX_CHAINS } from '@/lib/ingest-drain'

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
    // A saturation-skipped run did no work: it must not stamp
    // the success heartbeat the 54-hour watchdog reads.
    if (!report.skipped) await writeHeartbeat('price-enrich').catch(() => {})
    // Drain (lib/ingest-drain): one 90s budget per 48 hours
    // leaves blank near-date prices waiting two days when a
    // burst creates more than one run can check. While the
    // report says more and this run checked something, chain
    // the next invocation now (bounded; sequential, so host
    // rate gates and the queue's date order are preserved).
    const depth = drainDepth(new URL(req.url).searchParams.get('drain'))
    const draining = drainChainDue({ more: report.more, progress: report.checked > 0, depth, maxChains: PRICE_ENRICH_DRAIN_MAX_CHAINS })
      ? await dispatchDrain(req, depth + 1)
      : false
    if (report.more && !draining) console.log(`[price-enrich] drain stopped at depth ${depth} (checked=${report.checked}); the queue resumes next burst`)
    return NextResponse.json({ ...report, draining })
  } catch (err) {
    if (!isDbSaturation(err)) throw err
    console.warn('[price-enrich] skipped this run, database saturated', err instanceof Error ? err.message : err)
    return NextResponse.json({ skipped: true })
  }
}

async function dispatchDrain(req: Request, depth: number): Promise<boolean> {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret) {
    console.error('[price-enrich] not draining: CRON_SECRET is not set')
    return false
  }
  const url = new URL(req.url)
  url.search = ''
  url.searchParams.set('force', '1')
  url.searchParams.set('drain', String(depth))
  const headers: Record<string, string> = { authorization: `Bearer ${secret}` }
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
  if (bypass) headers['x-vercel-protection-bypass'] = bypass
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 8_000)
  try {
    // Same accept pattern as the refresh chain: fetch resolves
    // on response headers, which a run holds until it finishes,
    // so give the next invocation time to be accepted, then
    // stop waiting. An abort after dispatch means it started.
    const res = await fetch(url, { headers, signal: ac.signal, cache: 'no-store' })
    await res.body?.cancel().catch(() => {})
    return res.ok
  } catch (e: unknown) {
    const name = e && typeof e === 'object' && 'name' in e ? String(e.name) : ''
    if (name === 'AbortError' || ac.signal.aborted) return true
    console.error('[price-enrich] failed to dispatch drain:', e instanceof Error ? e.message : 'dispatch failed')
    return false
  } finally {
    clearTimeout(timer)
  }
}

export async function GET(req: Request) { return run(req) }
export async function POST(req: Request) { return run(req) }

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
