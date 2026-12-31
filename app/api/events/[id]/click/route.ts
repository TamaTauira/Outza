import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser } from '@/lib/session'
import { recordSignal } from '@/lib/event-signals'
import { recordCampaignConversion } from '@/lib/sponsorship-store'
import { analyticsAllowed } from '@/lib/audience-track'
import { BEACON_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS, publicRateLimitResponse, takePublicIpLimit } from '@/lib/public-rate-limit'
import { eventClickBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

/** Records an outbound "Get tickets" or "More info" click for promoter analytics. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // Sibling-beacon controls (Phase 2 Job 4): the shared analytics gate the
  // analytics beacons use — bot/prefetch user agents and cross-site calls
  // never reach the counter — plus a per-IP limit (lib/public-rate-limit).
  if (!analyticsAllowed(req)) return new NextResponse(null, { status: 204 })
  const limit = await takePublicIpLimit(req, 'event-click', [{ limit: BEACON_LIMIT_PER_MINUTE, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' }])
  if (!limit.allowed) return publicRateLimitResponse('Too many requests', limit.retryAfterSec)
  const { id } = await params
  const raw = await req.text().catch(() => '')
  let info = false
  try {
    const parsedBody = parseSchema(eventClickBody, raw ? JSON.parse(raw) : {})
    info = parsedBody.ok && parsedBody.data.kind === 'info'
  } catch { /* older beacons send no body and stay Get tickets */ }
  if (info) {
    const exists = await prisma.event.findUnique({ where: { id }, select: { id: true } })
    if (exists) {
      const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
      await recordProductMetrics([{ name: METRIC.info, subjectId: id, subjectKind: 'event' }])
    }
    return NextResponse.json({ ok: true })
  }
  const n = await prisma.event.updateMany({ where: { id }, data: { ticketClicks: { increment: 1 } } }).catch((e) => { console.error('click count failed', e?.message); return { count: 0 } })
  if (n.count) {
    const me = await getSessionUser().catch(() => null)
    if (me) await recordSignal(me.id, id, 'TICKET')
    await recordCampaignConversion(id, 'TICKET', me?.id)
    const { bumpEngagement } = await import('@/lib/engagement-store')
    await bumpEngagement(id, 'TICKET')
    const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
    await recordProductMetrics([{ name: METRIC.ticket, subjectId: id, subjectKind: 'event' }])
  }
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
