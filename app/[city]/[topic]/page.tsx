import type { Metadata } from 'next'
import { unstable_noStore as noStore } from 'next/cache'
import { notFound } from 'next/navigation'
import { boardDisplayName, CITIES, CITY_LABELS, type CityDef } from '@/lib/cities'
import { GuideLanding } from '@/components/guide-landing'
import { formatGuideDay, formatGuideSpan, relatedGuides } from '@/lib/local-seo'
import { cityEditorial } from '@/lib/editorial'
import { seasonDef } from '@/lib/seasons'
import { SeasonPage, seasonMetadata } from '@/lib/season-page'
import { TOPICS, MIN_INDEX, guideFacts, topicDef, cityFromSlug, cityPath, suburbPath, type TopicDef } from '@/lib/seo'
import { cityEventCounts, cityGuideModel, citySuburbTotals, citySuburbs, guideIndexable, landingData, lastRefreshAt, GUIDE_PAGE_DEADLINE_MS, PAGE_RESOLVE_DEADLINE_MS, renderDeadlineRemainingMs, runWithRenderDeadlineAt, suburbLinkCount, withReadDeadline } from '@/lib/seo-server'
import { cache } from 'react'
import { BRAND_OG_IMAGE } from '@/lib/brand'
import { siteUrl } from '@/lib/site-url'

// 48-hour ingest cadence (lib/refresh-cadence): hourly ISR is
// enough for date-windowed guide pages (tonight rolls within the
// day); the burst's tag invalidation still forces a fresh refill.
export const revalidate = 3600

type Props = { params: Promise<{ city: string; topic: string }> }

type Resolved = { city: CityDef; topic: TopicDef | null; suburb: string | null; suburbs: Awaited<ReturnType<typeof citySuburbs>> }

/**
 * The one page deadline, minted once per request on the route
 * params and threaded through resolve, metadata and the page
 * reads: the phases share GUIDE_PAGE_DEADLINE_MS instead of
 * each spending its own budget in sequence.
 */
const pageDeadlineAt = cache((_citySlug: string, _topicSlug: string) => Date.now() + GUIDE_PAGE_DEADLINE_MS)
const remainingMs = () => Math.max(0, renderDeadlineRemainingMs() ?? GUIDE_PAGE_DEADLINE_MS)

async function resolve(citySlug: string, topicSlug: string): Promise<Resolved | null> {
  if (citySlug.includes('.') || topicSlug.includes('.')) return null
  const city = cityFromSlug(citySlug)
  if (!city) return null
  const topic = topicDef(topicSlug) ?? null
  // Resolve sits ahead of the page deadline, so its reads race
  // their own: past the resolve budget the page renders with
  // the degraded forms those reads already serve (no suburbs,
  // no model) instead of waiting on a saturated cache lookup
  // before any deadline was set. A topic page resolves either
  // way; a suburb slug still resolves from whichever read
  // answered.
  const resolveBudget = Math.min(PAGE_RESOLVE_DEADLINE_MS, remainingMs())
  const [eventSuburbs, model] = await Promise.all([
    withReadDeadline<Awaited<ReturnType<typeof citySuburbs>>>(citySuburbs(city, 1), resolveBudget, () => []),
    withReadDeadline<Awaited<ReturnType<typeof cityGuideModel>>>(cityGuideModel(city), resolveBudget, () => ({ ok: false, decisions: [], suburbs: [], seasons: [] })),
  ])
  // The guide model supplies membership only: its totals count stored
  // rows without the pages' showing collapse, so they are never a
  // suburb's printed count (LandingPage takes every printed count
  // from the totals read). The count field here is a placeholder no
  // consumer reads — resolve's own lookup uses name and slug only.
  const extra = model.ok
    ? model.decisions
      .filter((d) => d.kind === 'suburb' && d.total > 0 && !eventSuburbs.some((s) => s.slug === d.spec.suburbSlug))
      .map((d) => ({ name: d.spec.suburb!, slug: d.spec.suburbSlug!, count: 0 }))
    : []
  const suburbs = [...eventSuburbs, ...extra]
  if (topic) return { city, topic, suburb: null, suburbs }
  const sub = suburbs.find((s) => s.slug === topicSlug.toLowerCase())
  return sub ? { city, topic: null, suburb: sub.name, suburbs } : null
}

function headingFor(r: Resolved) {
  if (!r.topic) return `Events in ${r.suburb}, ${r.city.name}`
  // The events guide heading carries the board's display name, so Sydney's
  // names the NSW Coast region its board covers.
  return r.topic.heading(r.topic.key === 'events' ? boardDisplayName(r.city.name) : r.city.name)
}

function blurbFor(r: Resolved) {
  return r.topic
    ? r.topic.blurb(r.topic.key === 'events' ? boardDisplayName(r.city.name) : r.city.name)
    : `Upcoming gigs, shows, markets and things to do in ${r.suburb}, ${r.city.name}, with times, venues, prices and links to the organiser.`
}

// Generation timing (guide-latency fault, phase 4): per-read wall
// times for one guide generation, logged once per pass below. The
// helper only attaches a finally timer; values and order are unchanged.
function timed<T>(seg: Record<string, number>, name: string, p: Promise<T>): Promise<T> {
  const startedAt = Date.now()
  return p.finally(() => { seg[name] = Date.now() - startedAt })
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { city, topic } = await params
  if (seasonDef(topic)) return seasonMetadata(city, topic)
  return runWithRenderDeadlineAt(pageDeadlineAt(city, topic), () => guideMetadata(city, topic))
}

async function guideMetadata(city: string, topic: string): Promise<Metadata> {
  const r = await resolve(city, topic)
  if (!r) return { title: 'Page not found', robots: { index: false }, openGraph: { title: 'Page not found · VibePeep' } }
  // Metadata reads only the total, the range and the degraded flag,
  // so it asks for the page's own gather (the default take) rather
  // than a take of 1: landingData is request-cached on its arguments,
  // and a different take would run the render's heaviest read twice.
  const metaSeg: Record<string, number> = {}
  const metaStartedAt = Date.now()
  // Metadata races the same hard deadline as the page: the
  // landing read bounds itself, and the model read falls back
  // to its no-model form past the render budget, so metadata
  // can never hold the response the page has already answered.
  const [data, model] = await Promise.all([
    timed(metaSeg, 'landingDataMs', landingData(r.city, r.topic, r.suburb ?? undefined)),
    timed(metaSeg, 'modelMs', withReadDeadline<Awaited<ReturnType<typeof cityGuideModel>>>(cityGuideModel(r.city), remainingMs(), () => ({ ok: false, decisions: [], suburbs: [], seasons: [] }))),
  ])
  console.info('[guide-meta]', JSON.stringify({ city: r.city.name, topic: r.topic?.key ?? null, suburb: r.suburb, totalMs: Date.now() - metaStartedAt, ...metaSeg }))
  const range = r.topic?.key === 'this-weekend' && data.to ? ` (${formatGuideSpan(data.from, data.to)})` : ''
  const path = r.topic ? cityPath(r.city, r.topic.key) : suburbPath(r.city, r.suburb!)
  const self = model.decisions.find((d) => d.path === path)
  const index = guideIndexable({ degraded: data.degraded, modelOk: model.ok, selfIndex: self?.index, total: data.total, minIndex: MIN_INDEX })
  const title = `${r.topic?.title?.(r.city.name) ?? headingFor(r)}${range}`
  const description = `${blurbFor(r)} ${data.total ? `${data.total} upcoming listing${data.total === 1 ? '' : 's'}.` : ''}`.trim()
  return {
    title,
    description,
    alternates: { canonical: path },
    robots: index ? { index: true, follow: true } : { index: false, follow: true },
    openGraph: { title: `${title} · VibePeep`, description, url: path, images: [BRAND_OG_IMAGE] },
    twitter: { card: 'summary_large_image', title: `${title} · VibePeep`, description, images: [BRAND_OG_IMAGE] },
  }
}

export default async function LandingPage({ params }: Props) {
  const { city: citySlug, topic: topicSlug } = await params
  if (seasonDef(topicSlug)) return SeasonPage({ citySlug, seasonSlug: topicSlug })
  const pageStartedAt = Date.now()
  const r = await runWithRenderDeadlineAt(pageDeadlineAt(citySlug, topicSlug), () => resolve(citySlug, topicSlug))
  if (!r) notFound()
  const resolveMs = Date.now() - pageStartedAt
  const { city, topic, suburb, suburbs } = r
  // One hard deadline over all five reads, enforced end to
  // end: the shared render deadline gates starting work inside
  // the reads, and each read also races it, so a single awaited
  // lookup issued inside the deadline cannot hold the page
  // past it. Past the deadline each read serves the degraded
  // form it already has — no-model, no refreshed line, no
  // counts, no suburb totals, last-good or degraded landing
  // data — and the page still serves, inside the budget
  // instead of at the platform's kill.
  const pageSeg: Record<string, number> = {}
  const [data, model, refreshed, counts, suburbTotals] = await runWithRenderDeadlineAt(pageDeadlineAt(citySlug, topicSlug), () => Promise.all([
    timed(pageSeg, 'landingDataMs', landingData(city, topic, suburb ?? undefined)),
    timed(pageSeg, 'modelMs', withReadDeadline<Awaited<ReturnType<typeof cityGuideModel>>>(cityGuideModel(city), remainingMs(), () => ({ ok: false, decisions: [], suburbs: [], seasons: [] }))),
    timed(pageSeg, 'refreshedMs', withReadDeadline<Awaited<ReturnType<typeof lastRefreshAt>>>(lastRefreshAt(), remainingMs(), () => null)),
    timed(pageSeg, 'countsMs', withReadDeadline<Awaited<ReturnType<typeof cityEventCounts>>>(cityEventCounts(), remainingMs(), () => ({}))),
    timed(pageSeg, 'suburbTotalsMs', withReadDeadline<Awaited<ReturnType<typeof citySuburbTotals>>>(citySuburbTotals(city), remainingMs(), () => ({ ok: false, totals: [] }))),
  ]))
  // A degraded render must not sit in ISR for the route's
  // hour masking recovery: it is not stored, so the next
  // request re-renders and picks up the warm's fill (or the
  // variant refill) as soon as it lands.
  if (data.degraded) noStore()
  console.info('[guide-page]', JSON.stringify({ city: city.name, topic: topic?.key ?? null, suburb, resolveMs, dataMs: Date.now() - pageStartedAt - resolveMs, ...pageSeg }))
  const { events, local, total, from, to, degraded } = data
  const path = topic ? cityPath(city, topic.key) : suburbPath(city, suburb!)
  const guides = !model.ok
    ? TOPICS
    : TOPICS.filter((t) => t.key === topic?.key || t.key === 'events' || model.decisions.some((d) => d.path === cityPath(city, t.key) && d.index))
  // The counts printed beside the suburb links are the totals the
  // suburb pages themselves print (citySuburbTotals: shaped events
  // plus the page's local arm), not the guide model's inventory
  // totals — the two disagreed, because the model counts stored rows
  // without the page's showing collapse or other-town drop. Which
  // suburbs are linked is unchanged; only the numbers move. When the
  // totals read fails it serves its last good totals (marked not-ok),
  // and with none of those the link prints with no count at all: a
  // differently-built number is never substituted.
  const pageCount = (slug: string) => suburbLinkCount(suburbTotals, slug)
  const linkSuburbs = (model.ok
    ? model.decisions.filter((d) => d.kind === 'suburb' && d.index).map((d) => ({ name: d.spec.suburb!, slug: d.spec.suburbSlug!, count: pageCount(d.spec.suburbSlug!) }))
    : suburbs.filter((s) => s.count >= MIN_INDEX).map((s) => ({ ...s, count: pageCount(s.slug) })))
  const origin = siteUrl()
  const heading = headingFor(r)
  const otherCities = CITIES.filter((c) => c.name !== city.name && (counts[c.name] ?? 0) >= MIN_INDEX).map((c) => ({
    href: cityPath(c, topic?.key ?? 'events'),
    label: topic ? topic.heading(topic.key === 'events' ? boardDisplayName(c.name) : c.name) : `Events in ${c.name}`,
  }))
  const editorial = topic ? cityEditorial(topic.key, city) : null
  const seasonLinks = model.seasons.filter((s) => s.index).map((s) => ({ href: s.path, title: seasonDef(s.key)?.h1(city.name) ?? s.key }))
  const facts = [
    ...guideFacts({
    city: city.name,
    topicKey: topic?.key ?? null,
    suburb,
    total,
    freeShown: events.filter((e) => e.isFree && !/\$\s*[1-9]/.test(e.price ?? '')).length,
    weekendLabel: topic?.key === 'this-weekend' && to ? `${formatGuideDay(from)} – ${formatGuideDay(to)}` : null,
    next: events[0] ? {
      title: events[0].title,
      venue: events[0].venueName,
      when: formatGuideDay(events[0].date.toISOString().slice(0, 10)),
    } : null,
  }),
    ...(editorial?.facts ?? []),
  ]
  const crumbs = [
    { name: 'VibePeep', url: `${origin}/` },
    { name: city.name, url: `${origin}${cityPath(city)}` },
    ...(topic?.key === 'events' ? [] : [{ name: topic ? topic.label : suburb!, url: `${origin}${path}` }]),
  ]
  return (
    <GuideLanding
      city={city}
      topic={topic}
      suburb={suburb}
      when={null}
      heading={heading}
      blurb={blurbFor(r)}
      coverage={!suburb ? (CITY_LABELS[city.name]?.coverage ?? null) : null}
      path={path}
      origin={origin}
      events={events}
      local={local}
      total={total}
      degraded={!!degraded}
      from={from}
      to={to}
      suburbs={linkSuburbs}
      guides={guides}
      activeGuide={topic?.key ?? null}
      otherCities={otherCities}
      facts={facts}
      refreshed={refreshed}
      related={model.ok ? relatedGuides(model.decisions, path, city.name) : []}
      crumbs={crumbs}
      editorial={editorial ? { paragraphs: editorial.paragraphs, ...(total > 0 ? { more: editorial.more } : {}) } : null}
      seasons={seasonLinks}
    />
  )
}
