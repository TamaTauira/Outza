import Link from 'next/link'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { EventImage } from '@/components/event-image'
import { Navbar } from '@/components/navbar'
import { boardDisplayName, CITIES } from '@/lib/cities'
import { sortAreasAZ } from '@/lib/categories'
import { loadCommunityPage, pageKindFor, recordCommunityEntrance } from '@/lib/community'
import {
  communityCityPath, communityPageIndexable, communityPlacePath, communitySectionPath, freshListingCount,
  isWhenKey, listingCta, redactCommunityPublic, sectionByKey, isCancelledStatus,
} from '@/lib/community-shared'
import { boardClockLine } from '@/lib/listing-window'
import { listPriceLabel } from '@/lib/price'
import { cityFromSlug, eventPath, slugify, WHEN_KEYS } from '@/lib/seo'
import { openGraphImage } from '@/lib/share-image'

const field = 'h-12 w-full rounded-lg border border-border bg-background px-3 text-base'

/**
 * A listing's price through the shared display layer (D6 rounding,
 * thresholds and fallbacks), never the stored string verbatim. The
 * board's own fallback for a genuinely missing price stays "See
 * listing"; the shared layer's free and paid labels match this
 * surface's existing words.
 */
function communityPriceLabel(row: { isFree: boolean; price?: string | null; priceMin?: number | null; priceMax?: number | null }): string {
  const label = listPriceLabel(row.isFree, row.price ?? null, row.priceMin ?? null, row.priceMax ?? null)
  return label.kind === 'unknown' ? 'See listing' : label.text
}

function dayLabel(key: string) {
  return new Date(`${key}T00:00:00Z`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
}

export async function CommunityBoard({
  sectionKey,
  cityParam,
  place,
  whenParam,
  search,
}: {
  sectionKey: string
  cityParam?: string
  place?: string
  whenParam?: string
  search: Record<string, string | string[] | undefined>
}) {
  const section = sectionByKey(sectionKey)
  if (!section) notFound()
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
  const city = cityParam ? cityFromSlug(cityParam) : CITIES.find((c) => c.name === one(search.city))
  if (cityParam && !city) notFound()
  const placeIsWhen = !!place && (isWhenKey(place) || /^\d{4}-\d{2}-\d{2}$/.test(place))
  const suburbSlug = place && !placeIsWhen ? place : null
  const whenRaw = whenParam || (placeIsWhen ? place : '') || one(search.when) || ''
  const when = isWhenKey(whenRaw) ? whenRaw : null
  const dateParam = (placeIsWhen && place && /^\d{4}-\d{2}-\d{2}$/.test(place) ? place : '') || (/^\d{4}-\d{2}-\d{2}$/.test(one(search.on) || '') ? one(search.on)! : '')
  const from = dateParam || one(search.from) || ''
  const to = dateParam || one(search.to) || ''
  const free = one(search.free) === '1'
  const suburbQuery = one(search.suburb) || ''

  let data: Awaited<ReturnType<typeof loadCommunityPage>> = null
  try {
    data = await loadCommunityPage(JSON.stringify({
      section: section.key,
      city: city?.name ?? null,
      suburb: suburbQuery || suburbSlug,
      from: from || null,
      to: to || null,
      free,
      when,
    }))
  } catch (err) {
    console.error('community page failed', err instanceof Error ? err.message : err)
  }
  if (data === null && cityParam && !city) notFound()

  const rows = (data?.rows ?? []).filter((row) => !suburbSlug || slugify(row.suburb || '') === suburbSlug)
  const listingCount = new Set(rows.map((row) => row.id)).size
  const kind = pageKindFor({ city: city?.name, suburb: suburbSlug || suburbQuery, when, date: dateParam })
  const indexable = data ? communityPageIndexable(listingCount, kind, freshListingCount(rows, data.from)) : false
  const h = await headers()
  const prefetch = /prefetch/i.test(h.get('purpose') ?? '') || /prefetch/i.test(h.get('sec-purpose') ?? '') || h.get('next-router-prefetch') === '1'
  if (!prefetch) {
    await recordCommunityEntrance(
      communitySectionPath(section.key),
      { section: section.key, city: city?.name, suburb: suburbQuery || suburbSlug },
      h.get('referer'),
      h.get('x-forwarded-host') || h.get('host'),
      h.get('user-agent'),
    ).catch(() => {})
  }

  const action = [
    communitySectionPath(section.key),
    city ? cityParam : null,
    suburbSlug,
    whenParam && isWhenKey(whenParam) ? whenParam : null,
  ].filter(Boolean).join('/')
  const suburbs = sortAreasAZ([...new Set(rows.map((row) => row.suburb).filter((s): s is string => !!s))])

  return (
    <div className="min-h-screen bg-background">
      <Navbar savedCount={0} />
      <main className="vp-wrap vp-page-top px-4 pb-6 sm:px-6 vp-orb-safe">
        <p className="text-sm"><Link href="/local" className="text-muted-foreground hover:text-foreground">Local</Link></p>
        <h1 className="mt-2 font-display text-3xl font-bold tracking-tight">{section.label}{city ? ` in ${boardDisplayName(city.name)}` : ''}</h1>
        <p className="mt-2 text-base text-muted-foreground">{section.blurb}</p>
        {section.key === 'school-fundraisers' && (
          <p className="mt-3 rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">School listings show the suburb only. Street addresses and photos of children stay off the public page.</p>
        )}
        <p className="mt-4"><Link href={`/local?tab=submit&category=${section.key}`} className="inline-flex h-11 items-center rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground">List your thing free</Link></p>

        <form method="get" action={action} className="mt-6 grid gap-3 rounded-2xl bg-card p-4 shadow-sm sm:grid-cols-2">
          <label className="text-sm font-semibold sm:col-span-2">Narrow it down
            <span className="mt-1 block font-normal text-muted-foreground">Filters match each listing’s own dates. Weekly things only show on the days they run.</span>
          </label>
          {!city && (
            <label className="text-sm font-semibold">City
              <select name="city" defaultValue={one(search.city) || ''} className={`${field} mt-1 font-normal`}>
                <option value="">All cities</option>
                {CITIES.map((c) => <option key={c.name} value={c.name}>{boardDisplayName(c.name)}</option>)}
              </select>
            </label>
          )}
          <label className="text-sm font-semibold">Suburb
            <input name="suburb" defaultValue={suburbQuery} placeholder="e.g. Newtown" className={`${field} mt-1 font-normal`} />
          </label>
          <label className="text-sm font-semibold">From
            <input type="date" name="from" defaultValue={from} className={`${field} mt-1 font-normal`} />
          </label>
          <label className="text-sm font-semibold">To
            <input type="date" name="to" defaultValue={to} className={`${field} mt-1 font-normal`} />
          </label>
          <label className="text-sm font-semibold">When
            <select name="when" defaultValue={when ?? ''} className={`${field} mt-1 font-normal`}>
              <option value="">Any day in the range</option>
              {WHEN_KEYS.map((key) => <option key={key} value={key}>{key.replace('-', ' ')}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2 text-sm font-semibold sm:col-span-2">
            <input type="checkbox" name="free" value="1" defaultChecked={free} className="h-4 w-4 accent-[#F05A9D]" />
            Free listings only
          </label>
          <button type="submit" className="h-12 rounded-full bg-foreground px-5 text-sm font-semibold text-background sm:col-span-2">Show Listings</button>
        </form>

        {!indexable && (
          <p className="mt-4 text-sm text-muted-foreground">Thin on listings for now. What you see is what’s actually live.</p>
        )}

        <ul className="mt-6 grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
          {rows.map((row) => {
            const safe = redactCommunityPublic(row)
            const cta = listingCta(safe)
            const where = [safe.venueName, safe.suburb, safe.city].filter((part, i, all) => part && all.indexOf(part) === i).join(', ')
            const clock = boardClockLine({
              date: row.occursOn,
              endDate: row.recurrence && row.recurrence !== 'NONE' ? null : row.endDate,
              time: row.time,
              endTime: row.endTime,
              city: row.city,
            })
            return (
              <li key={`${row.id}-${row.occursOn}`} className="overflow-hidden rounded-2xl bg-card shadow-sm">
                <div className={safe.imageUrl ? 'relative h-36 bg-muted' : 'relative aspect-[5/2] bg-[#110e16]'}>
                  <EventImage src={safe.imageUrl} kind="card" alt="" sizes="(min-width: 1280px) 30vw, 100vw" category={safe.communityKey || safe.category} crop slot="band" />
                </div>
                <div className="space-y-2 p-4">
                  <p className="text-sm text-muted-foreground">{dayLabel(row.occursOn)}{clock ? ` · ${clock}` : ''}{isCancelledStatus(row.status) ? ' · Cancelled' : row.status === 'POSTPONED' ? ' · Postponed' : ''}</p>
                  <h2 className="font-display text-xl font-bold leading-snug"><Link href={eventPath(row)} className="hover:text-primary">{row.title}</Link></h2>
                  <p className="text-sm text-muted-foreground">{where}</p>
                  {safe.description && <p className="line-clamp-3 text-sm text-muted-foreground">{safe.description}</p>}
                  <div className="flex items-center justify-between gap-3 pt-1">
                    <span className="text-sm font-semibold">{communityPriceLabel(row)}</span>
                    {cta && (
                      <a href={cta.href} className="inline-flex h-11 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground" {...(cta.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}>
                        {cta.label}
                      </a>
                    )}
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
        {rows.length === 0 && (
          <p className="mt-8 rounded-2xl bg-muted px-4 py-6 text-base">Nothing in that filter yet. Be the neighbour who lists it. <Link href={`/local?tab=submit&category=${section.key}`} className="font-semibold text-primary underline">List your thing free</Link>.</p>
        )}
        {city && suburbs.length > 0 && (
          <nav aria-label="Suburbs" className="mt-8 flex flex-wrap gap-2 text-sm">
            {suburbs.map((suburb) => (
              <Link key={suburb} href={`${communityPlacePath(section.key, city.name, suburb)}${free ? '?free=1' : ''}`} className="rounded-full bg-muted px-3 py-1 hover:bg-muted/70">{suburb}</Link>
            ))}
          </nav>
        )}
        {!city && (
          <nav aria-label="Cities" className="mt-8 flex flex-wrap gap-2 text-sm">
            {CITIES.map((c) => (
              <Link key={c.name} href={communityCityPath(section.key, c.name)} className="rounded-full bg-muted px-3 py-1 hover:bg-muted/70">{c.name}</Link>
            ))}
          </nav>
        )}
      </main>
    </div>
  )
}

export async function communityMeta(args: Parameters<typeof CommunityBoard>[0]) {
  const section = sectionByKey(args.sectionKey)
  if (!section) return { title: 'Community', robots: { index: false, follow: false }, openGraph: { title: 'Community · VibePeep', images: [openGraphImage(undefined, 'Community · VibePeep')] } }
  const city = args.cityParam ? cityFromSlug(args.cityParam) : undefined
  const suburb = args.place && !isWhenKey(args.place) && !/^\d{4}-\d{2}-\d{2}$/.test(args.place) ? args.place : null
  const when = args.whenParam && isWhenKey(args.whenParam) ? args.whenParam : args.place && isWhenKey(args.place) ? args.place : null
  let index = false
  try {
    const data = await loadCommunityPage(JSON.stringify({
      section: section.key, city: city?.name ?? null, suburb, from: null, to: null, free: false, when,
    }))
    const kind = pageKindFor({ city: city?.name, suburb, when })
    index = !!data && communityPageIndexable(data.listingCount, kind, freshListingCount(data.rows, data.from))
  } catch {
    index = false
  }
  return {
    title: `${section.label}${city ? ` in ${city.name}` : ''}`,
    openGraph: { title: `${section.label}${city ? ` in ${city.name}` : ''} · VibePeep`, images: [openGraphImage(undefined, `${section.label} on VibePeep`)] },
    description: section.blurb,
    alternates: { canonical: [communitySectionPath(section.key), args.cityParam, args.place, args.whenParam].filter(Boolean).join('/') },
    robots: index ? undefined : { index: false as const, follow: true as const },
  }
}
