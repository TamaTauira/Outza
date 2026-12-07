import { prisma } from '@/lib/prisma'
import { CITIES, cityDef } from '@/lib/cities'
import { assessEditorial, EDITORIAL_GUIDES, editorialPath } from '@/lib/editorial'
import { addDaysKey, cityPath, cityToday, eventPath } from '@/lib/seo'
import { resolveEventEnded } from '@/lib/event-ended'
import { loadCityGuideModels } from '@/lib/seo-server'
import { siteUrl } from '@/lib/site-url'
import { addDaysStr, localPath, occurrences, todayIn, MAX_AHEAD_DAYS } from '@/lib/local-shared'
import { HELD_BACK_TITLE_NOT, PUBLIC_EVENT_AND } from '@/lib/community-shared'
import { hiddenFromPublic } from '@/lib/listing-visibility'
import { communitySitemapPaths } from '@/lib/community'
import { footerPaths } from '@/lib/site-links'

const PAGE = 2000
const memory = new Map<string, { at: number; body: string }>()
const TTL = 60 * 60 * 1000

export function xmlHeaders(): HeadersInit {
  return {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'public, s-maxage=3600, stale-while-revalidate=86400',
  }
}

function cached(key: string, build: () => Promise<string>): Promise<string> {
  const hit = memory.get(key)
  if (hit && Date.now() - hit.at < TTL) return Promise.resolve(hit.body)
  return build().then((body) => {
    memory.set(key, { at: Date.now(), body })
    return body
  })
}

const day = (key: string) => new Date(`${key}T00:00:00.000Z`)

function eventWhere() {
  const earliest = CITIES.map((c) => cityToday(c)).sort()[0]
  return {
    duplicateOfId: null,
    status: { not: 'CANCELLED' as const },
    AND: [...PUBLIC_EVENT_AND, { OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] }],
    OR: [{ date: { gte: day(earliest) } }, { endDate: { gte: day(earliest) } }],
    date: { lte: day(addDaysKey(earliest, 365)) },
  }
}

function esc(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function urlset(urls: { loc: string; lastmod?: Date | null }[]) {
  const body = urls.map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod.toISOString()}</lastmod>` : ''}</url>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`
}

export async function eventSitemapPages(): Promise<number> {
  const n = await prisma.event.count({ where: eventWhere() }).catch(() => 0)
  return Math.max(0, Math.ceil(n / PAGE))
}

export function sitemapIndexXml() {
  return cached('index', async () => {
    const origin = siteUrl()
    const pages = await eventSitemapPages()
    const locs = [`${origin}/sitemaps/guides.xml`, ...Array.from({ length: pages }, (_, i) => `${origin}/sitemaps/events/${i + 1}.xml`)]
    const body = locs.map((loc) => `  <sitemap><loc>${esc(loc)}</loc></sitemap>`).join('\n')
    return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`
  })
}

export function guidesSitemapXml() {
  return cached('guides', async () => {
    const origin = siteUrl()
    const now = new Date()
    const urls: { loc: string; lastmod?: Date | null }[] = [
      { loc: `${origin}/`, lastmod: now },
      { loc: `${origin}/map`, lastmod: now },
      { loc: `${origin}/pricing`, lastmod: now },
      { loc: `${origin}/about`, lastmod: now },
      { loc: `${origin}/faq`, lastmod: now },
      { loc: `${origin}/contact`, lastmod: now },
      { loc: `${origin}/promoters`, lastmod: now },
      { loc: `${origin}/local`, lastmod: now },
      { loc: `${origin}/how-listings-work`, lastmod: now },
      ...footerPaths().filter((path) => path !== '/how-listings-work' && path !== '/local').map((path) => ({ loc: `${origin}${path}`, lastmod: now })),
    ]
    const [locals, models] = await Promise.all([
      prisma.localListing.findMany({
        where: { status: 'APPROVED', expiresAt: { gte: now }, duplicateOfId: null, ...HELD_BACK_TITLE_NOT },
        select: { id: true, title: true, city: true, updatedAt: true, startDate: true, endDate: true, startTime: true, endTime: true, recurrence: true, recurUntil: true },
        take: 2000,
      }).catch(() => []),
      loadCityGuideModels(),
    ])
    const guideModels = models.map((row) => row.model)
    for (const model of guideModels) {
      if (!model.ok) continue
      for (const guide of model.decisions) {
        if (!guide.index) continue
        urls.push({ loc: `${origin}${guide.path}`, lastmod: now })
      }
      for (const season of model.seasons) {
        if (!season.index) continue
        urls.push({ loc: `${origin}${season.path}`, lastmod: now })
      }
    }
    for (const guide of EDITORIAL_GUIDES) {
      const perCity = CITIES.map((city, i) => guideModels[i]?.decisions.find((d) => d.path === cityPath(city, guide.topic))?.total ?? 0)
      if (!assessEditorial(perCity).index) continue
      urls.push({ loc: `${origin}${editorialPath(guide.slug)}`, lastmod: now })
    }
    const communityPaths = await communitySitemapPaths().catch(() => [] as string[])
    for (const path of communityPaths) {
      if (path === '/community') continue
      urls.push({ loc: `${origin}${path}`, lastmod: now })
    }
    for (const l of locals) {
      const today = todayIn(cityDef(l.city).tz)
      if (!occurrences(l, today, addDaysStr(today, MAX_AHEAD_DAYS)).length) continue
      urls.push({ loc: `${origin}${localPath(l)}`, lastmod: l.updatedAt })
    }
    const seen = new Set<string>()
    return urlset(urls.filter((u) => (seen.has(u.loc) ? false : (seen.add(u.loc), true))))
  })
}

export function eventsSitemapXml(page: number) {
  const safe = Math.max(1, page)
  return cached(`events-${safe}`, async () => {
    const origin = siteUrl()
    const events = await prisma.event.findMany({
      where: eventWhere(),
      select: { id: true, title: true, date: true, endDate: true, time: true, endTime: true, endsAt: true, startsAt: true, city: true, updatedAt: true, lastVerifiedAt: true, occurrences: { select: { startsAt: true, endsAt: true, timezone: true, allDay: true, status: true }, orderBy: { startsAt: 'asc' } } },
      orderBy: { id: 'asc' },
      skip: (safe - 1) * PAGE,
      take: PAGE,
    }).catch(() => [])
    const visible = events.filter((e) => !resolveEventEnded(e, e.occurrences) && !hiddenFromPublic(e))
    return urlset(visible.map((e) => ({ loc: `${origin}${eventPath(e)}`, lastmod: e.lastVerifiedAt ?? e.updatedAt })))
  })
}
