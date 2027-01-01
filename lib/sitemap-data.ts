import { prisma, runWithJobPrisma } from '@/lib/prisma'
import { withServerStatementTimeout } from '@/lib/db-guard'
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
import { SITEMAP_PAGE_SIZE, SITEMAP_SCAN_BATCH, SITEMAP_SCAN_MAX_BATCHES, createSwrMemoryCache } from '@/lib/sitemap-shared'

const PAGE = SITEMAP_PAGE_SIZE
// Generation is a multi-second catalogue scan, so no request
// blocks on a regeneration while a usable copy exists: the
// in-memory cache serves stale (capped, see sitemap-shared)
// while one background refresh runs, and the CDN does the same
// (s-maxage 300 + stale-while-revalidate 3600). Recall bound
// for a pulled listing: rows memo 15m fresh + up to 15m stale at
// origin, CDN copy up to 5m — worst case ~35 minutes normally
// (stale rows re-cached fresh by the CDN). If generation keeps
// failing, origin stops serving stale after the cap and the
// CDN's last good copy serves for up to ~95 minutes instead
// of crawlers receiving a 504 (outputs
// audit, 1 Jan 2027: guides.xml timed out twice under load).
// That bounded availability trade replaces RED #788's ~11m
// hard bound, which the timeout fault showed was bought with
// blocking regeneration.
// 15 minutes fresh + 15 stale: at 3 minutes every warm instance
// rescanned the whole catalogue up to 20x/hour, and the scan is
// the heaviest statement family on the database (saturation
// fault, 1 Jan 2027). The recall bound above grows accordingly.
const TTL = 15 * 60 * 1000
const sitemapCache = createSwrMemoryCache(TTL)
const cached = <T>(key: string, build: () => Promise<T>): Promise<T> => sitemapCache.get(key, build)

/**
 * Exported for the cost-egress single-flight test (PR #807):
 * concurrent cold hits share one build through the same SWR
 * cache the generators use; a failed cold build stores nothing
 * and the next hit retries.
 */
export function cachedSitemapXml(key: string, build: () => Promise<string>): Promise<string> {
  return sitemapCache.get(key, build)
}

export function xmlHeaders(): HeadersInit {
  const shared = 'public, s-maxage=300, stale-while-revalidate=3600'
  return {
    'Content-Type': 'application/xml; charset=utf-8',
    'Cache-Control': shared,
    'Vercel-CDN-Cache-Control': shared,
  }
}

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

type SitemapScanRow = {
  id: string; title: string; date: Date; endDate: Date | null; time: string | null; endTime: string | null
  endsAt: Date | null; startsAt: Date | null; city: string; updatedAt: Date; lastVerifiedAt: Date | null
  status: string | null; duplicateOfId: string | null
  occurrences: { startsAt: Date; endsAt: Date | null; timezone: string; allDay: boolean; status: string }[]
}

/** What the sitemap actually emits per event — the memoised shape. */
type SitemapRow = { id: string; title: string; updatedAt: Date; lastVerifiedAt: Date | null }

/**
 * Visible sitemap rows in id order, paginated AFTER shaping
 * (RED #788 M5): held-back/ended/hidden rows never consume a
 * page slot, so pages are full and the page count agrees.
 *
 * One shared scan serves the index and every events page: the
 * light rows are memoised in the SWR cache, so a crawler
 * walking all shards triggers one catalogue scan per TTL
 * window per instance, not one per shard. The scan bound
 * (SITEMAP_SCAN_MAX_BATCHES) covers the whole catalogue with
 * headroom — at the old 25-batch bound a ~70k catalogue
 * truncated silently to 49,868 URLs (outputs audit,
 * 1 Jan 2027). If the bound is ever reached, that is logged
 * loudly rather than truncating in silence again.
 */
async function scanVisibleSitemapRows(): Promise<SitemapRow[]> {
  // Background catalogue work: job pool, so a scan never holds
  // the connections page reads need.
  return runWithJobPrisma(() => scanVisibleSitemapRowsInner())
}

async function scanVisibleSitemapRowsInner(): Promise<SitemapRow[]> {
  const visible: SitemapRow[] = []
  let cursor: string | undefined
  let scanned = 0
  for (let batch = 0; batch < SITEMAP_SCAN_MAX_BATCHES; batch++) {
    const rows = await withServerStatementTimeout(25_000, (tx) => tx.event.findMany({
      where: eventWhere(),
      select: { id: true, title: true, date: true, endDate: true, time: true, endTime: true, endsAt: true, startsAt: true, city: true, updatedAt: true, lastVerifiedAt: true, status: true, duplicateOfId: true, occurrences: { select: { startsAt: true, endsAt: true, timezone: true, allDay: true, status: true }, orderBy: { startsAt: 'asc' } } },
      orderBy: { id: 'asc' },
      take: SITEMAP_SCAN_BATCH,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    })).catch((err) => {
      // A partial scan must never be cached as the catalogue:
      // rethrow so the SWR cache keeps serving the last good
      // rows (or the cold request fails honestly) instead of
      // replacing every shard with a truncated copy.
      console.error('[sitemap] catalogue scan batch failed', { batch, scanned }, err)
      throw err
    })
    if (!rows.length) break
    scanned += rows.length
    cursor = rows[rows.length - 1].id
    for (const e of filterPublicEventRows(rows)) {
      if (resolveEventEnded(e, e.occurrences) || hiddenFromPublic(e)) continue
      visible.push({ id: e.id, title: e.title, updatedAt: e.updatedAt, lastVerifiedAt: e.lastVerifiedAt })
    }
    if (rows.length < SITEMAP_SCAN_BATCH) break
    if (batch === SITEMAP_SCAN_MAX_BATCHES - 1) {
      console.error('[sitemap] scan bound reached; catalogue may exceed the sitemap scan bound', { scanned, visible: visible.length })
    }
  }
  return visible
}

function visibleSitemapRows(): Promise<SitemapRow[]> {
  return cached('visible-rows', scanVisibleSitemapRows)
}

export async function eventSitemapPages(): Promise<number> {
  const rows = await visibleSitemapRows()
  return Math.max(0, Math.ceil(rows.length / PAGE))
}

export async function sitemapIndexXml() {
  // Built from the memoised rows each request (cheap string
  // work): caching the XML separately would layer a second
  // stale window over the rows and stretch the recall bound.
  const origin = siteUrl()
  const pages = await eventSitemapPages()
  const locs = [`${origin}/sitemaps/guides.xml`, ...Array.from({ length: pages }, (_, i) => `${origin}/sitemaps/events/${i + 1}.xml`)]
  const body = locs.map((loc) => `  <sitemap><loc>${esc(loc)}</loc></sitemap>`).join('\n')
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</sitemapindex>\n`
}

export function guidesSitemapXml() {
  return cached('guides', () => runWithJobPrisma(async () => {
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
    const [locals, models, communityPaths] = await Promise.all([
      prisma.localListing.findMany({
        where: { status: 'APPROVED', expiresAt: { gte: now }, duplicateOfId: null, ...HELD_BACK_TITLE_NOT },
        select: { id: true, title: true, city: true, updatedAt: true, startDate: true, endDate: true, startTime: true, endTime: true, recurrence: true, recurUntil: true },
        take: 2000,
      }).catch((err) => {
        console.error('[sitemap] guides local listings failed', err)
        throw err
      }),
      loadCityGuideModels(),
      communitySitemapPaths().catch((err) => {
        console.error('[sitemap] guides community paths failed', err)
        throw err
      }),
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
  }))
}

export async function eventsSitemapXml(page: number) {
  const safe = Math.max(1, page)
  const origin = siteUrl()
  const visible = (await visibleSitemapRows()).slice((safe - 1) * PAGE, safe * PAGE)
  return urlset(visible.map((e) => ({ loc: `${origin}${eventPath(e)}`, lastmod: e.lastVerifiedAt ?? e.updatedAt })))
}
