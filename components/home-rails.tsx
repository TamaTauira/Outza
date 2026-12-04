'use client'

import { useEffect, useState } from 'react'
import { holdScrollRestore } from '@/lib/scroll-memory'
import { armReconnect, createReconnectRetry, readJson } from '@/lib/client-fetch'
import { addDays } from '@/lib/board'
import { minutesNow, orderedWindow } from '@/lib/listing-window'
import { areaGroupsFor, matchesAreaGroup } from '@/lib/categories'
import { CITY_LABELS } from '@/lib/cities'
import { serviceRank } from '@/lib/service-listing'
import { RailCard } from '@/components/rail-card'
import type { ClientImage } from '@/lib/images/spec'

type RailEvent = {
  id: string
  title: string
  date: string
  time: string | null
  endTime?: string | null
  endsAt?: string | null
  endDate?: string | null
  latitude?: number | null
  longitude?: number | null
  status?: string | null
  duplicateOfId?: string | null
  venueName: string
  venueAddress?: string | null
  suburb?: string | null
  city?: string | null
  category: string
  isFree: boolean
  price: string | null
  priceMin?: number | null
  priceMax?: number | null
  imageUrl?: string | null
  imageAsset?: ClientImage | null
  imageWidth?: number | null
  imageHeight?: number | null
  imageColor?: string | null
  imageBlur?: string | null
  imageDisplay?: unknown
  sponsored?: boolean
  /** Real SavedEvent aggregate from /api/events (R-49); the shared card renders it at or above the proof floor. */
  saveCount?: number | null
}

const RAIL_SIZE = 5

function weekendFrom(today: string) {
  const day = new Date(`${today}T00:00:00Z`).getUTCDay()
  const satOffset = day === 6 ? 0 : day === 0 ? -1 : 6 - day
  return { from: addDays(today, satOffset), to: addDays(today, satOffset + 1) }
}

function inWeekend(ev: RailEvent, from: string, to: string) {
  const day = ev.date.slice(0, 10)
  return day >= from && day <= to
}

/** Sponsored cards lead the rail. Organic cards fill the rest, without repeating an id. */
export function mixRail(sponsored: RailEvent[], organic: RailEvent[], limit = RAIL_SIZE): RailEvent[] {
  const seen = new Set<string>()
  const out: RailEvent[] = []
  for (const ev of [...sponsored, ...organic]) {
    if (seen.has(ev.id)) continue
    seen.add(ev.id)
    out.push(ev)
    if (out.length >= limit) break
  }
  return out
}

/**
 * Mix a rail honouring the page-level exclusions (personal rail,
 * Spotlight) — but never at the cost of the rail itself. A rail renders
 * only at four or more cards, so if exclusions would drop it below four
 * while the unfiltered mix reaches four, the unfiltered mix stands:
 * a repeated card on a thin night beats a vanished rail.
 */
export function railWithExclusions(sponsored: RailEvent[], organic: RailEvent[], excluded: Set<string>, limit = RAIL_SIZE): RailEvent[] {
  const kept = mixRail(
    sponsored.filter((e) => !excluded.has(e.id)),
    organic.filter((e) => !excluded.has(e.id)),
    limit,
  )
  if (kept.length >= 4) return kept
  const full = mixRail(sponsored, organic, limit)
  return full.length > kept.length ? full : kept
}

/**
 * Whether an event belongs to one of the board's folded-in areas rather
 * than the board city's own metro area (audit v3 H13). Membership is the
 * board's own classification — BOARD_AREA_GROUPS in lib/categories, the
 * same predicate the board's area filter applies (matchesAreaGroup): a
 * group is folded-in when the board city is not one of its stored cities
 * (Sydney's groups: Wollongong & the Illawarra, Newcastle & the Hunter).
 * The home group is what is left once the folded-in areas are taken out.
 * Cities with no area groups have no fold-in, so every event is metro.
 */
export function isFoldInEvent(ev: Pick<RailEvent, 'city' | 'suburb' | 'latitude' | 'longitude'>, boardCity: string): boolean {
  return areaGroupsFor(boardCity).some(
    (g) => !g.storedCities.includes(boardCity) && matchesAreaGroup(ev, boardCity, g),
  )
}

/**
 * The honest name for a region board's fold-in rail, derived from the
 * picker's coverage label: 'Sydney & the NSW Coast' names its fold-in
 * 'Tonight across the NSW Coast'. Null for a plain city board, whose
 * label carries no region to name.
 */
export function regionRailLabel(city: string): string | null {
  const label = CITY_LABELS[city]?.label ?? ''
  const prefix = `${city} & the `
  if (!label.startsWith(prefix)) return null
  return `Tonight across the ${label.slice(prefix.length)}`
}

/** Whether the event states when it ends: an end clock, an end instant, or a multi-day span. */
export function hasStatedEnd(ev: Pick<RailEvent, 'date' | 'endTime' | 'endsAt' | 'endDate'>): boolean {
  if (ev.endTime || ev.endsAt) return true
  return !!(ev.endDate && ev.date && ev.endDate.slice(0, 10) > ev.date.slice(0, 10))
}

/**
 * A Tonight rail never leads with an event that states no end time
 * (audit v3 H13): the first card that does state one takes the lead and
 * the rest keep their order, the demoted card included. When no card
 * states an end, the order stands — there is no honest lead to promote.
 */
export function leadWithStatedEnd(items: RailEvent[]): RailEvent[] {
  if (items.length < 2 || hasStatedEnd(items[0])) return items
  const idx = items.findIndex((ev) => hasStatedEnd(ev))
  if (idx < 1) return items
  const out = [...items]
  const [lead] = out.splice(idx, 1)
  out.unshift(lead)
  return out
}

export type HomeRailKey = 'tonight' | 'weekend' | 'coast'

/**
 * The home scroll order below the Spotlight (audit v4 H8b): Tonight in
 * the city, then This weekend, then the region board's fold-in rail.
 * The coast rail exists only where regionRailLabel names one — from
 * the codebase's own city/coast model that is Sydney alone (its picker
 * label is 'Sydney & the NSW Coast'; every other catalogue label is a
 * plain city name, and areaGroupsFor gives every other board no
 * fold-in groups). So the move is Sydney-scoped by construction: for
 * every other city the order is exactly the two rails there have
 * always been, and a Sydney user's tonight scan is no longer
 * interrupted before the weekend rail. Spotlight's own position —
 * directly after the hero/personal layer, before HomeRails entirely —
 * is pinned separately by lib/hero-order.test.ts and is untouched.
 */
export function homeRailOrder(city: string): HomeRailKey[] {
  return regionRailLabel(city) ? ['tonight', 'weekend', 'coast'] : ['tonight', 'weekend']
}

/** Lead slots of the Tonight rail: its first two cards (audit v4 H8c). */
export const TONIGHT_LEAD_SLOTS = 2
/** Below this many priced candidates a percentile is not meaningful, so the outlier rule makes no exclusions. */
export const PRICE_OUTLIER_MIN_CANDIDATES = 20

/**
 * The comparable price of one rail candidate: the numeric columns win
 * (lib/price's rule — priceMax is the top of the stated range), a free
 * listing is 0, and a price string with no columns is read for its
 * largest stated amount. Null when the listing states no price.
 */
export function railPriceAmount(ev: Pick<RailEvent, 'isFree' | 'price' | 'priceMin' | 'priceMax'>): number | null {
  const columns = [ev.priceMax, ev.priceMin].filter((n): n is number => n != null && Number.isFinite(n))
  if (columns.length) return Math.max(...columns)
  if (ev.isFree) return 0
  if (ev.price) {
    const amounts = [...ev.price.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, ''))).filter(Number.isFinite)
    if (amounts.length) return Math.max(...amounts)
  }
  return null
}

/**
 * The 99th percentile of the Tonight candidate pool's prices, by
 * linear interpolation between the closest ranks (the standard
 * percentile method). Returns null — no exclusions — when fewer than
 * PRICE_OUTLIER_MIN_CANDIDATES priced candidates exist, so a thin
 * night can never exclude arbitrarily. No dollar cap is hardcoded:
 * the threshold is whatever this city and day's own pool says. When
 * the pool's maximum repeats, the threshold is capped at the next
 * distinct price below it, so a duplicated extreme top cannot slip
 * past the interpolation (a flat pool is unaffected: no outliers).
 */
export function priceOutlierThreshold(prices: number[]): number | null {
  const sorted = prices.filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b)
  if (sorted.length < PRICE_OUTLIER_MIN_CANDIDATES) return null
  const rank = 0.99 * (sorted.length - 1)
  const lo = Math.floor(rank)
  const hi = Math.ceil(rank)
  let threshold = sorted[lo] + (sorted[hi] - sorted[lo]) * (rank - lo)
  // A duplicated maximum defeats the interpolation on its own: with
  // two equal extreme tops the interpolated rank lands on the shared
  // maximum itself, so neither card sits above the threshold and both
  // keep the lead slots. Cap the threshold at the next distinct price
  // below a repeated maximum, so every copy of the extreme top reads
  // as an outlier. A flat pool has no lower distinct price, so its
  // threshold stays at the shared price and nothing is an outlier.
  const max = sorted[sorted.length - 1]
  if (sorted[sorted.length - 2] === max) {
    let nextDistinct: number | null = null
    for (let i = sorted.length - 2; i >= 0; i--) {
      if (sorted[i] < max) { nextDistinct = sorted[i]; break }
    }
    if (nextDistinct != null) threshold = Math.min(threshold, nextDistinct)
  }
  return threshold
}

/** A candidate is an extreme-price outlier when its price sits above the pool's 99th percentile. */
export function isPriceOutlier(ev: Pick<RailEvent, 'isFree' | 'price' | 'priceMin' | 'priceMax'>, threshold: number | null): boolean {
  if (threshold == null) return false
  const amount = railPriceAmount(ev)
  return amount != null && amount > threshold
}

/**
 * Audit v4 H8(c): extreme-price outliers never occupy the Tonight
 * rail's lead slots. The lead slots are refilled with the first
 * non-outlier cards in rail order; every demoted card keeps its place
 * in the rail immediately after them, in its original relative order —
 * nothing is removed from the rail, and the board below (a separate
 * surface this function never touches) keeps the listing regardless.
 */
export function excludeOutliersFromLead(items: RailEvent[], threshold: number | null, leadSlots = TONIGHT_LEAD_SLOTS): RailEvent[] {
  if (threshold == null || items.length <= leadSlots) return items
  if (!items.slice(0, leadSlots).some((ev) => isPriceOutlier(ev, threshold))) return items
  const lead = items.filter((ev) => !isPriceOutlier(ev, threshold)).slice(0, leadSlots)
  const leadIds = new Set(lead.map((ev) => ev.id))
  return [...lead, ...items.filter((ev) => !leadIds.has(ev.id))]
}

export function HomeRails({
  city,
  today,
  onSeeAll,
  onShown,
  excludeIds,
}: {
  city: string
  today: string | null
  onSeeAll: (kind: 'tonight' | 'weekend') => void
  /** Ids the personal rail above has already claimed — never shown twice on one page (B4). */
  excludeIds?: string[]
  onShown?: (ids: string[]) => void
}) {
  const [rows, setRows] = useState<RailEvent[]>([])
  const [featured, setFeatured] = useState<RailEvent[]>([])
  const [ready, setReady] = useState(false)
  const [offline, setOffline] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  // A new city means the rows on screen belong to the old one. Clear them as
  // well as the ready flag during render, not in an effect: an effect runs
  // after the first paint with the new city, so the old city's cards
  // showed under the new city's heading ("Tonight in …") for a beat while
  // the refetch was in flight (E2E-13; transition leak).
  const [prevCity, setPrevCity] = useState(city)
  const [prevToday, setPrevToday] = useState(today)
  if (prevCity !== city || prevToday !== today) {
    setPrevCity(city)
    setPrevToday(today)
    setReady(false)
    setRows([])
    setFeatured([])
  }

  useEffect(() => {
    if (!today) return
    const weekend = weekendFrom(today)
    const tonightParams = new URLSearchParams({ limit: '60', dateFrom: today, dateTo: today, timeFrom: '17:00' })
    const weekendParams = new URLSearchParams({ limit: '40', dateFrom: weekend.from, dateTo: weekend.to, timeFrom: '10:00' })
    if (city) {
      tonightParams.set('city', city)
      weekendParams.set('city', city)
    }
    let live = true
    let released = false
    const retry = createReconnectRetry()
    const release = holdScrollRestore('home-rails')
    const finish = () => { if (!released) { released = true; release() } }
    const load = () => {
      Promise.all([
        readJson<{ events?: RailEvent[] }>(`/api/events?${tonightParams}`),
        readJson<{ events?: RailEvent[] }>(`/api/events?${weekendParams}`),
        readJson<{ items?: (RailEvent & { tier?: string; sponsored?: boolean })[] }>(`/api/featured${city ? `?city=${encodeURIComponent(city)}` : ''}`),
      ]).then(([tonight, weekendEvents, hot]) => {
        if (!live) return
        const outcomes = [tonight, weekendEvents, hot]
        if (outcomes.every((item) => !item.ok && item.reason === 'abort')) return
        if (outcomes.some((item) => !item.ok && item.reason === 'network')) {
          setOffline(true)
          setReady(true)
          armReconnect(retry, () => { if (live) load() })
          return
        }
        if (!tonight.ok || !weekendEvents.ok || !hot.ok) {
          setReady(true)
          return
        }
        const tonightRows = tonight.data.events ?? []
        const weekendRows = weekendEvents.data.events ?? []
        const seen = new Set<string>()
        const merged: RailEvent[] = []
        for (const ev of [...tonightRows, ...weekendRows]) {
          if (seen.has(ev.id)) continue
          seen.add(ev.id)
          merged.push(ev)
        }
        setRows(merged)
        const items: RailEvent[] = (hot.data.items ?? []).map((it) => ({
          ...it,
          sponsored: it.sponsored === true || (!!it.tier && it.tier !== 'HOT'),
        }))
        setFeatured(city ? items.filter((it) => !it.city || it.city === city) : items)
        setOffline(false)
        setReady(true)
      }).finally(finish)
    }
    load()
    return () => { live = false; retry.stop(); finish() }
  }, [city, today, reloadKey])

  if (!today) return null
  const weekend = weekendFrom(today)
  const excluded = new Set(excludeIds ?? [])
  const tonightOrganic = orderedWindow(
    rows.filter((e) => e.date.slice(0, 10) === today || (e.endDate ? e.endDate.slice(0, 10) >= today && e.date.slice(0, 10) <= today : false)),
    { window: 'tonight', day: today, nowMinutes: minutesNow(city), dropEnded: true, floorServices: true },
  )
  const tonightSponsored = featured.filter((e) => e.sponsored && e.date.slice(0, 10) === today)
  // H13: a rail named "Tonight in [city]" promises the city's metro area
  // tonight, so the board's folded-in areas (for Sydney, the Illawarra
  // and Newcastle & the Hunter) never appear under it. They get their
  // own honestly named rail below, which renders only when it reaches
  // the same four-card floor as every rail.
  const metroTonightOrganic = tonightOrganic.filter((e) => !isFoldInEvent(e, city))
  const coastTonightOrganic = tonightOrganic.filter((e) => isFoldInEvent(e, city))
  const metroTonightSponsored = tonightSponsored.filter((e) => !isFoldInEvent(e, city))
  const coastTonightSponsored = tonightSponsored.filter((e) => isFoldInEvent(e, city))
  // A stable floor-only pass (C8): service listings sit behind genuine
  // events in the weekend rail; the merged feed order stands within
  // each class — no new compound sort.
  const weekendOrganic = rows.filter((e) => inWeekend(e, weekend.from, weekend.to)).sort((a, b) => serviceRank(a.title) - serviceRank(b.title))
  const weekendSponsored = featured.filter((e) => e.sponsored && inWeekend(e, weekend.from, weekend.to))
  // H8(c): the outlier threshold comes from the metro Tonight rail's
  // own candidate pool for this city and day (sponsored + organic,
  // before the five-card mix), and outliers are demoted out of the
  // rail's lead slots only — they stay in the rail and in the board.
  const candidatePrices = [...metroTonightSponsored, ...metroTonightOrganic]
    .map((e) => railPriceAmount(e))
    .filter((n): n is number => n != null)
  const outlierThreshold = priceOutlierThreshold(candidatePrices)
  const tonight = excludeOutliersFromLead(
    leadWithStatedEnd(railWithExclusions(metroTonightSponsored, metroTonightOrganic, excluded)),
    outlierThreshold,
  )
  const coastLabel = regionRailLabel(city)
  // Rails claim in page order (R-57) — and the page order is now
  // tonight, weekend, coast (H8b): the weekend rail never repeats a
  // card the tonight rail has already shown, and the coast rail,
  // claiming last, never repeats a card either rail above it showed.
  // The same min-four fallback applies at each step, so a thin rail
  // still gets its cards.
  const weekendExcluded = new Set([...excluded, ...tonight.map((e) => e.id)])
  const weekendRows = railWithExclusions(weekendSponsored, weekendOrganic, weekendExcluded)
  const coastExcluded = new Set([...weekendExcluded, ...weekendRows.map((e) => e.id)])
  const coastTonight = leadWithStatedEnd(railWithExclusions(coastTonightSponsored, coastTonightOrganic, coastExcluded))
  const place = city || 'Australia'
  const railDefs: Record<HomeRailKey, { key: HomeRailKey; seeAll: 'tonight' | 'weekend'; label: string; items: RailEvent[]; empty: string }> = {
    tonight: { key: 'tonight', seeAll: 'tonight', label: `Tonight in ${place}`, items: tonight, empty: 'Nothing still on from 5pm.' },
    weekend: { key: 'weekend', seeAll: 'weekend', label: 'This weekend', items: weekendRows, empty: 'Nothing on the books for Saturday and Sunday yet.' },
    coast: { key: 'coast', seeAll: 'tonight', label: coastLabel ?? '', items: coastTonight, empty: 'Nothing still on from 5pm.' },
  }
  const rails = homeRailOrder(city).map((key) => railDefs[key])
  const shown = rails.flatMap((r) => r.items.map((ev) => ev.id))

  return (
    <div id="home-rails" className="mb-8 space-y-6">
      {offline && (rows.length > 0 || featured.length > 0) && (
        <p className="text-sm text-muted-foreground" role="status">The connection dropped. Showing the last list. <button type="button" onClick={() => setReloadKey((n) => n + 1)} className="font-semibold text-primary">Try again</button></p>
      )}
      {rails.map((rail, index) => {
        if (rail.items.length === 0 && offline) {
          return (
            <section key={rail.key} aria-label={rail.label}>
              <h2 className="font-display text-h2">{rail.label}</h2>
              <p className="mt-2 text-sm text-muted-foreground" role="status">The connection dropped. <button type="button" onClick={() => setReloadKey((n) => n + 1)} className="font-semibold text-primary">Try again</button></p>
            </section>
          )
        }
        if (ready && rail.items.length < 4) return null
        if (!ready && rail.items.length === 0) return null
        return (
        <section key={rail.key} aria-label={rail.label} data-peep-rail={index === 0 ? '1' : undefined}>
          <div className="mb-2 flex items-center justify-between gap-3">
            <h2 className="font-display text-h2">{rail.label}</h2>
            {rail.items.length >= 4 && <button type="button" onClick={() => onSeeAll(rail.seeAll)} className="text-sm font-semibold text-primary hover:underline">See all</button>}
          </div>
          <div className="flex gap-[var(--vp-card-gap)] overflow-x-auto pb-1 [scrollbar-width:thin] lg:grid lg:grid-cols-5 lg:overflow-visible">
            {rail.items.map((ev) => <RailCard key={`${rail.key}-${ev.id}`} ev={ev} />)}
          </div>
        </section>
        )
      })}
      <Shown ids={shown} onShown={onShown} />
    </div>
  )
}

function Shown({ ids, onShown }: { ids: string[]; onShown?: (ids: string[]) => void }) {
  const key = ids.join('|')
  useEffect(() => { onShown?.(ids) }, [key])
  return null
}
