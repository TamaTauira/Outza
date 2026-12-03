import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { Page } from '@/components/layout/page'
import { PageHeader } from '@/components/layout/page-header'
import { PageShell } from '@/components/page-shell'
import { getBoardFeed } from '@/lib/board-feed'
import { COPY } from '@/lib/copy'
import { boardDisplayName, CITY_NAMES, cityDef, DEFAULT_CITY } from '@/lib/cities'
import { cityToday } from '@/lib/seo'
import { EventCardRow } from '@/components/event-card'
import { SearchPageForm } from '@/components/search-page-form'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/surface'
import { hintsFromParams, pickedHints } from '@/lib/search-hints'
import { relaxedSearchArgs, searchCountLine, searchFeedArgs, searchScopeWords, searchStatedTotal } from '@/lib/search-feed'
import { dateKeyOf, liveStatus, minutesOf } from '@/lib/listing-window'
import { toSydneyParts } from '@/lib/event-store-parts'
import { interpretQuery } from '@/lib/ai-search-parse'
import { SearchCityInherit } from '@/components/search-city-inherit'
import { pageMeta } from '@/lib/page-meta'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = pageMeta({
  title: 'Search',
  description: 'Search what’s on. The link keeps the words, the city and the dates.',
  path: '/search',
})

type Props = { searchParams: Promise<{ q?: string; city?: string; when?: string; budget?: string; vibe?: string; suburb?: string }> }

export default async function SearchPage({ searchParams }: Props) {
  const sp = await searchParams
  const q = (sp.q ?? '').trim().slice(0, 200)
  const hints = hintsFromParams(sp)
  const requested = sp.city && CITY_NAMES.includes(sp.city) ? sp.city : ''
  const cityName = requested || DEFAULT_CITY
  const today = cityToday(cityDef(cityName))
  // The city the words themselves named, if any. searchFeedArgs searches
  // it over the URL city, so a correction to the visitor's own city must
  // never fire for such a query. Hints cannot name a city, so the raw
  // parse is the whole story.
  const queryCity = q ? interpretQuery(q, today).city : ''
  const hasPicks = pickedHints(hints)
  let note = ''
  let searchedCity = cityName
  let searchedArgs: ReturnType<typeof searchFeedArgs> | null = null
  let events: Awaited<ReturnType<typeof getBoardFeed>>['events'] = []
  let feedTotal = 0
  let feedExact = false
  if (q || hasPicks) {
    try {
      let args = searchFeedArgs(q, cityName, today, hints)
      let feed = await getBoardFeed(args)
      if (feed.events.length === 0) {
        const relaxed = relaxedSearchArgs(args)
        // A nonsense query stays empty. Widening by dropping the words hid the miss.
        if (relaxed && !/wider list/i.test(relaxed.note)) {
          args = relaxed.args
          note = relaxed.note
          feed = await getBoardFeed(args)
        }
      }
      // The words can name a different city than the URL did; the count line
      // below names the city that was actually searched, not the URL's.
      searchedCity = args.city
      searchedArgs = args
      // The stated set is the board's one truth for this scope (audit
      // v3 C2): the shaped set less the rows already ended in it — the
      // same total the List and the Map state for the same filters.
      // This page used to list and count the ended rows too, which
      // made Search a third, larger number than the board's for the
      // same catalogue. Ended rows are judged by the feed's own rule
      // (liveStatus on the row's board day, the span's single day on a
      // single-day search), exactly as boardEndedCount counts them,
      // so the rows listed and the total stated are the same set.
      const nowParts = toSydneyParts(new Date())
      const nowMinutes = minutesOf(nowParts.time) ?? 0
      const singleDay = !!args.dateFrom && args.dateFrom === args.dateTo
      events = feed.events.filter((event) => {
        const day = singleDay ? args.dateFrom : dateKeyOf(event.date)
        if (!day) return true
        return liveStatus(event, day, nowParts.date, nowMinutes).tone !== 'done'
      })
      feedTotal = searchStatedTotal(feed)
      feedExact = feed.totalExact
    } catch {
      note = 'Search is busy. Try again in a moment.'
    }
  }

  return (
    <PageShell>
      <main className="vp-orb-safe">
      <Page className="pb-8">
        <PageHeader title="Search" lede="Search what’s on. The link keeps your words, so you can send it." />
        <SearchPageForm city={cityName} query={q} hints={hints} />
        {!requested && <SearchCityInherit seedCity={cityName} queryCity={queryCity} query={q} hints={hints} />}
        {(q || hasPicks) && events.length > 0 && (
          <p className="mt-4 text-sm text-muted-foreground" aria-live="polite">
            {searchCountLine({ total: feedTotal, totalExact: feedExact }, events.length, boardDisplayName(searchedCity), searchedArgs ? searchScopeWords(searchedArgs, today) : '')}
            {note ? ` ${note}` : ''}
          </p>
        )}
        {!q && !hasPicks && (
          <p className="mt-4 text-sm text-muted-foreground">Try a word, a night, or a budget. The link keeps what you picked.</p>
        )}
        {(q || hasPicks) && events.length === 0 && (
          <Surface tone="dashed" pad="lg" className="mt-6">
            <Image src="/mascot/search-spot.webp" width={975} height={1452} alt="" sizes="64px" className="mx-auto -mt-9 mb-2 h-24 w-auto" />
            <p className="font-display text-h3">Nothing matched those words.</p>
            <p className="mt-1 text-sm text-muted-foreground">Try a suburb, a kind of night, or a shorter phrase.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <Button asChild><Link href="/">{COPY.browse}</Link></Button>
              <Button variant="outline" asChild><Link href={`/search?city=${encodeURIComponent(cityName)}`}>{COPY.startFresh}</Link></Button>
            </div>
          </Surface>
        )}
        <ul className="mt-4 divide-y divide-border overflow-hidden rounded-card border border-border bg-card shadow-vp-sm">
          {events.map((event) => (
            <li key={event.id}>
              <EventCardRow event={event} />
            </li>
          ))}
        </ul>
      </Page>
      </main>
    </PageShell>
  )
}
