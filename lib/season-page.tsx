import type { Metadata } from 'next'
import { unstable_noStore as noStore } from 'next/cache'
import { notFound } from 'next/navigation'
import { cache } from 'react'
import { GuideLanding } from '@/components/guide-landing'
import { CITIES } from '@/lib/cities'
import { INDEX_MIN_LISTINGS } from '@/lib/indexability'
import { seasonFacts, seasonCopy, seasonDef, seasonPath, seasonWindow, type SeasonDecision, type SeasonDef } from '@/lib/seasons'
import { cityFromSlug, cityPath } from '@/lib/seo'
import { cityGuideModel, landingData, lastRefreshAt, loadCityGuideModels, GUIDE_PAGE_DEADLINE_MS, PAGE_RESOLVE_DEADLINE_MS, renderDeadlineRemainingMs, runWithRenderDeadlineAt, withReadDeadline } from '@/lib/seo-server'
import { BRAND_OG_IMAGE } from '@/lib/brand'
import { siteUrl } from '@/lib/site-url'

type Loaded = {
  city: (typeof CITIES)[number]
  season: SeasonDef
  path: string
  window: { from: string; to: string }
  decision: SeasonDecision | null
  index: boolean
  data: Awaited<ReturnType<typeof landingData>>
  copy: ReturnType<typeof seasonCopy>
}

/**
 * The one season deadline, minted once per request and
 * threaded through metadata, the model/landing reads and the
 * page reads (GUIDE_PAGE_DEADLINE_MS total, as the topic
 * pages).
 */
const seasonDeadlineAt = cache((_citySlug: string, _seasonSlug: string) => Date.now() + GUIDE_PAGE_DEADLINE_MS)
const remainingMs = () => Math.max(0, renderDeadlineRemainingMs() ?? GUIDE_PAGE_DEADLINE_MS)

async function loadSeasonInner(citySlug: string, seasonSlug: string): Promise<Loaded | null> {
  if (citySlug.includes('.') || seasonSlug.includes('.')) return null
  const season = seasonDef(seasonSlug)
  const city = cityFromSlug(citySlug)
  if (!season || !city) return null
  const model = await withReadDeadline<Awaited<ReturnType<typeof cityGuideModel>>>(cityGuideModel(city), Math.min(PAGE_RESOLVE_DEADLINE_MS, remainingMs()), () => ({ ok: false, decisions: [], suburbs: [], seasons: [] }))
  const decision = model.seasons.find((s) => s.key === season.key) ?? null
  if (model.ok && (!decision || decision.total <= 0)) return null
  const window = decision ? { from: decision.from, to: decision.to } : seasonWindow(season.key, city)
  const data = await landingData(city, null, undefined, 60, undefined, window)
  if (data.total === 0 && !data.degraded) return null
  const index = !data.degraded && (model.ok
    ? !!(decision?.index && data.total >= INDEX_MIN_LISTINGS)
    : data.total >= INDEX_MIN_LISTINGS)
  const copy = seasonCopy({ city: city.name, season, from: window.from, to: window.to, total: data.total })
  return { city, season, path: seasonPath(city, season.key), window, decision, index, data, copy }
}

const loadSeason = cache(async function loadSeason(citySlug: string, seasonSlug: string): Promise<Loaded | null> {
  return runWithRenderDeadlineAt(seasonDeadlineAt(citySlug, seasonSlug), () => loadSeasonInner(citySlug, seasonSlug))
})

export async function seasonMetadata(citySlug: string, seasonSlug: string): Promise<Metadata> {
  const loaded = await loadSeason(citySlug, seasonSlug)
  if (!loaded) return { title: 'Page not found', robots: { index: false }, openGraph: { title: 'Page not found · VibePeep' } }
  const { path, copy, index } = loaded
  return {
    title: copy.title,
    description: copy.description,
    alternates: { canonical: path },
    robots: index ? { index: true, follow: true } : { index: false, follow: true },
    openGraph: { title: `${copy.title} · VibePeep`, description: copy.description, url: path, images: [BRAND_OG_IMAGE] },
    twitter: { card: 'summary_large_image', title: `${copy.title} · VibePeep`, description: copy.description, images: [BRAND_OG_IMAGE] },
  }
}

export async function SeasonPage({ citySlug, seasonSlug }: { citySlug: string; seasonSlug: string }) {
  const loaded = await loadSeason(citySlug, seasonSlug)
  if (!loaded) notFound()
  const { city, season, path, window, data, copy } = loaded
  if (data.degraded) noStore()
  const [refreshed, models] = await runWithRenderDeadlineAt(seasonDeadlineAt(citySlug, seasonSlug), () => Promise.all([
    withReadDeadline<Awaited<ReturnType<typeof lastRefreshAt>>>(lastRefreshAt(), remainingMs(), () => null),
    withReadDeadline<Awaited<ReturnType<typeof loadCityGuideModels>>>(loadCityGuideModels(), remainingMs(), () => []),
  ]))
  const origin = siteUrl()
  const facts = seasonFacts({ city: city.name, season, from: window.from, to: window.to, total: data.total, degraded: data.degraded })
  const otherCities = models
    .filter(({ city: other, model }) => other.name !== city.name && model.seasons.some((s) => s.key === season.key && s.index))
    .map(({ city: other }) => ({ href: seasonPath(other, season.key), label: season.h1(other.name) }))
  return (
    <GuideLanding
      city={city}
      topic={null}
      suburb={null}
      when={null}
      heading={copy.h1}
      blurb={copy.description}
      path={path}
      origin={origin}
      events={data.events}
      local={data.local}
      total={data.total}
      degraded={!!data.degraded}
      from={data.from}
      to={data.to}
      suburbs={[]}
      guides={[]}
      activeGuide={null}
      otherCities={otherCities}
      facts={facts}
      refreshed={refreshed}
      related={[]}
      crumbs={[
        { name: 'VibePeep', url: `${origin}/` },
        { name: city.name, url: `${origin}${cityPath(city)}` },
        { name: season.label, url: `${origin}${path}` },
      ]}
      seasons={models.find((m) => m.city.name === city.name)?.model.seasons.filter((s) => s.index && s.path !== path).map((s) => ({ href: s.path, title: seasonDef(s.key)?.h1(city.name) ?? s.key })) ?? []}
    />
  )
}
