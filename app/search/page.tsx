import type { Metadata } from 'next'
import Image from 'next/image'
import Link from 'next/link'
import { Page } from '@/components/layout/page'
import { PageHeader } from '@/components/layout/page-header'
import { PageShell } from '@/components/page-shell'
import { COPY } from '@/lib/copy'
import { boardDisplayName, CITY_NAMES, cityDef, DEFAULT_CITY } from '@/lib/cities'
import { cityToday } from '@/lib/seo'
import { SearchPageForm } from '@/components/search-page-form'
import { SearchResultsList } from '@/components/search-results'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/surface'
import { hintsFromParams, pickedHints } from '@/lib/search-hints'
import { loadSearchResults, searchCountLine, searchFeedArgs, searchScopeWords, type SearchResults } from '@/lib/search-feed'
import { SEARCH_PAGE_SIZE } from '@/lib/search-rank'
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
  // The stated set is the board's one truth for this scope (audit
  // v3 C2): the shaped set less the rows already ended in it — the
  // same total the List and the Map state for the same filters. The
  // loader (lib/search-feed) applies that rule to the whole set and
  // ranks it (audit v3 N8): exact-phrase and category matches first,
  // loose tag matches after, under their own label. This page renders
  // the first slice; the list's "Show more" appends further slices of
  // the same ranked list from /api/search, which loads through the
  // same loader, so the rows listed and the total stated are the
  // same set at every depth.
  let results: SearchResults | null = null
  if (q || hasPicks) {
    try {
      results = await loadSearchResults(q, cityName, today, hints)
      note = results.note
      // The words can name a different city than the URL did; the count line
      // below names the city that was actually searched, not the URL's.
      searchedCity = results.searchedCity
      searchedArgs = results.args
    } catch {
      note = 'Search is busy. Try again in a moment.'
    }
  }
  const events = results?.events ?? []
  const initialEvents = events.slice(0, SEARCH_PAGE_SIZE)

  return (
    <PageShell>
      <main className="vp-orb-safe">
      <Page className="pb-8">
        <PageHeader title="Search" lede="Search what’s on. The link keeps your words, so you can send it." />
        <SearchPageForm city={cityName} query={q} hints={hints} />
        {!requested && <SearchCityInherit seedCity={cityName} queryCity={queryCity} query={q} hints={hints} />}
        {(q || hasPicks) && events.length > 0 && results && (
          <p className="mt-4 text-sm text-muted-foreground" aria-live="polite">
            {searchCountLine({ total: results.total, totalExact: results.totalExact }, initialEvents.length, boardDisplayName(searchedCity), searchedArgs ? searchScopeWords(searchedArgs, today) : '')}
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
        {events.length > 0 && results && (
          <SearchResultsList
            // A new search (or the inherited-city correction landing)
            // is a new list: remount so no slice of the old one survives.
            key={`${q}|${searchedCity}|${sp.when ?? ''}|${sp.budget ?? ''}|${sp.vibe ?? ''}|${sp.suburb ?? ''}`}
            initialEvents={initialEvents}
            looseStart={results.looseStart}
            looseTag={results.looseTag}
            listTotal={events.length}
            params={{ q, city: requested, when: sp.when ?? '', budget: sp.budget ?? '', vibe: sp.vibe ?? '', suburb: sp.suburb ?? '' }}
          />
        )}
      </Page>
      </main>
    </PageShell>
  )
}
