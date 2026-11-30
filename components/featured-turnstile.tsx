'use client'

import { useEffect, useRef, useState } from 'react'
import { holdScrollRestore } from '@/lib/scroll-memory'
import Link from 'next/link'
import { ChevronLeft, ChevronRight, Megaphone, Pause, Play } from 'lucide-react'
import { SaveButton } from '@/components/save-button'
import { RailCard } from '@/components/rail-card'
import { useSaved, type SavedEvent } from '@/lib/saved'
import { displayTitle, parentCategory } from '@/lib/display-public'
import { LOCAL_AD, TIERS, formatAud, tierDef } from '@/lib/tiers'
import { ReachBeacon } from '@/components/reach-beacon'
import type { ClientImage } from '@/lib/images/spec'

interface FeaturedItem {
  id: string; title: string; date: string; time: string | null; venueName: string; city?: string
  category: string; isFree: boolean; price: string | null; priceMin?: number | null; priceMax?: number | null; imageUrl?: string | null; imageAsset?: ClientImage | null; imageWidth?: number | null; imageHeight?: number | null; imageColor?: string | null; imageBlur?: string | null; imageDisplay?: unknown; tier: string
  creative?: string | null
  sponsored?: boolean
  seriesKey?: string | null
}

// Auto-scroll cadence for the Coming up next rail: one card at a time,
// with a calm dwell between steps. A manual interaction pauses the
// auto-scroll until the reader has been idle this long (unless they
// pressed Pause, which latches until they press Play).
const AUTO_ADVANCE_MS = 3600
const IDLE_RESUME_MS = 5000

export function FeaturedTurnstile({ city }: { city: string }) {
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

  const cards = [...items.map((it) => <FeaturedRailCard key={it.id} it={it} />), <PromoteCard key="cta" />]

  // --- Coming up next rail: one scrollable row at every width, with
  // click-to-scroll chevrons, a latching Pause/Play control and a calm
  // auto-scroll that never fights the reader.
  const sectionRef = useRef<HTMLElement | null>(null)
  const trackRef = useRef<HTMLDivElement | null>(null)
  const [canLeft, setCanLeft] = useState(false)
  const [canRight, setCanRight] = useState(false)
  const [stopped, setStopped] = useState(false)
  const [idlePaused, setIdlePaused] = useState(false)
  const hoverRef = useRef(false)
  const focusRef = useRef(false)
  const touchRef = useRef(false)
  const inViewRef = useRef(true)
  const reducedRef = useRef(false)
  const idleTimer = useRef<number | null>(null)

  const updateEnds = () => {
    const el = trackRef.current
    if (!el) return
    const max = el.scrollWidth - el.clientWidth
    setCanLeft(el.scrollLeft > 4)
    setCanRight(max > 4 && el.scrollLeft < max - 4)
  }

  const noteManualInteraction = () => {
    setIdlePaused(true)
    if (idleTimer.current) window.clearTimeout(idleTimer.current)
    idleTimer.current = window.setTimeout(() => setIdlePaused(false), IDLE_RESUME_MS)
  }

  const scrollByPage = (dir: 1 | -1) => {
    const el = trackRef.current
    if (!el) return
    if (dir < 0 && !canLeft) return
    if (dir > 0 && !canRight) return
    noteManualInteraction()
    el.scrollBy({ left: dir * el.clientWidth, behavior: reducedRef.current ? 'auto' : 'smooth' })
  }

  // Readers who prefer reduced motion get a still rail: the auto-scroll
  // starts stopped (the Play control can still start it deliberately —
  // the controls sit outside the track, so their hover/focus never
  // trips the reader guards below).
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      reducedRef.current = true
      setStopped(true)
    }
    // A window blur can swallow the pointerup/blur that would clear a
    // guard ref; reset them all rather than latch the auto-scroll off.
    const resetGuards = () => { hoverRef.current = false; focusRef.current = false; touchRef.current = false }
    window.addEventListener('blur', resetGuards)
    return () => {
      window.removeEventListener('blur', resetGuards)
      if (idleTimer.current) window.clearTimeout(idleTimer.current)
    }
  }, [])

  // A new city starts the rail at its first card, with the reader
  // guards cleared (a hovered/focused card may unmount without ever
  // firing the leave/blur that would clear them).
  useEffect(() => {
    hoverRef.current = false
    focusRef.current = false
    touchRef.current = false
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

  // The rail only advances while it is actually on screen.
  useEffect(() => {
    const sec = sectionRef.current
    if (!sec || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver((entries) => { inViewRef.current = entries[0]?.isIntersecting ?? true }, { threshold: 0.15 })
    io.observe(sec)
    return () => io.disconnect()
  }, [])

  // Auto-scroll: one card per dwell, looping back to the start at the
  // end. A tick is skipped while the reader is hovering, focusing,
  // touching or has the section off screen, so it never pulls a card
  // away mid-read.
  useEffect(() => {
    if (!loaded || stopped || idlePaused) return
    const id = window.setInterval(() => {
      const el = trackRef.current
      if (!el) return
      if (document.hidden || !inViewRef.current || hoverRef.current || focusRef.current || touchRef.current) return
      const max = el.scrollWidth - el.clientWidth
      if (max <= 4) return
      if (el.scrollLeft >= max - 4) {
        el.scrollTo({ left: 0, behavior: 'auto' })
        return
      }
      const kids = el.children
      const step = kids.length > 1
        ? (kids[1] as HTMLElement).offsetLeft - (kids[0] as HTMLElement).offsetLeft
        : el.clientWidth
      el.scrollBy({ left: step, behavior: 'smooth' })
    }, AUTO_ADVANCE_MS)
    return () => window.clearInterval(id)
  }, [loaded, stopped, idlePaused, items])

  const spotlightIds = items.filter((item) => item.sponsored || (item.tier && item.tier !== 'HOT')).map((item) => item.id)
  return (
    // Full-bleed band: breaks out of the 1280px page container to span the whole viewport
    <section ref={sectionRef} className="vp-spotlight relative mb-8" aria-label="Coming up next" data-peep-rail>
      <ReachBeacon surface="hot" ids={items.map((item) => item.id)} spotlightIds={spotlightIds} />
      <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-brand-gradient mb-1 text-xs font-bold uppercase tracking-[0.22em]">★ Spotlight</p>
          <h2 className="font-display text-h2">Coming up next</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/promoters" className="mr-1 text-sm font-semibold text-primary hover:underline">Put your gig up here</Link>
          {loaded && items.length > 0 && (
            <div className="flex items-center gap-2" role="group" aria-label="Coming up next scroll controls">
              <button type="button" onClick={() => { if (idleTimer.current) window.clearTimeout(idleTimer.current); setStopped((s) => !s); setIdlePaused(false) }} aria-label={stopped ? 'Play auto-scroll' : 'Pause auto-scroll'} className="flex h-11 items-center gap-1.5 rounded-full border border-border bg-card px-3.5 text-sm font-semibold text-foreground shadow-sm transition hover:border-primary">
                {stopped ? <Play className="h-4 w-4" aria-hidden /> : <Pause className="h-4 w-4" aria-hidden />}
                <span>{stopped ? 'Play' : 'Pause'}</span>
              </button>
              <button type="button" onClick={() => scrollByPage(-1)} aria-disabled={!canLeft} aria-label="Scroll left" className={`grid h-11 w-11 place-items-center rounded-full border border-border bg-card text-foreground shadow-sm transition hover:border-primary ${canLeft ? '' : 'opacity-40'}`}>
                <ChevronLeft className="h-5 w-5" aria-hidden />
              </button>
              <button type="button" onClick={() => scrollByPage(1)} aria-disabled={!canRight} aria-label="Scroll right" className={`grid h-11 w-11 place-items-center rounded-full border border-border bg-card text-foreground shadow-sm transition hover:border-primary ${canRight ? '' : 'opacity-40'}`}>
                <ChevronRight className="h-5 w-5" aria-hidden />
              </button>
            </div>
          )}
        </div>
      </div>
      <div ref={trackRef} className="vp-rail-track flex snap-x gap-[var(--vp-card-gap)] overflow-x-auto pb-1 [scrollbar-width:thin]"
        onMouseEnter={() => { hoverRef.current = true }}
        onMouseLeave={() => { hoverRef.current = false }}
        onFocus={() => { focusRef.current = true }}
        onBlur={() => { focusRef.current = false }}
        onWheel={(e) => { if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) noteManualInteraction() }}
        onPointerDown={() => { touchRef.current = true; noteManualInteraction() }}
        onPointerUp={() => { touchRef.current = false }}
        onPointerCancel={() => { touchRef.current = false }}
        onPointerLeave={() => { touchRef.current = false }}>
        {loaded ? cards : <div className="vp-rail-hold animate-pulse" aria-hidden />}
      </div>
    </section>
  )
}

/**
 * A featured placement on the shared rail card (Option B: the card itself
 * wears the spotlight glow, via .vp-spotlight-card). What stays
 * featured-only lives here: the save button, the tier badge in place of
 * the standard Sponsored chip, the category chip, and the paid creative
 * line the shared card renders under the title.
 */
function FeaturedRailCard({ it }: { it: FeaturedItem }) {
  const { isSaved, toggle } = useSaved()
  const category = parentCategory(it.category) || it.category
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
        categoryLabel={category}
        creative={it.tier !== 'HOT' ? it.creative : null}
        className="vp-spotlight-card h-full w-full lg:w-full"
      />
      <SaveButton tone="media" saved={saved} onClick={save} label={saved ? `Remove ${title} from saved` : `Save ${title}`} className="absolute right-2 top-2 z-20" />
    </div>
  )
}

function PromoteCard() {
  const boost = TIERS.find((t) => t.key === 'SILVER')!
  return (
    <Link href="/promoters" className="flex w-[200px] shrink-0 snap-start flex-col justify-center gap-2 rounded-2xl border-2 border-dashed border-primary/60 p-4 transition hover:bg-primary/5 lg:w-[calc((100%-4*var(--vp-card-gap))/5)]">
      <span className="self-start rounded bg-black px-1.5 py-0.5 text-xs font-bold text-white">HOUSE AD</span>
      <Megaphone className="w-6 h-6 text-primary" />
      <p className="font-semibold text-sm">This spot could be yours</p>
      <p className="text-xs text-muted-foreground">A {boost.name} package puts your event in this band: {formatAud(boost.prices[boost.headlineDays])} for {boost.headlineDays} days.</p>
      <p className="text-xs text-muted-foreground">The {formatAud(LOCAL_AD.priceCents)} one is different: a business recommended under an event, until it ends.</p>
    </Link>
  )
}
