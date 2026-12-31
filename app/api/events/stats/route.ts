import { unstable_cache } from 'next/cache'
import { NextRequest, NextResponse } from 'next/server'
import { boardCitiesFor, CITY_NAMES } from '@/lib/cities'
import { CATEGORIES } from '@/lib/categories'
import { prisma } from '@/lib/prisma'
import { sydneyToday } from '@/lib/event-store'
import { PUBLIC_EVENT_TAG, PUBLIC_REVALIDATE_SECONDS, PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS, publicCacheHeaders } from '@/lib/http-cache'
import { cityQuery, parseSchema } from '@/lib/api-schemas'
import { PUBLIC_DISCOVERY_AND, filterPublicEventRows, publicSpanEligibility } from '@/lib/community-shared'

export const revalidate = 600

const cachedStats = unstable_cache(async (city: string, day: string) => {
  const today = new Date(`${day}T00:00:00.000Z`)
  const members = city && CITY_NAMES.includes(city) ? boardCitiesFor(city) : []
  const cityWhere = members.length > 1 ? { city: { in: members } } : members.length ? { city: members[0] } : {}
  // Counted through the shared judgement exactly: held-back/
  // private titles shape out in code, which no SQL count can
  // express, so the cached read carries title+category only.
  const [rows, lastRefresh] = await Promise.all([
    prisma.event.findMany({
      // Bounded + ongoing (RED #788 M5/Low): span eligibility
      // counts multi-day runs still running, the scan is capped
      // at a declared 20,000 rows, and only canonical categories
      // are tallied (anything else folds into Other).
      where: { AND: [...PUBLIC_DISCOVERY_AND, publicSpanEligibility(today)], date: { lte: new Date(today.getTime() + 365 * 86_400_000) }, ...cityWhere },
      select: { id: true, title: true, category: true, status: true, duplicateOfId: true },
      orderBy: [{ date: 'asc' }, { id: 'asc' }], // deterministic scan order (RED 795 Low)
      take: 20_001,
    }),
    prisma.refreshLog.findFirst({
      where: { status: 'completed' },
      orderBy: { endedAt: 'desc' },
      select: { endedAt: true },
    }),
  ])
  const visible = filterPublicEventRows(rows.slice(0, 20_000))
  const canonical = new Set(CATEGORIES.map((c) => c.name))
  const byCategory = new Map<string, number>()
  for (const row of visible) {
    const name = canonical.has(row.category) ? row.category : 'Other'
    byCategory.set(name, (byCategory.get(name) ?? 0) + 1)
  }
  return {
    total: visible.length,
    // Honest scan-cap labelling (RED 796 Low): total counts
    // the scanned set; at the 20,000-row cap it is a lower
    // bound, labelled in the payload itself.
    totalIsLowerBound: rows.length > 20_000,
    scanCap: 20_000,
    // Truncation signal (RED 792 Low): at the scan cap the
    // total is a lower bound and says so.
    truncated: rows.length > 20_000,
    categoriesTruncated: rows.length > 20_000, // category counts are lower bounds at the cap
    categories: [...byCategory.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    lastRefresh: lastRefresh?.endedAt?.toISOString() ?? null,
  }
}, ['event-stats-v17'], { revalidate: PUBLIC_REVALIDATE_SECONDS, tags: [PUBLIC_EVENT_TAG] })

export async function GET(request: NextRequest) {
  try {
    const parsedQuery = parseSchema(cityQuery, { city: request.nextUrl.searchParams.get('city') })
    if (!parsedQuery.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const city = parsedQuery.data.city ?? ''
    const day = sydneyToday().toISOString().slice(0, 10)
    const stats = await cachedStats(city, day)
    return NextResponse.json(stats, { headers: publicCacheHeaders(PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS) })
  } catch (err: any) {
    console.error('Error fetching stats:', err instanceof Error ? err.name : 'unknown')
    return NextResponse.json({ total: 0, totalIsLowerBound: false, scanCap: 20_000, categories: [], lastRefresh: null, truncated: false, categoriesTruncated: false }, { status: 500, headers: { 'cache-control': 'no-store' } })
  }
}
