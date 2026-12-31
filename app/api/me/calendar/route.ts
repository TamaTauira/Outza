import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { eventsToIcs, SAVED_ICS_FILENAME } from '@/lib/ics'
import { isPastEvent, eventPath } from '@/lib/seo'
import { siteUrl } from '@/lib/site-url'

export const dynamic = 'force-dynamic'

export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const rows = await prisma.savedEvent.findMany({
    where: { userId: me.id },
    orderBy: { event: { date: 'asc' } },
    take: 80,
    select: {
      event: {
        select: { id: true, title: true, date: true, endDate: true, time: true, endTime: true, venueName: true, city: true },
      },
    },
  })
  const events = rows.map((row) => row.event).filter((ev) => !isPastEvent(ev)).map((ev) => ({
    ...ev,
    url: `${siteUrl()}${eventPath(ev)}`,
  }))
  const body = eventsToIcs(events, { calendarName: 'My VibePeep' })
  const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
  await recordProductMetrics(events.map((event) => ({ name: METRIC.calendar, subjectId: event.id, subjectKind: 'event' })))
  return new NextResponse(body, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${SAVED_ICS_FILENAME}"`,
    },
  })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
