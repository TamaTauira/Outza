import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { eventsToIcs, SAVED_ICS_FILENAME } from '@/lib/ics'
import { isPastEvent, eventPath } from '@/lib/seo'
import { siteUrl } from '@/lib/site-url'
import { COMMUNITY_REDACTION_SELECT, isSchoolTreatmentRow, redactCommunityPublic, savedRowTombstoned } from '@/lib/community-shared'

export const dynamic = 'force-dynamic'

export async function GET() {
  const me = await getSessionUser().catch(() => null)
  if (!me) return unauthorized()
  const rows = await prisma.savedEvent.findMany({
    where: { userId: me.id, event: { OR: [{ date: { gte: new Date(Date.now() - 400 * 86_400_000) } }, { endDate: { gte: new Date(Date.now() - 86_400_000) } }, { endsAt: { gt: new Date() } }] } },
    orderBy: [{ event: { date: 'asc' } }, { event: { id: 'asc' } }],
    // Wider than the export cap: filtering (past/tombstoned)
    // happens before the 80 cap, so cancelled/past rows cannot
    // starve live saves out of the file (RED #789 Low).
    take: 500,
    select: {
      event: {
        select: { id: true, title: true, date: true, endDate: true, time: true, endTime: true, venueName: true, venueAddress: true, suburb: true, description: true, organiserName: true, imageUrl: true, latitude: true, longitude: true, city: true, deletedAt: true, approvalState: true, hidden: true, moderationStatus: true, status: true, duplicateOfId: true, ...COMMUNITY_REDACTION_SELECT },
      },
    },
  })
  // Calendar export judges like the saved list (RED #788 H3):
  // tombstoned rows (incl. cancelled/duplicate/held-back) never
  // export, and community rows export redacted.
  const upcoming = rows.map((row) => row.event).filter((ev) => !isPastEvent(ev))
  const omitted = upcoming.filter((ev) => savedRowTombstoned(ev)).length
  const events = upcoming
    .filter((ev) => !savedRowTombstoned(ev))
    .slice(0, 80)
    .map((ev) => {
      const opened = redactCommunityPublic(ev)
      return {
        id: opened.id, title: opened.title, date: opened.date, endDate: opened.endDate,
        time: opened.time, endTime: opened.endTime, venueName: opened.venueName, city: opened.city,
        url: `${siteUrl()}${isSchoolTreatmentRow(ev) ? `/events/listing-${opened.id}` : eventPath(opened)}`,
      }
    })
  const body = eventsToIcs(events, { calendarName: 'My VibePeep' })
  const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
  await recordProductMetrics(events.map((event) => ({ name: METRIC.calendar, subjectId: event.id, subjectKind: 'event' })))
  return new NextResponse(body, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${SAVED_ICS_FILENAME}"`,
      // Cancelled/pulled signal (RED #789 Low): how many upcoming
      // saves were omitted as no-longer-public, never silent.
      'x-vibepeep-calendar-omitted': String(omitted),
      'x-vibepeep-calendar-truncated': rows.length >= 500 || upcoming.filter((ev) => !savedRowTombstoned(ev)).length > 80 ? 'true' : 'false',
      'cache-control': 'no-store',
    },
  })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
