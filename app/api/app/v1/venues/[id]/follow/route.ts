import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import {
  followAgeGate,
  followMetricAllowed,
  parseFollowBody,
  setVenueFollow,
} from '@/lib/app-follows'
import { FOLLOWS_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'
import { venueKey } from '@/lib/together'
import { publicVenue } from '@/lib/venue-access'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function json(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, { status: init?.status, headers: NO_STORE })
}

/**
 * Follow / unfollow a venue from the native app. The web writes
 * venue follows through POST /api/me/follows (kind 'venue', keyed by
 * venueKey(name, city)); this door resolves the venue by id or key
 * exactly as the public page does, then writes that same
 * VenueFollow row under that same key, so app and web follows are
 * one list feeding the same home/watch surfaces. The body is strict
 * and capped, an undeclared-age or under-15 account cannot add a
 * follow (unfollowing is never age-gated), and new follows are
 * rate-limited. The follower count is manager-only on the web, so
 * it is null here. The write sends no email or push and enrols
 * nobody in anything; the aggregate follow metric the web door
 * records is mirrored for adults only.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await authenticateAppRequest(req)
  if (!me) return json({ error: 'Please sign in to do that.', code: 'unauthorized' }, { status: 401 })
  const { id: routeParam } = await params
  const capped = await readJsonBodyCapped(req, FOLLOWS_BODY_MAX_BYTES)
  if (!capped.ok && capped.tooLarge) {
    return json({ error: 'That request is too large.', code: 'body_too_large' }, { status: 413 })
  }
  const body = capped.ok ? parseFollowBody(capped.value) : null
  if (!body) {
    return json({ error: 'Say whether to follow.', code: 'invalid_body' }, { status: 400 })
  }
  if (!routeParam || routeParam.length > 256) {
    return json({ error: 'Venue not found', code: 'venue_not_found' }, { status: 404 })
  }
  const venue = await publicVenue(routeParam)
  if (!venue) return json({ error: 'Venue not found', code: 'venue_not_found' }, { status: 404 })

  if (body.follow) {
    const ageGate = followAgeGate(me.birthYear)
    if (ageGate) {
      return json(
        { error: ageGate.error, code: ageGate.code, ageState: ageGate.ageState },
        { status: ageGate.status },
      )
    }
  }

  const keyRow = await prisma.venue.findUnique({
    where: { id: venue.id },
    select: { key: true },
  })
  const key = venueKey(venue.name, venue.city)
  const keys = [...new Set([key, keyRow?.key].filter(Boolean) as string[])]
  const result = await setVenueFollow(prisma, {
    userId: me.id,
    key,
    keys,
    venueName: venue.name,
    city: venue.city,
    follow: body.follow,
  })
  if (result.status !== 200) return json({ error: result.error, code: result.code }, { status: result.status })

  if (body.follow && result.changed && followMetricAllowed(me.birthYear)) {
    const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
    await recordProductMetrics([
      { name: METRIC.followVenue, subjectId: '', subjectKind: 'catalog', dim: key.slice(0, 80) },
    ])
  }
  return json({ following: result.following, followers: null })
}
