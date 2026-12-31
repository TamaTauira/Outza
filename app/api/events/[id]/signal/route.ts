import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser } from '@/lib/session'
import { recordSignal } from '@/lib/event-signals'
import { metricSurface } from '@/lib/organiser-reach'
import { analyticsAllowed } from '@/lib/audience-track'
import { BEACON_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS, publicRateLimitResponse, takePublicIpLimit } from '@/lib/public-rate-limit'
import { eventSignalBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

const COUNTER = { SHARE: 'shares', ITINERARY: 'itineraryAdds' } as const

/** Counts a share or an itinerary add. Signed-in people are counted once per event; guests add to the total only. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // Sibling-beacon controls (Phase 2 Job 4): the shared analytics gate the
  // analytics beacons use — bot/prefetch user agents and cross-site calls
  // never reach the counter — plus a per-IP limit (lib/public-rate-limit).
  if (!analyticsAllowed(req)) return new NextResponse(null, { status: 204 })
  const limit = await takePublicIpLimit(req, 'event-signal', [{ limit: BEACON_LIMIT_PER_MINUTE, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' }])
  if (!limit.allowed) return publicRateLimitResponse('Too many requests', limit.retryAfterSec)
  const { id } = await params
  const rawBody = await req.json().catch(() => ({}))
  const parsedBody = parseSchema(eventSignalBody, rawBody)
  if (!parsedBody.ok) return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  const b = parsedBody.data
  const kind = b?.kind === 'SHARE' || b?.kind === 'ITINERARY' ? (b.kind as keyof typeof COUNTER) : null
  if (!kind) return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  const exists = await prisma.event.findUnique({ where: { id }, select: { id: true } })
  if (!exists) return NextResponse.json({ ok: true })
  const me = await getSessionUser()
  const fresh = me ? await recordSignal(me.id, id, kind) : true
  if (fresh) {
    await prisma.event.update({ where: { id }, data: { [COUNTER[kind]]: { increment: 1 } } }).catch((e) => console.error('signal count failed', e?.message))
    if (kind === 'SHARE') {
      const { bumpEngagement } = await import('@/lib/engagement-store')
      await bumpEngagement(id, 'SHARE')
    }
    const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
    await recordProductMetrics([{ name: kind === 'SHARE' ? METRIC.share : METRIC.itinerary, subjectId: id, subjectKind: 'event', dim: metricSurface(b?.surface) }])
  }
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
