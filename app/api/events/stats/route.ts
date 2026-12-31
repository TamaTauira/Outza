import { unstable_cache } from 'next/cache'
import { NextRequest, NextResponse } from 'next/server'
import { CITY_NAMES } from '@/lib/cities'
import { prisma } from '@/lib/prisma'
import { sydneyToday } from '@/lib/event-store'
import { PUBLIC_EVENT_TAG, PUBLIC_REVALIDATE_SECONDS, PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS, publicCacheHeaders } from '@/lib/http-cache'
import { cityQuery, parseSchema } from '@/lib/api-schemas'
import { PUBLIC_EVENT_AND } from '@/lib/community-shared'

export const revalidate = 600

const cachedStats = unstable_cache(async (city: string, day: string) => {
  const today = new Date(`${day}T00:00:00.000Z`)
  const cityWhere = city && CITY_NAMES.includes(city) ? { city } : {}
  const [total, categories, lastRefresh] = await Promise.all([
    prisma.event.count({ where: { date: { gte: today }, duplicateOfId: null, status: { not: 'CANCELLED' }, AND: [...PUBLIC_EVENT_AND], ...cityWhere } }),
    prisma.event.groupBy({
      by: ['category'],
      _count: true,
      where: { date: { gte: today }, duplicateOfId: null, status: { not: 'CANCELLED' }, AND: [...PUBLIC_EVENT_AND], ...cityWhere },
      orderBy: { _count: { category: 'desc' } },
    }),
    prisma.refreshLog.findFirst({
      where: { status: 'completed' },
      orderBy: { endedAt: 'desc' },
      select: { endedAt: true },
    }),
  ])
  return {
    total,
    categories: categories.map((c) => ({ name: c.category, count: c._count })),
    lastRefresh: lastRefresh?.endedAt?.toISOString() ?? null,
  }
}, ['event-stats-v3'], { revalidate: PUBLIC_REVALIDATE_SECONDS, tags: [PUBLIC_EVENT_TAG] })

export async function GET(request: NextRequest) {
  try {
    const parsedQuery = parseSchema(cityQuery, { city: request.nextUrl.searchParams.get('city') })
    if (!parsedQuery.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const city = parsedQuery.data.city ?? ''
    const day = sydneyToday().toISOString().slice(0, 10)
    const stats = await cachedStats(city, day)
    return NextResponse.json(stats, { headers: publicCacheHeaders(PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS) })
  } catch (err: any) {
    console.error('Error fetching stats:', err?.message)
    return NextResponse.json({ total: 0, categories: [], lastRefresh: null }, { status: 500 })
  }
}
