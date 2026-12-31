import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import { boardCardPayload, publicVenuePayload } from '@/lib/app-follows'
import { getBoardFeed } from '@/lib/board-feed'
import { venueKey } from '@/lib/together'
import { publicVenue } from '@/lib/venue-access'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function json(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, { status: init?.status, headers: NO_STORE })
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
