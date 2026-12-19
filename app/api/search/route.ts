import { NextRequest, NextResponse } from 'next/server'
import { CITY_NAMES, DEFAULT_CITY, cityDef } from '@/lib/cities'
import { cityToday } from '@/lib/seo'
import { hintsFromParams, pickedHints } from '@/lib/search-hints'
import { loadSearchResults } from '@/lib/search-feed'
import { SEARCH_PAGE_SIZE } from '@/lib/search-rank'
import { parseSchema, searchQuery } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

/**
 * The slices behind /search's "Show more" (audit v3 N8). The route
 * takes the search page's own URL params plus a `from` offset and
 * returns that slice of the ranked result set, derived through the
 * same loader the page renders its first slice from
 * (lib/search-feed's loadSearchResults) — so an appended slice is a
 * continuation of the one list the visitor is already reading, in
 * the same order, under the same filters and the same stated total.
 */
export async function GET(request: NextRequest) {
  const sp = request.nextUrl.searchParams
  const parsedQuery = parseSchema(searchQuery, { q: sp.get('q'), city: sp.get('city'), when: sp.get('when'), budget: sp.get('budget'), vibe: sp.get('vibe'), suburb: sp.get('suburb'), from: sp.get('from') })
  if (!parsedQuery.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const query = parsedQuery.data
  const q = (query.q ?? '').trim().slice(0, 200)
  const hints = hintsFromParams({
    when: query.when ?? undefined,
    budget: query.budget ?? undefined,
    vibe: query.vibe ?? undefined,
    suburb: query.suburb ?? undefined,
  })
  if (!q && !pickedHints(hints)) {
    return NextResponse.json({ events: [], looseStart: null, looseTag: '', listTotal: 0, total: 0, totalExact: true })
  }
  const requested = query.city && CITY_NAMES.includes(query.city) ? query.city : ''
  const cityName = requested || DEFAULT_CITY
  const today = cityToday(cityDef(cityName))
  const fromRaw = Number.parseInt(query.from ?? '0', 10)
  const from = Number.isFinite(fromRaw) && fromRaw > 0 ? fromRaw : 0
  try {
    const results = await loadSearchResults(q, cityName, today, hints)
    return NextResponse.json({
      events: results.events.slice(from, from + SEARCH_PAGE_SIZE),
      looseStart: results.looseStart,
      looseTag: results.looseTag,
      listTotal: results.events.length,
      total: results.total,
      totalExact: results.totalExact,
    })
  } catch {
    return NextResponse.json({ error: 'Search is busy. Try again in a moment.' }, { status: 503 })
  }
}
