import { prisma } from '@/lib/prisma'
import { CITIES, cityDef } from '@/lib/cities'
import { assessEditorial, EDITORIAL_GUIDES, editorialPath } from '@/lib/editorial'
import { addDaysKey, cityPath, cityToday, eventPath } from '@/lib/seo'
import { resolveEventEnded } from '@/lib/event-ended'
import { loadCityGuideModels } from '@/lib/seo-server'
import { siteUrl } from '@/lib/site-url'
import { addDaysStr, localPath, occurrences, todayIn, MAX_AHEAD_DAYS } from '@/lib/local-shared'
import { HELD_BACK_TITLE_NOT, PUBLIC_DISCOVERY_AND, filterPublicEventRows, titleHeldBack } from '@/lib/community-shared'
import { hiddenFromPublic } from '@/lib/listing-visibility'
import { communitySitemapPaths } from '@/lib/community'
import { footerPaths } from '@/lib/site-links'

const PAGE = 2000
const memory = new Map<string, { at: number; body: string }>()
const inflight = new Map<string, Promise<string>>()
// Recall bound (RED #788 M5): memory 5m + s-maxage 300 + SWR 60
// = a pulled listing leaves the sitemap within ~11 minutes.
const TTL = 5 * 60 * 1000

export function xmlHeaders(): HeadersInit {
  return {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=60',
  }
}

/**
 * TTL memory plus an inflight map: concurrent cold hits on one
 * instance share a single build instead of each rescanning the
 * catalogue (the per-instance cache alone let parallel crawler
 * hits multiply the scan). Freshness is unchanged — the TTL and
 * the recall bound above are untouched, a shared build is the
 * build the first caller started, and a failed build caches
 * nothing and clears its inflight entry so the next hit retries.
 */
export function cachedSitemapXml(key: string, build: () => Promise<string>): Promise<string> {
  const hit = memory.get(key)
  if (hit && Date.now() - hit.at < TTL) return Promise.resolve(hit.body)
  const pending = inflight.get(key)
  if (pending) return pending
  const run = build().then((body) => {
    memory.set(key, { at: Date.now(), body })
    return body
  }).finally(() => {
    if (inflight.get(key) === run) inflight.delete(key)
  })
  inflight.set(key, run)
  return run
}

const cached = cachedSitemapXml

const day = (key: string) => new Date(`${key}T00:00:00.000Z`)

function eventWhere() {
  const earliest = CITIES.map((c) => cityToday(c)).sort()[0]
  return {
    AND: [...PUBLIC_DISCOVERY_AND, { OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] }],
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

const SCAN_BATCH = 2000
const SCAN_MAX_BATCHES = 25 // declared bound: 50,000 rows scanned

type SitemapRow = {
  id: string; title: string; date: Date; endDate: Date | null; time: string | null; endTime: string | null
  endsAt: Date | null; startsAt: Date | null; city: string; updatedAt: Date; lastVerifiedAt: Date | null
  status: string | null; duplicateOfId: string | null
  occurrences: { startsAt: Date; endsAt: Date | null; timezone: string; allDay: boolean; status: string }[]
}

/**
 * Visible sitemap rows in id order, paginated AFTER shaping
 * (RED #788 M5): held-back/ended/hidden rows never consume a
 * page slot, so pages are full and the page count agrees.
 * Scans in batches up to the declared bound; `need` stops the
 * scan once enough visible rows are in hand.
 */
async function visibleSitemapRows(need = Number.POSITIVE_INFINITY): Promise<SitemapRow[]> {
  const visible: SitemapRow[] = []
  let cursor: string | undefined
  for (let batch = 0; batch < SCAN_MAX_BATCHES && visible.length < need; batch++) {
    const rows = await prisma.event.findMany({
      where: eventWhere(),
      select: { id: true, title: true, date: true, endDate: true, time: true, endTime: true, endsAt: true, startsAt: true, city: true, updatedAt: true, lastVerifiedAt: true, status: true, duplicateOfId: true, occurrences: { select: { startsAt: true, endsAt: true, timezone: true, allDay: true, status: true }, orderBy: { startsAt: 'asc' } } },
      orderBy: { id: 'asc' },
      take: SCAN_BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    }).catch(() => [] as SitemapRow[])
    if (!rows.length) break
    cursor = rows[rows.length - 1].id
    visible.push(...filterPublicEventRows(rows).filter((e) => !resolveEventEnded(e, e.occurrences) && !hiddenFromPublic(e)))
    if (rows.length < SCAN_BATCH) break
  }
  return visible
}

export async function eventSitemapPages(): Promise<number> {
  const rows = await visibleSitemapRows()
  return Math.max(0, Math.ceil(rows.length / PAGE))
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
    // lastmod is stamped only where a real content-modified date exists
    // (Local listings below, via updatedAt). Static pages, guide models,
    // editorial guides and community paths carry no such date, so they
    // omit lastmod instead of stamping the request time.
    const urls: { loc: string; lastmod?: Date | null }[] = [
      { loc: `${origin}/` },
      { loc: `${origin}/map` },
      { loc: `${origin}/pricing` },
      { loc: `${origin}/about` },
      { loc: `${origin}/faq` },
      { loc: `${origin}/contact` },
      { loc: `${origin}/promoters` },
      { loc: `${origin}/local` },
      { loc: `${origin}/how-listings-work` },
      ...footerPaths().filter((path) => path !== '/how-listings-work' && path !== '/local').map((path) => ({ loc: `${origin}${path}` })),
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
        urls.push({ loc: `${origin}${guide.path}` })
      }
      for (const season of model.seasons) {
        if (!season.index) continue
        urls.push({ loc: `${origin}${season.path}` })
      }
    }
    for (const guide of EDITORIAL_GUIDES) {
      const perCity = CITIES.map((city, i) => guideModels[i]?.decisions.find((d) => d.path === cityPath(city, guide.topic))?.total ?? 0)
      if (!assessEditorial(perCity).index) continue
      urls.push({ loc: `${origin}${editorialPath(guide.slug)}` })
    }
    const communityPaths = await communitySitemapPaths().catch(() => [] as string[])
    for (const path of communityPaths) {
      if (path === '/community') continue
      urls.push({ loc: `${origin}${path}` })
    }
    for (const l of locals) {
      if (titleHeldBack(l.title)) continue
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
    const visible = (await visibleSitemapRows(safe * PAGE)).slice((safe - 1) * PAGE, safe * PAGE)
    return urlset(visible.map((e) => ({ loc: `${origin}${eventPath(e)}`, lastmod: e.lastVerifiedAt ?? e.updatedAt })))
  })
}
