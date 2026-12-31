import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import { isPromoter } from '@/lib/session'
import { ageDeclarationGate } from '@/lib/account-flow'
import { gatePromoterEventCounters } from '@/lib/promoter-events-payload'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function unauthorized() {
  return NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401, headers: NO_STORE })
}

function json(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, { status: init?.status, headers: NO_STORE })
}

const eventSelect = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true,
  venueName: true, suburb: true, city: true, category: true, isFree: true, price: true,
  imageUrl: true, status: true, hidden: true, moderationStatus: true,
  views: true, ticketClicks: true,
  promotions: { orderBy: { createdAt: 'desc' as const }, select: { status: true } },
  _count: { select: { savedBy: true } },
}

/**
 * The native app's promoter surface (read-only): the signed-in
 * promoter's own listings with their states — including the
 * first-listing hold's "In review" (moderationStatus 'review') — plus
 * the reach counters under the SAME payload gate as the web
 * dashboard (lib/promoter-events-payload: counters leave the server
 * only for Pro/admin accounts, campaign-backed events, or events
 * with an ACTIVE/EXPIRED promotion; otherwise they are null).
 *
 * Mirrors the web GET /api/promoter/events guards exactly: promoter
 * role only, then the Children's Code age-declaration gate. The web
 * dashboard's other payload parts (claims, passes, ads, billing) are
 * deliberately not in this minimal door; listing creation/editing
 * stays on the website in this phase.
 */
export async function GET(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) {
    return json({ error: 'Promoter accounts only.' }, { status: 403 })
  }
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return json({ error: ageGate.error }, { status: ageGate.status })

  const [events, user, campaignRows] = await Promise.all([
    prisma.event.findMany({
      where: { promoterId: me.id },
      orderBy: { date: 'asc' },
      select: eventSelect,
    }),
    prisma.user.findUnique({ where: { id: me.id }, select: { proUntil: true } }),
    // Guarded exactly as the web route guards it: if the Campaign
    // table cannot be read, Pro and promotions still gate correctly.
    prisma.campaign.findMany({
      where: { promoterId: me.id, status: { in: ['ACTIVE', 'EXPIRED', 'PAUSED'] } },
      select: { eventId: true },
    }).catch((err) => {
      console.error('[app promoter] campaign unlock lookup failed', err instanceof Error ? err.message : err)
      return [] as { eventId: string }[]
    }),
  ])

  const gated = gatePromoterEventCounters(events, {
    pro: me.role === 'ADMIN' || (!!user?.proUntil && user.proUntil > new Date()),
    campaignEventIds: new Set(campaignRows.map((row) => row.eventId)),
  })

  return json({
    events: gated.map((event) => ({
      id: event.id,
      title: event.title,
      date: event.date,
      endDate: event.endDate,
      time: event.time,
      endTime: event.endTime,
      venueName: event.venueName,
      suburb: event.suburb,
      city: event.city,
      category: event.category,
      isFree: event.isFree,
      price: event.price,
      imageUrl: event.imageUrl,
      status: event.status,
      hidden: event.hidden,
      moderationStatus: event.moderationStatus,
      views: event.views,
      ticketClicks: event.ticketClicks,
      saves: event._count.savedBy,
    })),
  })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
