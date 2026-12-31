import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import { boardCardPayload, publicVenuePayload } from '@/lib/app-follows'
import { getBoardFeed } from '@/lib/board-feed'
import { venueKey } from '@/lib/together'
import { publicVenue } from '@/lib/venue-access'
import { takePublicIpLimit, PUBLIC_WINDOW_MINUTE_MS } from '@/lib/public-rate-limit'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  return NextResponse.json(body, { status: init?.status, headers: { ...NO_STORE, ...init?.headers } })
}

/**
 * The native app's public venue page — the /venues/[id] page behind
 * a JSON door. The segment resolves exactly as the web page resolves
 * it (lib/venue-access publicVenue: venue id first, then venue key),
 * and the payload carries only what that page shows — the contact
 * email and completeness score the web API includes for its tools
 * never reach the app, and the follower count stays manager-only
 * (null here). Public: no token needed; a bearer token only adds
 * the viewer's own follow state, judged under both follow keys the
 * web counts (venueKey(name, city) and the venue's own key).
 * Upcoming events come from the board feed scoped to this venue, in
 * the app's card shape with the board's public filters applied.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    return await get(req, params)
  } catch (err) {
    console.error('[app venue page] failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.', code: 'internal_error' }, { status: 500 })
  }
}

export async function POST() {
  return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 })
}

async function get(req: Request, params: Promise<{ id: string }>) {
  // Public door, board-feed cost per call: per-IP bound (beacon
  // precedent), fails open on counter errors.
  const limit = await takePublicIpLimit(req, 'app-venue-page', [
    { limit: 120, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' },
  ])
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Too many requests. Try again shortly.', code: 'rate_limited', retryAfterSec: limit.retryAfterSec },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(limit.retryAfterSec) } },
    )
  }
  const { id: routeParam } = await params
  if (!routeParam || routeParam.length > 256) {
    return json({ error: 'Venue not found', code: 'venue_not_found' }, { status: 404 })
  }
  const venue = await publicVenue(routeParam)
  if (!venue) return json({ error: 'Venue not found', code: 'venue_not_found' }, { status: 404 })

  const me = await authenticateAppRequest(req).catch(() => null)
  const [keyRow, board] = await Promise.all([
    prisma.venue.findUnique({ where: { id: venue.id }, select: { key: true } }),
    getBoardFeed({
      page: 1, limit: 24, search: '', categories: [], subTags: [], suburb: '',
      isFree: false, isLGBTI: false, dateFrom: '', dateTo: '', timeFrom: '',
      sortBy: 'date', city: '', promoterId: '', venueId: venue.id,
    }),
  ])
  const keys = [...new Set([venueKey(venue.name, venue.city), keyRow?.key].filter(Boolean) as string[])]
  const followRow = me
    ? await prisma.venueFollow.findFirst({
        where: { userId: me.id, venueKey: { in: keys } },
        select: { venueKey: true },
      })
    : null

  return json({
    venue: publicVenuePayload(venue, { following: !!followRow }),
    events: board.events.map((event) => boardCardPayload(event)),
  })
}

// Explicit 405s: the framework default carries a public cache header.
export async function PUT() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function PATCH() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function DELETE() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function OPTIONS() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD' } }) }
