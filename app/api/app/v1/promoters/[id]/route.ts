import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import { boardCardPayload, publicPromoterPayload, resolvePublicPromoter } from '@/lib/app-follows'
import { getBoardFeed } from '@/lib/board-feed'
import { organiserNameClaimed } from '@/lib/event-overrides'
import { takePublicIpLimit, PUBLIC_WINDOW_MINUTE_MS } from '@/lib/public-rate-limit'
import { publicFollowerFilter } from '@/lib/public-promoter'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  return NextResponse.json(body, { status: init?.status, headers: { ...NO_STORE, ...init?.headers } })
}

/**
 * The native app's public promoter page — the /organisers/[id] page
 * behind a JSON door. Public: no token needed, and a bearer token
 * only adds the viewer's own follow state (the reactions door's
 * optional-auth pattern). Who counts as public is the organiser
 * page's own judgement (lib/app-follows resolvePublicPromoter over
 * lib/public-promoter): a consumer account, a private/test promoter
 * and a nonexistent id are the same 404. Upcoming events come from
 * the board feed scoped to this promoter, so they arrive in the
 * app's card shape with the board's public filters (hidden, review,
 * cancelled, duplicate, community redaction) already applied — a
 * stricter set than the web page's own list query, deliberately.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    return await get(req, params)
  } catch (err) {
    console.error('[app promoter page] failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.', code: 'internal_error' }, { status: 500 })
  }
}

export async function POST() {
  return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 })
}

async function get(req: Request, params: Promise<{ id: string }>) {
  // Public door, board-feed cost per call: per-IP bound (beacon
  // precedent), fails open on counter errors.
  const limit = await takePublicIpLimit(req, 'app-promoter-page', [
    { limit: 120, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' },
  ])
  if (!limit.allowed) {
    return NextResponse.json(
      { error: 'Too many requests. Try again shortly.', code: 'rate_limited', retryAfterSec: limit.retryAfterSec },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(limit.retryAfterSec) } },
    )
  }
  const { id } = await params
  const promoter = await resolvePublicPromoter(prisma, id)
  if (!promoter) return json({ error: 'Promoter not found', code: 'promoter_not_found' }, { status: 404 })

  const me = await authenticateAppRequest(req).catch(() => null)
  const [claimed, followers, followRow, board] = await Promise.all([
    organiserNameClaimed(promoter.id),
    prisma.promoterFollow.count({ where: { promoterId: promoter.id, ...publicFollowerFilter() } }),
    me
      ? prisma.promoterFollow.findUnique({
          where: { followerId_promoterId: { followerId: me.id, promoterId: promoter.id } },
          select: { followerId: true },
        })
      : Promise.resolve(null),
    getBoardFeed({
      page: 1, limit: 24, search: '', categories: [], subTags: [], suburb: '',
      isFree: false, isLGBTI: false, dateFrom: '', dateTo: '', timeFrom: '',
      sortBy: 'date', city: '', promoterId: promoter.id,
    }),
  ])

  return json({
    promoter: publicPromoterPayload(promoter, {
      claimed,
      followers,
      following: !!followRow,
    }),
    events: board.events.map((event) => boardCardPayload(event)),
  })
}

// Explicit 405s: the framework default carries a public cache header.
export async function PUT() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function PATCH() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function DELETE() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function OPTIONS() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD' } }) }
