'use client'

import { useEffect, useRef, useState } from 'react'
import { holdScrollRestore } from '@/lib/scroll-memory'
import { ChevronDown, ChevronLeft, ChevronRight, MapPin } from 'lucide-react'
import { SaveButton } from '@/components/save-button'
import { RailCard } from '@/components/rail-card'
import { useSaved, type SavedEvent } from '@/lib/saved'
import { displayTitle } from '@/lib/display-public'
import { tierDef } from '@/lib/tiers'
import { ReachBeacon } from '@/components/reach-beacon'
import type { ClientImage } from '@/lib/images/spec'

interface FeaturedItem {
  id: string; title: string; date: string; time: string | null; venueName: string; suburb?: string | null; city?: string
  category: string; isFree: boolean; price: string | null; priceMin?: number | null; priceMax?: number | null; imageUrl?: string | null; imageAsset?: ClientImage | null; imageWidth?: number | null; imageHeight?: number | null; imageColor?: string | null; imageBlur?: string | null; imageDisplay?: unknown; tier: string
  creative?: string | null
  sponsored?: boolean
  saveCount?: number | null
  seriesKey?: string | null
}

export function FeaturedTurnstile({ city, excludeIds, onShown }: {
  city: string
  /** Ids a rail above this one has already claimed — never shown twice on one page (R-57). */
  excludeIds?: string[]
  onShown?: (ids: string[]) => void
}) {
  const [items, setItems] = useState<FeaturedItem[]>([])
  const [loaded, setLoaded] = useState(false)
  // A new city means the cards on screen belong to the old one. Clear them
  // (and the loaded flag, which brings back the hold space) during render —
  // not in the fetch effect below, which runs after the first paint with
  // the new city and let the old city's cards show for a beat, including
  // when the fetch then failed (E2E-13; transition leak).
  const [prevCity, setPrevCity] = useState(city)
  if (prevCity !== city) {
    setPrevCity(city)
    setItems([])
    setLoaded(false)
  }

  useEffect(() => {
    let live = true
    const release = holdScrollRestore('featured')
    fetch(`/api/featured${city ? `?city=${encodeURIComponent(city)}` : ''}`)
      .then((r) => r.json())
      .then((d) => {
        if (!live) return
        const rows: FeaturedItem[] = d?.items ?? []
        setItems(city ? rows.filter((it) => !it.city || it.city === city) : rows)
      })
      .catch((err) => console.error('Failed to load featured events:', err))
      .finally(() => { if (live) setLoaded(true); release() })
    return () => { live = false; release() }
  }, [city])

  // Rails on Home claim events in page order (R-57): whatever a rail
  // above has shown is filtered out here, and this rail reports the ids
  // it actually renders so the rails below can do the same.
  const excluded = new Set(excludeIds ?? [])
  const visibleItems = items.filter((it) => !excluded.has(it.id))
  const cards = [...visibleItems.map((it) => <FeaturedRailCard key={it.id} it={it} />), <HouseCard key="cta" city={city} />]

  // --- Coming up next rail: one scrollable row at every width, with
  // click-to-scroll chevrons on fine pointers. The rail never moves on its own (R-23):
  // no autoplay, no Pause button — the reader drives.
  const sectionRef = useRef<HTMLElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(false)
  // The chevrons are a mouse aid (N7): on a touch viewport they only
  // duplicate the native swipe and eat header width, so they render
  // only when the primary pointer is fine. The listener keeps the
  // answer live if the pointer changes (a hybrid laptop reports its
  // primary pointer; docking or detaching a mouse re-fires the query).
  const [finePointer, setFinePointer] = useState(() => typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(pointer: fine)')
    const onChange = (e: MediaQueryListEvent) => setFinePointer(e.matches)
    mq.addEventListener('change', onChange)
    setFinePointer(mq.matches)
    return () => mq.removeEventListener('change', onChange)
  }, [])

  const updateEnds = () => {
    const el = trackRef.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    setCanLeft(el.scrollLeft > 4)
    setCanRight(max > 4 && el.scrollLeft < max - 4)
  }

  const scrollByPage = (dir: 1 | -1) => {
    const el = trackRef.current
    if (!el) return
    if (dir < 0 && !canLeft) return
    if (dir > 0 && !canRight) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    el.scrollBy({ left: dir * el.clientWidth, behavior: reduced ? 'auto' : 'smooth' })
  }

  // A new city starts the rail at its first card.
  useEffect(() => {
    trackRef.current?.scrollTo({ left: 0, behavior: 'auto' })
  }, [city])

  // Keep the chevron end states honest on scroll, resize and new cards.
  useEffect(() => {
    updateEnds()
    const el = trackRef.current
    if (!el) return
    const onScroll = () => updateEnds()
    el.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onScroll) : null
    ro?.observe(el)
    return () => { el.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); ro?.disconnect() }
  }, [loaded, items])

  const spotlightIds = visibleItems.filter((item) => item.sponsored || (item.tier && item.tier !== 'HOT')).map((item) => item.id)
  return (
    // Full-bleed band: breaks out of the 1280px page container to span the whole viewport
    <section ref={sectionRef} className="vp-spotlight relative mb-8" aria-label="Coming up next" data-peep-rail>
      <ReachBeacon surface="hot" ids={visibleItems.map((item) => item.id)} spotlightIds={spotlightIds} />
      <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-brand-gradient mb-1 text-xs font-bold uppercase tracking-[0.22em]">★ Spotlight</p>
          <h2 className="font-display text-h2">Coming up next</h2>
        </div>
        {loaded && visibleItems.length > 0 && finePointer && (
          <div className="flex items-center gap-2" role="group" aria-label="Coming up next scroll controls">
            <button type="button" onClick={() => scrollByPage(-1)} aria-disabled={!canLeft} aria-label="Scroll left" className={`grid h-11 w-11 place-items-center rounded-full border border-border bg-card text-foreground shadow-sm transition hover:border-primary ${canLeft ? '' : 'opacity-40'}`}>
              <ChevronLeft className="h-5 w-5" aria-hidden />
            </button>
            <button type="button" onClick={() => scrollByPage(1)} aria-disabled={!canRight} aria-label="Scroll right" className={`grid h-11 w-11 place-items-center rounded-full border border-border bg-card text-foreground shadow-sm transition hover:border-primary ${canRight ? '' : 'opacity-40'}`}>
              <ChevronRight className="h-5 w-5" aria-hidden />
            </button>
          </div>
        )}
      </div>
      <div ref={trackRef} className="vp-rail-track flex snap-x gap-[var(--vp-card-gap)] overflow-x-auto pb-1 [scrollbar-width:thin]">
        {loaded ? cards : <div className="vp-rail-hold animate-pulse" aria-hidden />}
      </div>
      <Shown ids={visibleItems.map((item) => item.id)} onShown={onShown} />
    </section>
  )
}

function Shown({ ids, onShown }: { ids: string[]; onShown?: (ids: string[]) => void }) {
  const key = ids.join('|')
  useEffect(() => { onShown?.(ids) }, [key])
  return null
}

/**
 * A featured placement on the shared rail card (Option B: the card itself
 * wears the spotlight glow, via .vp-spotlight-card). What stays
 * featured-only lives here: the save button, the tier badge in place of
 * the standard Sponsored chip, and the paid creative line the shared
 * card renders under the title. The event type is not featured-only:
 * the shared card renders it in the body for every rail.
 */
function FeaturedRailCard({ it }: { it: FeaturedItem }) {
  const { isSaved, toggle } = useSaved()
  const title = displayTitle(it.title)
  const t = tierDef(it.tier)
  const badge = it.sponsored ? <span title={`${t?.name ?? 'Sponsored'} placement`} className="absolute left-2 top-2 z-10 flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-bold shadow-md" style={{ backgroundColor: t?.color ?? '#C0C7D1', color: '#000000' }}>SPONSORED</span> : null
  const saved = isSaved(it.id, it.seriesKey)
  const save = () => toggle({
    id: it.id, title: it.title, description: null, date: it.date, endDate: null, time: it.time, endTime: null,
    venueName: it.venueName, suburb: null, category: it.category, subTags: [], isLGBTI: false, isFree: it.isFree,
    price: it.price, priceMin: it.priceMin, priceMax: it.priceMax, ticketUrl: null, city: it.city, imageUrl: it.imageUrl,
    seriesKey: it.seriesKey ?? null,
  } as SavedEvent)
  return (
    <div className="relative w-[200px] shrink-0 snap-start lg:w-[calc((100%-4*var(--vp-card-gap))/5)]">
      <RailCard
        ev={{ ...it, title }}
        badge={badge}
        creative={it.tier !== 'HOT' ? it.creative : null}
        className="vp-spotlight-card h-full w-full lg:w-full"
      />
      <SaveButton tone="media" saved={saved} onClick={save} label={saved ? `Remove ${title} from saved` : `Save ${title}`} className="absolute right-2 top-2 z-20" />
    </div>
  )
}

/**
 * The house card (R-23): it promotes the city's events, never the ad
 * slot itself — no prices, no packages, no promoter pitch. Promoter
 * selling lives on promoter surfaces. The HOUSE AD label is the
 * owner-ratified house-ad label, unchanged.
 */
function HouseCard({ city }: { city: string }) {
  const place = city || 'Australia'
  // Audit v3 N15c: this tile was a card-styled anchor link to the
  // board's line-up id whose only effect was scrolling to the board — a control look for
  // a scroll, which read as "did that do anything?" when tapped. It is
  // now what it always was: a plain signpost at the end of the rail.
  // No link, no button, no card chrome or hover affordance — just the
  // HOUSE AD label (owner-ratified, unchanged), the line, and a down
  // cue saying the board is below. The #line-up anchor target itself
  // (the board panel in home-client) is untouched, and the rail's real
  // cards keep their links.
  return (
    <div className="flex w-[200px] shrink-0 snap-start flex-col justify-center gap-2 p-4 lg:w-[calc((100%-4*var(--vp-card-gap))/5)]">
      <span className="self-start rounded bg-black px-1.5 py-0.5 text-xs font-bold text-white">HOUSE AD</span>
      <MapPin className="h-6 w-6 text-primary" aria-hidden />
      <p className="text-sm font-semibold">More on in {place}</p>
      <p className="text-xs text-muted-foreground">Gigs, markets, fairs and free things — the whole board is just below.</p>
      <p className="inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground">Keep scrolling <ChevronDown className="h-3.5 w-3.5" aria-hidden /></p>
    </div>
  )
}
