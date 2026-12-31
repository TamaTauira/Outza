import { NextResponse } from 'next/server'
import { bumpVenueMetric } from '@/lib/venue-access'
import { analyticsAllowed } from '@/lib/audience-track'
import { BEACON_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS, publicRateLimitResponse, takePublicIpLimit } from '@/lib/public-rate-limit'
import { parseSchema, venueSignalBody } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

const KINDS: Record<string, string> = {
  view: 'PROFILE_VIEWS',
  website: 'WEBSITE_CLICKS',
  directions: 'DIRECTIONS_CLICKS',
  share: 'SHARES',
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // Sibling-beacon controls (Phase 2 Job 4): the shared analytics gate the
  // analytics beacons use — bot/prefetch user agents and cross-site calls
  // never reach the counter — plus a per-IP limit (lib/public-rate-limit).
  if (!analyticsAllowed(req)) return new NextResponse(null, { status: 204 })
  const limit = await takePublicIpLimit(req, 'venue-signal', [{ limit: BEACON_LIMIT_PER_MINUTE, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' }])
  if (!limit.allowed) return publicRateLimitResponse('Too many requests', limit.retryAfterSec)
  const { id } = await params
  const rawBody = await req.json().catch(() => ({}))
  const parsedBody = parseSchema(venueSignalBody, rawBody)
  if (!parsedBody.ok) return NextResponse.json({ error: 'Unknown signal' }, { status: 400 })
  const body = parsedBody.data
  const metric = KINDS[String(body?.kind || '')]
  if (!metric) return NextResponse.json({ error: 'Unknown signal' }, { status: 400 })
  await bumpVenueMetric(id, metric).catch(() => {})
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
