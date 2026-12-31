import Link from 'next/link'
import { chipClass } from '@/components/ui/chip'
import { ChevronRight } from 'lucide-react'
import { boardDisplayName, CITY_NAMES, type CityDef } from '@/lib/cities'
import { formatGuideDay, whenPhrase } from '@/lib/local-seo'
import { cityPath, suburbPath, type GuideFact, type TopicDef, type TopicKey, type WhenKey } from '@/lib/seo'
import { guideListMode, guideStructuredData, jsonLdString, type LandingEvent, type LandingLocal } from '@/lib/seo-server'
import { isLandingPath } from '@/lib/landing-attribution'
import { PageShell } from '@/components/page-shell'
import { EventCard, GuideEventList } from '@/components/event-card'
import { LandingViewBeacon } from '@/components/landing-beacon'
import { LocalListingCards } from '@/components/local-listing-cards'

function topCounts(events: LandingEvent[], key: 'category' | 'venueName', n = 3) {
  const m = new Map<string, number>()
  for (const e of events) m.set(e[key], (m.get(e[key]) ?? 0) + 1)
  return [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k]) => k)
}

const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)

/**
 * The shape the client cards receive. Every server-side reader of a
 * row's description has already run on the full rows by the time this
 * is called: the shaping inside landingEvents (collapse scoring,
 * presentListing's category refinement, matchesTopic) and the JSON-LD
 * built in this component. No client component reads the field —
 * EventCard and GuideEventList (via guideToBoard into MobileEventRow)
 * render none of it — and it is uncapped free text, so it is omitted
 * here, at the one point the rows cross into client components,
 * rather than serialised into the page's client payload. allDay
 * stays: the client clock label reads it.
 */
const clientEvent = (e: LandingEvent) => {
  const { description: _description, locationVisibility: _lv, childrenInImage: _ci, imageKidSafe: _ks, communityFlags: _cf, ...rest } = e as LandingEvent & Record<string, unknown>
  return { ...rest, date: e.date.toISOString(), imageAsset: e.imageAsset as any }
}

export function GuideLanding(props: {
  city: CityDef
  topic: TopicDef | null
  suburb: string | null
  when: WhenKey | null
  heading: string
  blurb: string
  /** Region coverage line under the heading (e.g. Sydney's NSW Coast coverage). */
  coverage?: string | null
  path: string
  origin: string
  events: LandingEvent[]
  local: LandingLocal[]
  total: number
  /** True when the read behind this page failed (DB saturation or a capped gather): the list section must not present that as an empty city. */
  degraded: boolean
  from: string
  to: string | null
  suburbs: { name: string; slug: string; count: number | null }[]
  guides: TopicDef[]
  activeGuide: TopicKey | null
  otherCities: { href: string; label: string }[]
  facts: GuideFact[]
  refreshed: Date | null
  related: { href: string; title: string }[]
  crumbs: { name: string; url: string }[]
  editorial?: { paragraphs: string[]; more?: { href: string; label: string } } | null
  seasons?: { href: string; title: string }[]
}) {
  const { city, topic, suburb, when, heading, blurb, coverage, path, origin, events, local, total, degraded, from, to, suburbs, guides, activeGuide, otherCities, facts, refreshed, related, crumbs, editorial, seasons } = props
  // Counts name the place the total covers: the suburb when one is selected,
  // otherwise the board's display name (Sydney's is its NSW Coast region name).
  const placeName = suburb ?? boardDisplayName(city.name)
  const listingQuery = isLandingPath(path) ? `lp=${encodeURIComponent(path)}` : undefined
  const here = events.filter((event) => {
    const name = (event.venueName || '').toLowerCase()
    return !CITY_NAMES.some((other) => other !== city.name && name.includes(other.toLowerCase()))
  })
  const listed = here.length ? here : events
  const byDay = new Map<string, LandingEvent[]>()
  for (const e of listed) {
    const k = e.date.toISOString().slice(0, 10)
    byDay.set(k, [...(byDay.get(k) ?? []), e])
  }
  const cats = topCounts(listed, 'category').filter((c) => c !== 'Community' || topic?.key !== 'live-music')
  const freeShown = listed.filter((e) => e.isFree && !/\$\s*[1-9]/.test(e.price ?? '')).length
  const showRange = (when != null || topic?.key === 'this-weekend') && !!to
  const ld = guideStructuredData({ origin, path, heading, description: blurb, city, crumbs, events, local, total, refreshed, facts })
  // A failed read (degraded) leaves the list section out of this render
  // entirely: "It's quiet" is a claim about the city, and a load failure
  // is not an empty city. The empty state is only for a successful read
  // that genuinely found nothing (guideListMode also refuses it whenever
  // the headline total is positive, so the two can never contradict).
  const listMode = guideListMode({ events: events.length, local: local.length, total, degraded })

  return (
    <PageShell>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(ld) }} />
      <LandingViewBeacon path={path} />
      <main className="vp-wrap vp-page-top px-4 pb-8 sm:px-6 vp-orb-safe">
        <nav aria-label="Breadcrumb" className="flex flex-wrap items-center gap-1 text-sm text-muted-foreground mb-5">
          {crumbs.map((c, i) => (
            <span key={c.url} className="inline-flex items-center gap-1">
              {i > 0 && <ChevronRight className="w-3.5 h-3.5" />}
              {i < crumbs.length - 1 ? <Link href={c.url.replace(origin, '') || '/'} className="hover:text-foreground">{c.name}</Link> : <span className="text-foreground">{c.name}</span>}
            </span>
          ))}
        </nav>

        <header className="max-w-3xl">
          <h1 className="font-display text-h1">{heading}</h1>
          {showRange && (
            <p className="mt-2 text-primary font-semibold">{formatGuideDay(from)}{from !== to ? ` – ${formatGuideDay(to!)}` : ''}</p>
          )}
          {coverage && (
            <p className="mt-2 text-base font-medium text-muted-foreground">{coverage}</p>
          )}
          <p className="mt-4 text-lg text-muted-foreground leading-relaxed line-clamp-3 md:line-clamp-none">{blurb}</p>
          {editorial && editorial.paragraphs.length > 0 && (
            <div className="mt-4 space-y-3 text-base leading-relaxed text-muted-foreground">
              {editorial.paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
              {editorial.more && <p><Link href={editorial.more.href} className="font-semibold text-primary underline">{editorial.more.label}</Link></p>}
            </div>
          )}
          {total > 0 && (
            <p className="mt-3 hidden text-muted-foreground leading-relaxed md:block">
              {topic?.key === 'tonight' || when === 'tonight' ? (
                <>Tonight covers <strong className="text-foreground">5pm onwards</strong> in {boardDisplayName(city.name)}. Listings without a start time are marked time not listed and sit after the timed ones. Morning-only times stay on the <Link href={cityPath(city, 'events')} className="text-primary underline">full events guide</Link>.</>
              ) : (
                <>Right now there {total === 1 ? 'is' : 'are'} <strong className="text-foreground">{total}</strong> upcoming {total === 1 ? 'event' : 'events'}
                {` in ${placeName}`}{when ? ` ${whenPhrase(when)}` : topic?.key === 'this-weekend' ? ' this weekend' : ''}.</>
              )}
              {cats.length > 0 && topic?.key !== 'live-music' && topic?.key !== 'tonight' && when !== 'tonight' && ` Plenty of ${list(cats).toLowerCase()} if that’s your thing.`}
              {freeShown > 0 && topic?.key !== 'free-events' && ` ${freeShown} of the events shown here ${freeShown === 1 ? 'is' : 'are'} listed as free.`}
              {local.length > 0 && ` ${local.length} ${local.length === 1 ? 'is a community listing' : 'are community listings'} from VibePeep Local.`}
            </p>
          )}
          {refreshed && (
            <p className="mt-2 text-xs text-muted-foreground">
              Listings updated <time dateTime={refreshed.toISOString()}>{refreshed.toLocaleString('en-AU', { timeZone: city.tz, day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</time> ({city.name} time). Past events drop off on their own.
            </p>
          )}
        </header>

        <div className="sticky top-[var(--vp-header-offset)] z-30 -mx-4 mt-6 space-y-2 border-b border-border bg-background/95 px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6">
        <nav aria-label={`${city.name} guides`} className="flex gap-2 overflow-x-auto [scrollbar-width:thin]">
          {guides.map((t) => {
            const active = activeGuide === t.key
            return (
              <Link key={t.key} href={cityPath(city, t.key)} aria-current={active ? 'page' : undefined}
                className={chipClass(active)}>
                {t.key === 'events' ? `All ${city.name} events` : t.label}
              </Link>
            )
          })}
        </nav>
        {byDay.size > 1 && (
          <nav aria-label="Jump to a day" className="flex gap-1.5 overflow-x-auto [scrollbar-width:thin]">
            {[...byDay.keys()].map((key) => (
              <a key={key} href={`#d-${key}`} className="shrink-0 rounded-full border border-border px-3 py-1 text-xs font-semibold hover:bg-muted">{formatGuideDay(key)}</a>
            ))}
          </nav>
        )}
        </div>
        <p className="mt-4 text-sm text-muted-foreground">
          Plan the day in {city.name} from the <Link href={cityPath(city)} className="text-primary underline">board</Link>, then save the stops you want.
        </p>

        {listMode === 'empty' ? (
          <div className="mt-12 rounded-xl bg-card p-8 text-center">
            <h2 className="font-display text-xl font-semibold">It’s quiet… for now.</h2>
            <p className="mt-2 text-muted-foreground">New listings land daily. In the meantime, browse <Link href={cityPath(city)} className="text-primary underline">all events in {city.name}</Link>.</p>
          </div>
        ) : listMode === 'list' ? (
          <div className="mt-10 space-y-10">
            {events.length > 0 && <div className="vp-guide-rows mt-0 overflow-hidden rounded-xl border border-border bg-card">
              <GuideEventList listingQuery={listingQuery} events={events.map(clientEvent)} />
            </div>}
            {events.length > 0 && <div className="vp-guide-cards md:grid-cols-2 md:items-stretch lg:grid-cols-3 xl:grid-cols-4 gap-card">
              {events.map((e, i) => {
                const key = e.date.toISOString().slice(0, 10)
                const first = i === 0 || events[i - 1].date.toISOString().slice(0, 10) !== key
                return (
                  <div key={e.id} id={first ? `d-${key}` : undefined} className="h-full scroll-mt-32">
                    <EventCard index={i} listingQuery={listingQuery} event={clientEvent(e)} />
                  </div>
                )
              })}
            </div>}
            {local.length > 0 && (
              <section aria-labelledby="local-listings">
                <h2 id="local-listings" className="font-display text-xl font-bold mb-1">From VibePeep Local</h2>
                <p className="text-sm text-muted-foreground mb-4">Neighbourhood listings from locals. <Link href="/local?tab=submit" className="text-primary underline">List yours free</Link>.</p>
                <LocalListingCards items={local.slice(0, 30)} listingQuery={listingQuery} />
              </section>
            )}
            {total > 0 && (
              <p className="text-sm leading-relaxed text-muted-foreground md:hidden">
                {topic?.key === 'tonight' || when === 'tonight' ? (
                  <>Tonight covers 5pm onwards in {boardDisplayName(city.name)}. Untimed listings are marked time not listed.</>
                ) : (
                  <>{total} upcoming {total === 1 ? 'event' : 'events'}{` in ${placeName}`}{when ? ` ${whenPhrase(when)}` : topic?.key === 'this-weekend' ? ' this weekend' : ''}.</>
                )}
                {cats.length > 0 && topic?.key !== 'live-music' && topic?.key !== 'tonight' && when !== 'tonight' && ` Most common: ${list(cats).toLowerCase()}.`}
                {freeShown > 0 && topic?.key !== 'free-events' && ` ${freeShown} listed as free.`}
              </p>
            )}
            {total > events.length + local.length && (
              <p className="text-center text-muted-foreground">Showing the next {events.length} of {total}. <Link href="/" className="text-primary underline">Open the full board</Link> to filter by date, category and price.</p>
            )}
          </div>
        ) : null}

        {seasons && seasons.length > 0 && (
          <section className="mt-12" aria-labelledby="seasons">
            <h2 id="seasons" className="font-display text-xl font-bold mb-4">Seasonal guides</h2>
            <div className="flex flex-wrap gap-2">
              {seasons.map((s) => (
                <Link key={s.href} href={s.href} className="px-3 py-1.5 rounded-lg bg-card shadow-sm text-sm hover:bg-muted transition-colors">{s.title}</Link>
              ))}
            </div>
          </section>
        )}

        {suburbs.length > 0 && (
          <section className="mt-16" aria-labelledby="suburbs">
            <h2 id="suburbs" className="font-display text-xl font-bold mb-4">Explore {city.name} by suburb</h2>
            <div className="flex flex-wrap gap-2">
              {suburbs.slice(0, 24).map((s) => (
                <Link key={s.slug} href={suburbPath(city, s.name)} aria-current={s.name === suburb && !topic && !when ? 'page' : undefined}
                  className="px-3 py-1.5 rounded-lg bg-card shadow-sm text-sm hover:bg-muted transition-colors">
                  {s.name}{s.count !== null && <span className="text-muted-foreground"> ({s.count})</span>}
                </Link>
              ))}
            </div>
          </section>
        )}

        {related.length > 0 && (
          <section className="mt-12" aria-labelledby="related-guides">
            <h2 id="related-guides" className="font-display text-xl font-bold mb-4">More guides from these listings</h2>
            <ul className="flex flex-wrap gap-2">
              {related.map((l) => (
                <li key={l.href}>
                  <Link href={l.href} className="inline-block px-3 py-1.5 rounded-lg bg-card shadow-sm text-sm hover:bg-muted transition-colors">{l.title}</Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        {otherCities.length > 0 && (
          <section className="mt-12" aria-labelledby="cities">
            <h2 id="cities" className="font-display text-xl font-bold mb-4">{topic && topic.key !== 'events' ? `${topic.label} in other cities` : 'Events in other cities'}</h2>
            <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
              {otherCities.map((c) => (
                <Link key={c.href} href={c.href} className="text-muted-foreground hover:text-primary">{c.label}</Link>
              ))}
            </div>
          </section>
        )}

        {facts.length > 0 && (
          <section className="mt-12" aria-labelledby="guide-facts">
            <h2 id="guide-facts" className="font-display text-xl font-bold mb-3">Good to know</h2>
            <dl className="grid gap-3 lg:grid-cols-2">
              {facts.map((f) => (
                <div key={f.question}>
                  <dt className="font-semibold">{f.question}</dt>
                  <dd className="text-sm text-muted-foreground mt-0.5">{f.answer}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}

        <p className="mt-12 text-xs text-muted-foreground max-w-3xl">
          Listings are gathered from organisers, official guides and ticketing sites and re-checked regularly. Times, prices and availability can change, so always confirm with the organiser before you go. Sponsored placements are always labelled.
        </p>
      </main>
    </PageShell>
  )
}
