import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized, forbidden, isPromoter } from '@/lib/session'
import { ageDeclarationGate } from '@/lib/account-flow'

export const dynamic = 'force-dynamic'

/** The signed-in promoter's local business recommendations. */
export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) return forbidden()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const ads = await prisma.localAd.findMany({
    where: { promoterId: me.id, status: { in: ['ACTIVE', 'PENDING'] } }, orderBy: { createdAt: 'desc' }, take: 200,
    select: { id: true, kind: true, businessName: true, blurb: true, status: true, amountCents: true, paymentMode: true, endsAt: true, views: true, clicks: true, createdAt: true, event: { select: { id: true, title: true, date: true, venueName: true } } },
  })
  return NextResponse.json({ ads })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
