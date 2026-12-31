import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser } from '@/lib/session'
import { MAX_ADS_PER_EVENT, activeAdWhere, localAdEventBookable } from '@/lib/local-ads'
import { cardPaymentsLive } from '@/lib/payments-mode'

export const dynamic = 'force-dynamic'

/** GET ?eventId=  -> live recommendations beneath an event (public). Counts an impression per load. */
export async function GET(req: Request) {
  const eventId = new URL(req.url).searchParams.get('eventId')
  if (!eventId) return NextResponse.json({ error: 'eventId required' }, { status: 400 })
  const [ads, me, event] = await Promise.all([
    prisma.localAd.findMany({
      where: activeAdWhere(eventId), orderBy: { startsAt: 'asc' }, take: MAX_ADS_PER_EVENT,
      select: { id: true, kind: true, businessName: true, blurb: true, address: true, promoterId: true, url: true },
    }),
    getSessionUser(),
    prisma.event.findUnique({ where: { id: eventId }, select: { date: true, endDate: true, status: true } }),
  ])
  if (ads.length) prisma.localAd.updateMany({ where: { id: { in: ads.map((a) => a.id) } }, data: { views: { increment: 1 } } }).catch((e) => console.error('local-ad views', e))
  // An event checkout would refuse (validateLocalAd's bookability test:
  // ended, or not going ahead) reports no free slots — its live
  // recommendations still show, but the page offers no purchase.
  const bookable = !!event && localAdEventBookable(event)
  return NextResponse.json({
    ads: ads.map(({ promoterId, url, ...a }) => ({ ...a, host: (() => { try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' } })(), mine: !!me && me.id === promoterId })),
    slotsLeft: bookable ? Math.max(0, MAX_ADS_PER_EVENT - ads.length) : 0,
    youHaveOne: !!me && ads.some((a) => a.promoterId === me.id),
    testMode: !cardPaymentsLive(),
  })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
