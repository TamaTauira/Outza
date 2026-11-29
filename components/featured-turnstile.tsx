'use client'

import { useEffect, useState } from 'react'
import { holdScrollRestore } from '@/lib/scroll-memory'
import Link from 'next/link'
import { Megaphone } from 'lucide-react'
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

  const spotlightIds = items.filter((item) => item.sponsored || (item.tier && item.tier !== 'HOT')).map((item) => item.id)
  return (
    // Full-bleed band: breaks out of the 1280px page container to span the whole viewport
    <section className="vp-spotlight relative mb-8" aria-label="Coming up next" data-peep-rail>
      <ReachBeacon surface="hot" ids={items.map((item) => item.id)} spotlightIds={spotlightIds} />
      <div className="mb-4 flex flex-wrap items-end justify-between gap-2">
        <div>
          <p className="text-brand-gradient mb-1 text-xs font-bold uppercase tracking-[0.22em]">★ Spotlight</p>
          <h2 className="font-display text-h2">Coming up next</h2>
        </div>
        <Link href="/promoters" className="text-sm font-semibold text-primary hover:underline">Put your gig up here</Link>
      </div>
      <div className="vp-rail-track flex snap-x gap-[var(--vp-card-gap)] overflow-x-auto pb-1 [scrollbar-width:thin] lg:grid lg:grid-cols-5 lg:overflow-visible">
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
    <div className="relative w-[200px] shrink-0 snap-start lg:w-auto">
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
    <Link href="/promoters" className="flex w-[200px] shrink-0 snap-start flex-col justify-center gap-2 rounded-2xl border-2 border-dashed border-primary/60 p-4 transition hover:bg-primary/5 lg:w-auto">
      <span className="self-start rounded bg-black px-1.5 py-0.5 text-xs font-bold text-white">HOUSE AD</span>
      <Megaphone className="w-6 h-6 text-primary" />
      <p className="font-semibold text-sm">This spot could be yours</p>
      <p className="text-xs text-muted-foreground">A {boost.name} package puts your event in this band: {formatAud(boost.prices[boost.headlineDays])} for {boost.headlineDays} days.</p>
      <p className="text-xs text-muted-foreground">The {formatAud(LOCAL_AD.priceCents)} one is different: a business recommended under an event, until it ends.</p>
    </Link>
  )
}
