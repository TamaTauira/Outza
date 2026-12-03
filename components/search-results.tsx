'use client'

import { Fragment, useState, type ComponentProps } from 'react'
import { EventCardRow } from '@/components/event-card'
import { Button } from '@/components/ui/button'

type SearchEvent = ComponentProps<typeof EventCardRow>['event']

/** The /search URL's own params, carried so "Show more" asks the route for the same search. */
export interface SearchListParams {
  q: string
  city: string
  when: string
  budget: string
  vibe: string
  suburb: string
}

interface SearchSlice {
  events?: SearchEvent[]
  looseStart?: number | null
  looseTag?: string
  listTotal?: number
}

/**
 * The /search result list (audit v3 N8). The server page renders the
 * first slice of the ranked set; "Show more" appends the next slice
 * of the SAME ranked list from /api/search — the list visibly grows
 * in place, with no page reset and no re-ranking between slices (the
 * route re-derives the list through the one shared loader,
 * lib/search-feed's loadSearchResults, and this component only ever
 * appends). Where the loose tag matches begin, a group label names
 * the tag that carried them. The footer states how many of the list
 * are on screen; the header above the list states the set's total.
 */
export function SearchResultsList({ initialEvents, looseStart, looseTag, listTotal, params }: {
  initialEvents: SearchEvent[]
  looseStart: number | null
  looseTag: string
  listTotal: number
  params: SearchListParams
}) {
  const [events, setEvents] = useState<SearchEvent[]>(initialEvents)
  const [looseAt, setLooseAt] = useState<number | null>(looseStart)
  const [tag, setTag] = useState(looseTag)
  const [total, setTotal] = useState(listTotal)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)

  const loadMore = async () => {
    if (loading || events.length >= total) return
    setLoading(true)
    setFailed(false)
    try {
      const qs = new URLSearchParams()
      if (params.q) qs.set('q', params.q)
      if (params.city) qs.set('city', params.city)
      if (params.when) qs.set('when', params.when)
      if (params.budget) qs.set('budget', params.budget)
      if (params.vibe) qs.set('vibe', params.vibe)
      if (params.suburb) qs.set('suburb', params.suburb)
      qs.set('from', String(events.length))
      const res = await fetch(`/api/search?${qs.toString()}`)
      if (!res.ok) throw new Error(`search slice ${res.status}`)
      const data = (await res.json()) as SearchSlice
      const more = data.events ?? []
      // A slice is appended, never merged or re-sorted. Rows are
      // deduped by id only as a guard: the underlying feed is cached
      // for a minute, so a slice fetched across a cache refresh could
      // repeat a boundary row the visitor already has.
      setEvents((prev) => {
        const seen = new Set(prev.map((e) => e.id))
        return [...prev, ...more.filter((e) => !seen.has(e.id))]
      })
      if (typeof data.listTotal === 'number') setTotal(data.listTotal)
      setLooseAt(data.looseStart ?? null)
      setTag(data.looseTag ?? '')
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div>
      <ul className="mt-4 divide-y divide-border overflow-hidden rounded-card border border-border bg-card shadow-vp-sm">
        {events.map((event, index) => (
          <Fragment key={event.id}>
            {looseAt != null && !!tag && index === looseAt && (
              <li className="bg-muted/40 px-4 py-2 text-sm font-semibold">More tagged {tag}</li>
            )}
            <li>
              <EventCardRow event={event} />
            </li>
          </Fragment>
        ))}
      </ul>
      <div className="mt-4 flex flex-col items-center gap-2">
        <p className="text-sm text-muted-foreground" aria-live="polite">
          Showing {events.length} of {total} {total === 1 ? 'event' : 'events'}
        </p>
        {events.length < total && (
          failed
            ? <Button variant="outline" onClick={loadMore}>Try again</Button>
            : <Button onClick={loadMore} disabled={loading}>{loading ? 'Loading…' : 'Show more'}</Button>
        )}
      </div>
    </div>
  )
}
