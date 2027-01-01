import { cache } from 'react'
import type { Metadata } from 'next'
import { unstable_noStore as noStore } from 'next/cache'
import { notFound, redirect } from 'next/navigation'
import { GuideLanding } from '@/components/guide-landing'
import { CITIES } from '@/lib/cities'
import {
  comboFacts, formatGuideDay, guideCopy, guidePath, parseCombo, relatedGuides, specFromParsed, whenMenuLabel,
} from '@/lib/local-seo'
import { seasonDef } from '@/lib/seasons'
import { MIN_INDEX, TOPICS, cityFromSlug, cityPath, slugify, suburbPath, type TopicDef, type WhenKey } from '@/lib/seo'
import { cityEventCounts, cityGuideModel, citySuburbTotals, citySuburbs, landingData, lastRefreshAt, GUIDE_PAGE_DEADLINE_MS, PAGE_RESOLVE_DEADLINE_MS, renderDeadlineRemainingMs, runWithRenderDeadlineAt, suburbLinkCount, withReadDeadline, type LandingEvent } from '@/lib/seo-server'
import { BRAND_OG_IMAGE } from '@/lib/brand'
import { siteUrl } from '@/lib/site-url'

function venuesOf(events: LandingEvent[]) {
  const seen = new Set<string>()
  const out: string[] = []
  for (const e of events) {
    const name = e.venueName?.trim()
    if (!name || seen.has(name.toLowerCase())) continue
    seen.add(name.toLowerCase())
    out.push(name)
    if (out.length >= 3) break
  }
  return out
}

/**
 * The one combo deadline, minted once per request on the
 * segments and threaded through metadata, resolve and the
 * page reads (GUIDE_PAGE_DEADLINE_MS total, as the topic
 * pages), instead of each read spending its own budget in
 * sequence.
 */
const comboDeadlineAt = cache((_citySlug: string, _a: string, _b: string, _c?: string) => Date.now() + GUIDE_PAGE_DEADLINE_MS)
const remainingMs = () => Math.max(0, renderDeadlineRemainingMs() ?? GUIDE_PAGE_DEADLINE_MS)

const loadComboInner = async function loadComboInner(citySlug: string, a: string, b: string, c?: string) {
  const segments = c ? [a, b, c] : [a, b]
  if (citySlug.includes('.') || segments.some((s) => s.includes('.'))) return null
  const city = cityFromSlug(citySlug)
  if (!city) return null
  // Resolve reads run in parallel inside the page deadline,
  // each capped at the resolve budget: past it the combo
  // renders from the no-model / no-suburbs forms instead of
  // waiting on a saturated lookup, and the two lookups no
  // longer spend the resolve budget twice in sequence.
  const resolveBudget = Math.min(PAGE_RESOLVE_DEADLINE_MS, remainingMs())
  const [model, suburbs] = await Promise.all([
    withReadDeadline<Awaited<ReturnType<typeof cityGuideModel>>>(cityGuideModel(city), resolveBudget, () => ({ ok: false, decisions: [], suburbs: [], seasons: [] })),
    withReadDeadline<Awaited<ReturnType<typeof citySuburbs>>>(citySuburbs(city, 1), resolveBudget, () => []),
  ])
  const known = model.ok ? model.suburbs : suburbs
  const parsed = parseCombo(city, segments, known)
  if (!parsed) return null
  const spec = specFromParsed(parsed)
  const path = guidePath(city, spec)
  if (!path) return null
  const activity: TopicDef | null = 'activity' in parsed ? parsed.activity : null
  const when: WhenKey | null = 'when' in parsed ? parsed.when : null
  const suburb = 'suburb' in parsed ? parsed.suburb : null
  const data = await landingData(city, activity, suburb ?? undefined, 60, when ?? undefined)
  if (data.total === 0 && !data.degraded) return null
  const self = model.decisions.find((d) => d.path === path)
  if (model.ok && self?.reason === 'near-duplicate' && self.canonicalPath !== path) redirect(self.canonicalPath)
  const copy = guideCopy({
    city: city.name,
    activity,
    when,
    suburb,
    total: data.total,
    from: when ? data.from : null,
    to: when ? data.to : null,
    venues: venuesOf(data.events),
  })
  return { city, model, path, activity, when, suburb, data, copy, index: !!(model.ok && self?.index && !data.degraded) }
}

const loadCombo = cache(async function loadCombo(citySlug: string, a: string, b: string, c?: string) {
  return runWithRenderDeadlineAt(comboDeadlineAt(citySlug, a, b, c), () => loadComboInner(citySlug, a, b, c))
})

export async function comboMetadata(citySlug: string, segments: string[]): Promise<Metadata> {
  const loaded = await loadCombo(citySlug, segments[0] ?? '', segments[1] ?? '', segments[2])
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

export async function ComboPage({ citySlug, segments }: { citySlug: string; segments: string[] }) {
  const loaded = await loadCombo(citySlug, segments[0] ?? '', segments[1] ?? '', segments[2])
  if (!loaded) notFound()
  const { city, model, path, activity, when, suburb, data, copy } = loaded
  // A degraded render is not stored in ISR for the route's
  // hour masking recovery; the next request re-renders.
  if (data.degraded) noStore()
  const [refreshed, counts, suburbTotals] = await runWithRenderDeadlineAt(comboDeadlineAt(citySlug, segments[0] ?? '', segments[1] ?? '', segments[2]), () => Promise.all([
    withReadDeadline<Awaited<ReturnType<typeof lastRefreshAt>>>(lastRefreshAt(), remainingMs(), () => null),
    withReadDeadline<Awaited<ReturnType<typeof cityEventCounts>>>(cityEventCounts(), remainingMs(), () => ({})),
    withReadDeadline<Awaited<ReturnType<typeof citySuburbTotals>>>(citySuburbTotals(city), remainingMs(), () => ({ ok: false, totals: [] })),
  ]))
  // Suburb link counts are the totals the suburb pages themselves
  // print (citySuburbTotals), not the guide model's inventory totals —
  // the same fix as the topic pages. Link membership is unchanged.
  // When the totals read fails it serves its last good totals (marked
  // not-ok), and with none of those the link prints with no count at
  // all: the model's counts are never substituted.
  const origin = siteUrl()
  const otherTopic = activity?.key ?? (when === 'tonight' || when === 'this-weekend' ? when : 'events')
  const crumbs = [
    { name: 'VibePeep', url: `${origin}/` },
    { name: city.name, url: `${origin}${cityPath(city)}` },
  ]
  if (suburb) {
    const href = suburbPath(city, suburb)
    if (model.decisions.some((d) => d.path === href && d.total > 0)) crumbs.push({ name: suburb, url: `${origin}${href}` })
  }
  if (activity && when) {
    const mid = suburb
      ? guidePath(city, { activity: activity.key, when: null, suburb, suburbSlug: slugify(suburb) })
      : cityPath(city, activity.key)
    const midOk = !!mid && (!suburb || model.decisions.some((d) => d.path === mid && d.total > 0))
    crumbs.push({ name: activity.label, url: `${origin}${midOk && mid ? mid : cityPath(city, activity.key)}` })
    crumbs.push({ name: whenMenuLabel(when), url: `${origin}${path}` })
  } else if (activity) crumbs.push({ name: activity.label, url: `${origin}${path}` })
  else if (when) crumbs.push({ name: whenMenuLabel(when), url: `${origin}${path}` })

  const guideList = model.ok
    ? TOPICS.filter((t) => t.key === 'events' || model.decisions.some((d) => d.path === cityPath(city, t.key) && d.index))
    : TOPICS

  return (
    <GuideLanding
      city={city}
      topic={activity}
      suburb={suburb}
      when={when}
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
      suburbs={model.ok ? model.decisions.filter((d) => d.kind === 'suburb' && d.index).map((d) => ({ name: d.spec.suburb!, slug: d.spec.suburbSlug!, count: suburbLinkCount(suburbTotals, d.spec.suburbSlug!) })) : []}
      guides={guideList}
      activeGuide={null}
      otherCities={CITIES.filter((c) => c.name !== city.name && (counts[c.name] ?? 0) >= MIN_INDEX).map((c) => ({
        href: cityPath(c, otherTopic),
        label: activity ? `${activity.label} in ${c.name}` : when ? `${whenMenuLabel(when)} in ${c.name}` : `Events in ${c.name}`,
      }))}
      facts={comboFacts({
        city: city.name,
        suburb,
        activity,
        when,
        total: data.total,
        from: when ? data.from : null,
        to: when ? data.to : null,
        next: data.events[0] ? { title: data.events[0].title, venue: data.events[0].venueName, when: formatGuideDay(data.events[0].date.toISOString().slice(0, 10)) } : null,
      })}
      refreshed={refreshed}
      related={model.ok ? relatedGuides(model.decisions, path, city.name) : []}
      crumbs={crumbs}
      seasons={model.seasons.filter((s) => s.index).map((s) => ({ href: s.path, title: seasonDef(s.key)?.h1(city.name) ?? s.key }))}
    />
  )
}
