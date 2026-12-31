import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import { boardCardPayload, publicPromoterPayload, resolvePublicPromoter } from '@/lib/app-follows'
import { getBoardFeed } from '@/lib/board-feed'
import { organiserNameClaimed } from '@/lib/event-overrides'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function json(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, { status: init?.status, headers: NO_STORE })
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
  const { id } = await params
  const promoter = await resolvePublicPromoter(prisma, id)
  if (!promoter) return json({ error: 'Promoter not found', code: 'promoter_not_found' }, { status: 404 })

  const me = await authenticateAppRequest(req).catch(() => null)
  const [claimed, followers, followRow, board] = await Promise.all([
    organiserNameClaimed(promoter.id),
    prisma.promoterFollow.count({ where: { promoterId: promoter.id } }),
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
