import { NextResponse } from 'next/server'
import { cronAuthorized, cronSecretAuthorized } from '@/lib/cron-auth'
import { ingestBurstDue } from '@/lib/refresh-cadence'
import { getSessionUser } from '@/lib/session'
import { REFRESH_CHUNKS, chunkById, chunkHeartbeatDue } from '@/lib/refresh-plan'
import { drainChainDue, drainDepth, LOCAL_IMPORT_DRAIN_MAX_CHAINS } from '@/lib/ingest-drain'
import { runRefreshChunk } from '@/lib/refresh'
import { writeHeartbeat } from '@/lib/job-watermark'
import { withStatementTimeout } from '@/lib/db-guard'

/**
 * One chunk per invocation. Crons call `/api/cron/refresh/<id>` with no chain.
 * A manual call with no chunk runs the first chunk, then dispatches the next so
 * the rest of the cycle continues as separate invocations.
 */
export async function handleRefreshRequest(req: Request, chunkId: string | null) {
  // Entry boundary log (RED M7): totals-warm hung 300s hourly on
  // 31 Dec with zero lines; staged logs (entry -> post-session
  // -> post-revalidate -> phase starts in lib/refresh) attribute
  // the next hang to a step instead of a four-way guess.
  console.log(`[refresh] entry chunk=${chunkId ?? '(default)'}`)
  const url = new URL(req.url)
  const forced = url.searchParams.get('force') === '1'
  // 48-hour ingest cadence (lib/refresh-cadence): a cron-secret
  // call on an off day skips before any session lookup, database
  // touch or heartbeat write — heartbeat age is the watchdog
  // signal, so a skipped run must not stamp one. Admin sessions
  // and an explicit ?force=1 after auth bypass the gate for
  // manual runs.
  if (!forced && cronSecretAuthorized(req) && !ingestBurstDue(Date.now())) {
    return NextResponse.json({ skipped: true, reason: 'off-day: ingest runs every 48 hours', chunk: chunkId })
  }
  // Cron-secret first (RED M7): cronAuthorized is secret OR
  // admin session, and with a valid secret nothing below reads
  // the session (manual derives from forced/secret only), so
  // skip the lookup entirely — auth() can hit the database for
  // a token re-check and must not hang a cron invocation under
  // saturation. No secret: the admin-session path is unchanged.
  const secretOk = cronSecretAuthorized(req)
  const me = secretOk ? null : await getSessionUser().catch(() => null)
  console.log(`[refresh] post-session chunk=${chunkId ?? '(default)'} secret=${secretOk} admin=${me?.role === 'ADMIN'}`)
  if (!cronAuthorized(req, me?.role)) return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  // A manual (admin-session) chain dispatches with the cron
  // secret, so it must carry force or the gate would skip every
  // chunk after the first on an off day.
  const manual = forced || !secretOk

  const chain = url.searchParams.get('chain') === '1' || !chunkId
  const id = chunkId ?? REFRESH_CHUNKS[0].id
  const chunk = chunkById(id)
  if (!chunk) {
    return NextResponse.json({ error: `Unknown refresh chunk: ${id}`, chunks: REFRESH_CHUNKS.map((c) => c.id) }, { status: 400 })
  }

  const result = await runRefreshChunk(chunk.id)
  // Raced like every other post-chunk write: this was the one unbounded
  // await left in the refresh route — a heartbeat that hangs would hold
  // the invocation open past the chunk's own completion. A chunk
  // whose work hard-failed does not stamp the success heartbeat
  // (chunkHeartbeatDue): at the 48-hour cadence the stamp is
  // what the 54-hour watchdog reads, and a failed burst must
  // age toward that alert instead of reading as healthy.
  if (chunkHeartbeatDue(result)) {
    await withStatementTimeout(10_000, () => writeHeartbeat(`refresh-${chunk.id}`)).catch((err) => console.error(`[refresh] heartbeat write failed for ${chunk.id}`, err instanceof Error ? err.message : err))
  } else {
    console.error(`[refresh] ${chunk.id} hard-failed; success heartbeat withheld`)
  }
  // Local-import drain (lib/ingest-drain): a window that needs
  // more batches chains the next invocation now, not at the
  // next burst 48 hours away. Sequential by construction —
  // this invocation's work is done before dispatch — so the
  // import's one-invocation-at-a-time cursor semantics hold.
  const depth = drainDepth(url.searchParams.get('drain'))
  const draining = chunk.localImport && drainChainDue({ more: result.more === true, progress: result.progress === true, depth, maxChains: LOCAL_IMPORT_DRAIN_MAX_CHAINS })
    ? await dispatchChunk(req, chunk.id, true, depth + 1)
    : false
  if (chunk.localImport && result.more && !draining) {
    console.log(`[refresh] local-import drain stopped at depth ${depth} (progress=${result.progress === true}); the window resumes next burst`)
  }
  const index = REFRESH_CHUNKS.findIndex((c) => c.id === chunk.id)
  const next = REFRESH_CHUNKS[index + 1] ?? null
  const chained = chain && next ? await dispatchChunk(req, next.id, manual) : false
  return NextResponse.json({ ...result, chunk: chunk.id, next: next?.id ?? null, chained, draining })
}

async function dispatchChunk(req: Request, chunkId: string, force = false, drain?: number): Promise<boolean> {
  const secret = process.env.CRON_SECRET?.trim()
  if (!secret) {
    console.error('[refresh] not chaining: CRON_SECRET is not set')
    return false
  }
  const url = new URL(req.url)
  url.pathname = url.pathname.replace(/\/refresh(?:\/[^/]+)?$/, `/refresh/${chunkId}`)
  url.search = ''
  // A drain dispatch continues only its own chunk: it must not
  // also walk the manual chain onward, or every drained batch
  // would dispatch the totals warm again.
  if (drain === undefined) url.searchParams.set('chain', '1')
  if (force) url.searchParams.set('force', '1')
  if (drain !== undefined) url.searchParams.set('drain', String(drain))
  const headers: Record<string, string> = { authorization: `Bearer ${secret}` }
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
  if (bypass) headers['x-vercel-protection-bypass'] = bypass
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 8_000)
  try {
    // fetch resolves on response headers. A chunk holds those until it finishes,
    // so give the next invocation time to be accepted, then stop waiting.
    const res = await fetch(url, { headers, signal: ac.signal, cache: 'no-store' })
    await res.body?.cancel().catch(() => {})
    return res.ok
  } catch (e: unknown) {
    const name = e && typeof e === 'object' && 'name' in e ? String(e.name) : ''
    if (name === 'AbortError' || ac.signal.aborted) {
      return true
    }
    const message = e instanceof Error ? e.message : 'dispatch failed'
    console.error(`[refresh] failed to dispatch ${chunkId}:`, message)
    return false
  } finally {
    clearTimeout(timer)
  }
}
