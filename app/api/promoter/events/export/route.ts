import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { csvWithBom } from '@/lib/organiser-reach'
import { getSessionUser, unauthorized, forbidden, isPromoter } from '@/lib/session'
import { ageDeclarationGate } from '@/lib/account-flow'

export const dynamic = 'force-dynamic'

const cell = (v: unknown) => {
  const s = v == null ? '' : String(v)
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

/** The signed-in promoter's listings as CSV. */
export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) return forbidden()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const events = await prisma.event.findMany({
    where: { promoterId: me.id },
    orderBy: { date: 'asc' },
    select: { title: true, date: true, endDate: true, time: true, endTime: true, city: true, suburb: true, venueName: true, category: true, subTags: true, isLGBTI: true, isFree: true, price: true, capacity: true, status: true, views: true, ticketClicks: true, ticketUrl: true },
  })
  const header = ['title', 'date', 'endDate', 'time', 'endTime', 'city', 'suburb', 'venue', 'category', 'subTags', 'lgbtiq', 'free', 'price', 'capacity', 'status', 'views', 'ticketClicks', 'ticketUrl']
  const lines = events.map((e) => [
    e.title, e.date.toISOString().slice(0, 10), e.endDate?.toISOString().slice(0, 10) ?? '', e.time ?? '', e.endTime ?? '',
    e.city, e.suburb ?? '', e.venueName, e.category, e.subTags.join('|'), e.isLGBTI ? 'yes' : 'no', e.isFree ? 'yes' : 'no',
    e.price ?? '', e.capacity ?? '', e.status, e.views, e.ticketClicks, e.ticketUrl ?? '',
  ].map(cell).join(','))
  const csv = csvWithBom([header.join(','), ...lines].join('\n'))
  return new NextResponse(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="vibepeep-events.csv"',
    },
  })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
