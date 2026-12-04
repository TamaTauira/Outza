import { prisma } from '@/lib/prisma'
import { CITIES } from '@/lib/cities'
import { sydneyToday } from '@/lib/event-store'
import { lastRefreshAt } from '@/lib/seo-server'
import { visibleTopSaved } from '@/lib/promoter-rules'

export type SupplySnapshot = {
  events: number
  cities: number
  sources: number
  updated: string | null
  /** Real first-party audience for the last 7 Sydney days. Null when it cannot be read. */
  audience: {
    browsers: number
    saves: number
    /** The 7 Sydney days before this week's window, for the trend. */
    browsersPrevWeek: number
    savesPrevWeek: number
    /** Distinct events saved at least once in this week's window. */
    savedEvents: number
    topSaved: { title: string; venue: string; saves: number } | null
  } | null
}

/** Real catalogue counts. Returns null when the database cannot be read, and never fills in a guess. */
export async function supplySnapshot(): Promise<SupplySnapshot | null> {
  try {
    const today = sydneyToday()
    const from = new Date(`${today.toISOString().slice(0, 10)}T00:00:00.000Z`)
    const where = { date: { gte: from } }
    const [events, cityRows, sourceRows, refresh] = await Promise.all([
      prisma.event.count({ where }),
      prisma.event.groupBy({ by: ['city'], where }),
      prisma.event.groupBy({ by: ['source'], where }),
      lastRefreshAt(),
    ])
    return {
      events,
      // The product has nine selectable cities; ingest-only cities (Newcastle,
      // Wollongong) fold into Sydney and are never counted as their own city.
      cities: cityRows.filter((row) => row.city && CITIES.some((city) => city.name === row.city)).length,
      sources: sourceRows.filter((row) => row.source).length,
      updated: refresh?.toISOString() ?? null,
      audience: await audienceSnapshot(from),
    }
  } catch (err) {
    console.error('promoter supply snapshot failed', err instanceof Error ? err.message : err)
    return null
  }
}

/** Audience-side proof, computed from the product's own first-party counts. */
async function audienceSnapshot(from: Date): Promise<SupplySnapshot['audience']> {
  try {
    // One window for both metrics: the last 7 Sydney days, today included.
    // Honest edge: `from` is Sydney today at UTC midnight (the codebase's
    // date convention), so the browsers day-strings cover 7 whole Sydney
    // calendar days while the saves window opens at that UTC midnight —
    // part-way through the earliest Sydney day — and misses that day's
    // first hours of saves. Both weeks use the same convention, so the
    // week-on-week trend is like-for-like; the counts are "this week"
    // figures, not exact calendar-day sums.
    const days = Array.from({ length: 7 }, (_, i) => new Date(from.getTime() - i * 86400000).toISOString().slice(0, 10))
    const prevDays = Array.from({ length: 7 }, (_, i) => new Date(from.getTime() - (7 + i) * 86400000).toISOString().slice(0, 10))
    const windowStart = new Date(from.getTime() - 6 * 86400000)
    const prevWindowStart = new Date(from.getTime() - 13 * 86400000)
    const [visitorRows, prevVisitorRows, saves, savesPrevWeek, savedGroups, topGroups] = await Promise.all([
      prisma.audienceDay.groupBy({ by: ['visitorId'], where: { day: { in: days } } }),
      prisma.audienceDay.groupBy({ by: ['visitorId'], where: { day: { in: prevDays } } }),
      prisma.savedEvent.count({ where: { createdAt: { gte: windowStart } } }),
      prisma.savedEvent.count({ where: { createdAt: { gte: prevWindowStart, lt: windowStart } } }),
      prisma.savedEvent.groupBy({ by: ['eventId'], where: { createdAt: { gte: windowStart } } }),
      prisma.savedEvent.groupBy({
        by: ['eventId'],
        where: { createdAt: { gte: windowStart } },
        _count: { eventId: true },
        orderBy: { _count: { eventId: 'desc' } },
        take: 25,
      }),
    ])
    let topSaved: { title: string; venue: string; saves: number } | null = null
    const candidates = topGroups.filter((group) => group._count.eventId >= 3)
    if (candidates.length) {
      const events = await prisma.event.findMany({
        where: { id: { in: candidates.map((group) => group.eventId) }, date: { gte: from }, hidden: false, deletedAt: null },
        select: { id: true, title: true, venueName: true, moderationStatus: true, approvalState: true, status: true },
      })
      const byId = new Map(events.map((event) => [event.id, event]))
      for (const group of candidates) {
        const event = byId.get(group.eventId)
        if (!event) continue
        // The codebase's public-visibility standard (publicReportHref):
        // unapproved, moderation-hidden and cancelled listings are not public.
        if (event.approvalState && event.approvalState !== 'APPROVED') continue
        if (event.moderationStatus === 'review' || event.moderationStatus === 'hidden') continue
        if (event.status === 'CANCELLED') continue
        topSaved = { title: event.title, venue: event.venueName, saves: group._count.eventId }
        break
      }
    }
    return { browsers: visitorRows.length, saves, browsersPrevWeek: prevVisitorRows.length, savesPrevWeek, savedEvents: savedGroups.length, topSaved: visibleTopSaved(topSaved) }
  } catch (err) {
    console.error('promoter audience snapshot failed', err instanceof Error ? err.message : err)
    return null
  }
}
