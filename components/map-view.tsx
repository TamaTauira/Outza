'use client'

import { useEffect, useMemo, useRef, useState, useCallback, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { useTheme } from 'next-themes'
import { FilterState } from '@/components/filter-panel'
import { Loader2, LocateFixed, Minus, Plus, X } from 'lucide-react'
import { eventPath } from '@/lib/seo'
import { CATEGORIES, knownCategories, selectedSubTags } from '@/lib/categories'
import { cityDef } from '@/lib/cities'
import { formatPrice, sydneyNow } from '@/lib/board'
import { boardClockLine } from '@/lib/listing-window'
import { displayTitle } from '@/lib/display-public'
import { createBasemap, onBasemapReady, preloadBasemap } from '@/lib/map-basemap'
import { destroyLeafletMap, detachBasemap, mapIsLive } from '@/lib/leaflet-map'
import { categoryPinHtml, CATEGORY_PIN_ANCHOR, CATEGORY_PIN_SIZE, MAP_ATTRIBUTION, MAP_MAX_ZOOM } from '@/lib/map-style'
import { popupTierChip, tierDef } from '@/lib/tiers'
import { hasCoarsePointer, mapGestureOptions } from '@/lib/map-gestures'
import { loadLeaflet } from '@/lib/load-leaflet'
import { areaJumpTarget, locateStateAfterError, locateStateAfterInvalidation, shouldAutoLocate, type LocateState } from '@/lib/map-near-me'
import { searchEmptyKind, searchEmptyMessage, searchFitDue, searchPinPoints, searchScopeLabel, type SearchFitArm } from '@/lib/map-search'
import { boardWindowRows, dropAdjustedPinCounts, pinCounts, type MapWindowScope } from '@/lib/count-truth'
import { isPaidListing } from '@/lib/quality'
import { armReconnect, createReconnectRetry, readJson } from '@/lib/client-fetch'
import { isBareNetworkFault } from '@/lib/network-fault'
import { ReachBeacon } from '@/components/reach-beacon'
import { MapCredit } from '@/components/map-credit'
import { VibePeepMascot } from '@/components/vibepeep-mascot'
import { eventPictureSrc, type PlaceholderSlot } from '@/lib/placeholders'
import { variantUrl, type ClientImage, type VariantKind } from '@/lib/images/spec'
import { displaySourceUrl } from '@/lib/images/source-url-client'
import { declaredPhotoIsLowQuality, storedPhotoIsLowQuality } from '@/lib/images/listing-photo'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import 'leaflet.markercluster/dist/MarkerCluster.Default.css'

interface MapViewProps {
  filters: FilterState
  searchQuery: string
  city?: string
  /** Fill the parent (Saved's full panel, with the chips row). Without it
   * the map is an embedded panel in page flow (Discover's map mode). Both
   * get the in-map count and zoom overlays. */
  bleed?: boolean
  /** Category chips. They sit in the map column, never over the list. */
  chips?: ReactNode
  /** When set, the map draws these records instead of fetching. Same pin, popup and cluster behaviour. */
  eventsOverride?: any[]
  /** Locked surfaces whose override set is pins-only (Saved passes its
   *  located subset, Local its located listings) pass the scope's real
   *  counts, computed from the full set the board is showing — otherwise
   *  the chip would claim every event in scope has a location. */
  countsOverride?: { pinned: number; total: number; unpinned: number }
  /** The board's time-of-day window for today, when one is in force
   * (Discover passes it via lib/count-truth's mapWindowScope). The
   * map opens on the List's windowed scope — its pins and its chip
   * state the List's total (P1-002) — and the whole day is one tap
   * away under the map ("Show the whole day"), which widens the pins
   * back to the span and states the span's total instead (audit v3
   * C2's labelled wider scope, now the visitor's choice rather than
   * the default). */
  boardWindow?: (MapWindowScope & { day: string; today: string }) | null
  /** The ids the List's first-screenful rail exclusion dropped from
   * its rendered groups (P1-002, reported by EventList through the
   * board's parent). Every scope the chip states leaves the same
   * rows out — the applied window scope and the whole-day span scope
   * alike (fix round 2) — so the chip's total is the List's rendered
   * count in every board state, not the scope's full set. The
   * adjustment is membership-based (lib/count-truth's
   * dropAdjustedPinCounts), so an id that is not in the scope's own
   * gathered set subtracts nothing. */
  dropIds?: string[]
  /** The board's ended basis (audit v3 B02b): false when the visitor
   * has the List's "Show ended" toggle on. The chip then states the
   * feed's ended-shown counts (mapCountsWithEnded) and an applied
   * window counts its rows on the same basis, so the Map states the
   * List's total for the same state. Defaults to the board's
   * hide-ended default, which is every other surface's behaviour. */
  hideEnded?: boolean
  focusId?: string | null
  onSelect?: (id: string) => void
  countNoun?: string
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))

function pictureSrc(e: { imageUrl?: string | null; imageAsset?: ClientImage | null; category?: string | null; section?: string | null; subTags?: string[] | null; imageWidth?: number | null; imageHeight?: number | null }, slot: PlaceholderSlot) {
  // A record that carries its Local section (Local board listings) shows
  // the section's holding scene in the popup, as its board card does;
  // every other record resolves from its category as before.
  const category = e.section ?? e.category
  if (declaredPhotoIsLowQuality(e.imageUrl) || storedPhotoIsLowQuality(e.imageWidth, e.imageHeight)) return eventPictureSrc(null, category, slot, e.subTags)
  const kind: VariantKind = slot === 'marker' || slot === 'square' ? 'square' : 'card'
  const m = e.imageAsset?.variants
  const widths = m?.sizes?.[kind]
  if (m && widths?.length) return variantUrl(m, kind, slot === 'marker' ? widths[0] : widths[widths.length - 1], 'webp')
  const sized = displaySourceUrl(e.imageUrl, slot === 'marker' ? 96 : slot === 'popup' ? 480 : 640)
  return sized || eventPictureSrc(e.imageUrl, category, slot, e.subTags)
}

function holdingPicture(e: { imageUrl?: string | null; imageAsset?: ClientImage | null; imageWidth?: number | null; imageHeight?: number | null }, slot: PlaceholderSlot) {
  const kind: VariantKind = slot === 'marker' || slot === 'square' ? 'square' : 'card'
  const widths = e.imageAsset?.variants?.sizes?.[kind]
  if (declaredPhotoIsLowQuality(e.imageUrl) || storedPhotoIsLowQuality(e.imageWidth, e.imageHeight)) return true
  if (widths?.length) return false
  return !(e.imageUrl && /^https?:\/\//i.test(e.imageUrl))
}

/**
 * The popup is a Leaflet HTML string, so it cannot mount the React
 * EventImage — it emits the same .vp-photo markup instead (the melt CSS
 * is global): the photo whole and centred in its ratio box, the gap
 * filled by the edge melt. Without stored dimensions there is no ratio
 * to melt against, so the photo falls back to a plain contained <img>
 * (whole, never cropped) on the photo surface colour.
 */
function popupPhotoHtml(e: any, src: string): string {
  const w = Number(e?.imageWidth)
  const h = Number(e?.imageHeight)
  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) {
    return `<img class="se-pop-img" src="${esc(src)}" alt="" />`
  }
  const copies = (['top', 'bottom', 'left', 'right'] as const)
    .flatMap((side) => (['deep', 'soft'] as const).map((depth) => `<span class="vp-melt-img vp-melt-${side} vp-melt-${depth}"><span class="vp-melt-core"><img class="vp-melt-main" src="${esc(src)}" alt=""><img class="vp-melt-twin" src="${esc(src)}" alt=""></span></span>`))
    .join('')
  return `<div class="se-pop-photo"><span class="vp-photo has-ratio" style="--vp-ratio:${(w / h).toFixed(4)}"><span class="vp-photo-melt">${copies}</span><span class="vp-photo-fit"><img class="vp-photo-feather se-pop-fit" src="${esc(src)}" alt=""></span></span></div>`
}

function popupHtml(e: any, tier?: string) {
  // Records that carry their own detail link (Local listings, and saved
  // Local listings on Saved) must land there — their page is not the
  // /events/ page eventPath builds. Board and featured records carry no
  // href, so they keep the eventPath fallback unchanged.
  const detailHref = typeof e?.href === 'string' && e.href ? e.href : eventPath({ id: String(e?.id ?? ''), title: e?.title })
  const date = new Date(e?.date).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
  const clock = boardClockLine(e)
  const p = formatPrice(e?.isFree, e?.price, e?.priceMin, e?.priceMax)
  const img = pictureSrc(e, 'popup')
  const photo = holdingPicture(e, 'popup') ? `<img class="se-pop-hold" src="${esc(img)}" alt="" />` : popupPhotoHtml(e, img)
  // The name is a link to the same details destination as the Details
  // link below (owner, 2026-12-01). A record with no title keeps the
  // plain heading div — an empty anchor would be a focusable link with
  // no accessible name.
  const title = displayTitle(String(e?.title ?? ''))
  const titleHtml = title.trim()
    ? `<a class="se-pop-title" data-event-peek="1" href="${esc(detailHref)}">${esc(title)}</a>`
    : `<div class="se-pop-title">${esc(title)}</div>`
  // The chip text and colour come from lib/tiers' popupTierChip: a
  // known tier shows its name, and anything else — a short boost
  // (Evening / Day pass) or an unrecognised key — reads "Sponsored"
  // in the neutral Boost silver instead of printing the raw
  // inventory key (owner, 2026-12-02).
  const chip = tier ? popupTierChip(tier) : null
  const tierName = chip?.name ?? ''
  const tierClass = chip?.className ?? ''
  return `<div class="se-pop">${tier ? `<span class="se-pop-tier ${tierClass}">${esc(tierName)}</span>` : ''}
    ${photo}
    ${titleHtml}
    <div class="se-pop-meta">${esc(date)}${clock ? ` · ${esc(clock)}` : ''}<br/>${esc(e?.venueName)}</div>
    <div class="se-pop-row"><span class="se-pop-price ${p.kind === 'free' ? 'free' : ''}">${esc(p.prefix ? `${p.prefix} ` : '')}${esc(p.value)}</span>
    <a data-event-peek="1" href="${esc(detailHref)}">Details →</a></div></div>`
}

function markerIcon(L: any, e: { category?: string | null }, color: string, tier?: string) {
  // Every pin is the category tile itself (lib/map-style): a 30px
  // tinted rounded square carrying the category glyph, centred on the
  // event's true position. A promoted pin is the same tile with a 3px
  // ring in its tier colour — Boost silver-grey, Spotlight bronze,
  // Headliner gold with the gold halo (owner's Option 1, 2026-12-01).
  // The ring colour comes from the tier definition in lib/tiers, so
  // the map never carries a second copy of it. Tier keys are the DB
  // keys from lib/tiers; an unrecognised tier string is not a
  // promotion this map knows and renders as a plain tile.
  const def = tier ? tierDef(tier) : undefined
  return L.divIcon({
    className: 'se-marker-wrap',
    html: categoryPinHtml(e?.category, color, def ? { color: def.color, halo: tier === 'GOLD' } : undefined),
    iconSize: [CATEGORY_PIN_SIZE, CATEGORY_PIN_SIZE],
    iconAnchor: CATEGORY_PIN_ANCHOR,
  })
}

const LOC_KEY = 'outza-location-v1' // 'granted' | 'declined' (consent only, coordinates are never stored)
const CLUSTER_HINT_KEY = 'vp-map-cluster-hint-seen' // '1' once the one-time cluster hint has been shown (audit v3 N15a)
type LocState = LocateState

export function MapView({ filters, searchQuery, city = '', bleed = false, chips = null, eventsOverride, countsOverride, boardWindow = null, dropIds, hideEnded = true, focusId = null, onSelect, countNoun = 'events' }: MapViewProps) {
  const router = useRouter()
  const mapRef = useRef<HTMLDivElement>(null)
  const mapInstanceRef = useRef<any>(null)
  const tileRef = useRef<any>(null)
  const markersRef = useRef<any>(null)
  const markerById = useRef<Map<string, any>>(new Map())
  const goldRef = useRef<any>(null)
  const [fetchedEvents, setEvents] = useState<any[]>([])
  // The board's time-of-day window, applied from the start
  // (audit v3 C2, scope default flipped by P1-002): the held set
  // narrows to boardWindowRows — the exact rows the List's windowed
  // headline counts — less the List's first-screenful rail drop, so
  // the pins and the chip state the List's rendered total. The
  // visitor can widen to the whole-day scope with the control under
  // the map, which restates the span's total and labels the change
  // (see below).
  const [windowApplied, setWindowApplied] = useState(true)
  useEffect(() => { setWindowApplied(true) }, [boardWindow?.window, boardWindow?.day, searchQuery, city, filters.category, filters.categories?.join(','), filters.subTags?.join(','), filters.suburb, filters.isFree, filters.isLGBTI, filters.dateFrom, filters.dateTo])
  const [featured, setFeatured] = useState<any[]>([])
  // The count chip's scope numbers from the events feed itself (audit
  // v2 H8): the feed computes them over the query's full set, so they
  // describe the board's scope — never the rows this page happens to
  // hold, and never the map's current frame. Null when the feed did
  // not gather the whole set (or has not answered yet); the chip then
  // degrades to a held-pins-only claim instead of borrowing them.
  const [scopeCounts, setScopeCounts] = useState<{ pinned: number; total: number; unpinned: number } | null>(null)
  // The same scope counts on the ended-shown basis, from the same
  // feed response (audit v3 B02b): the chip states these instead
  // when the board's "Show ended" toggle is on, so its total is the
  // List's total for that state.
  const [scopeCountsWithEnded, setScopeCountsWithEnded] = useState<{ pinned: number; total: number; unpinned: number } | null>(null)
  // Whether the held set actually is the whole certified scope: the
  // chip's scope wording is only earned when the page load gathered
  // every row the feed counted (see fetchEvents).
  const [scopeComplete, setScopeComplete] = useState(false)
  const [loading, setLoading] = useState(true)
  const [offline, setOffline] = useState(false)
  const [ready, setReady] = useState(false)
  const [basemapReady, setBasemapReady] = useState(false)
  const youRef = useRef<any>(null)
  const Lref = useRef<any>(null)
  const fetchSeq = useRef(0)
  // Incremented whenever a locate starts and whenever the visitor jumps
  // elsewhere (city change, area selection): a geolocation answer that
  // arrives after either is stale and must not re-centre the map or switch
  // Near me back on over the new city/area. The jumps settle the locate
  // state themselves (locateStateAfterInvalidation), so a stale callback
  // can simply drop its answer — 'locating' never outlives the locate
  // that set it.
  const locateGenRef = useRef(0)
  // The framing the map owes the current search (lib/map-search): armed
  // when an applied query changes, discharged once its fetch lands and
  // the results are framed — once per query, never on the visitor's own
  // panning, and cancelled by any jump that moves the locate generation.
  const searchFitRef = useRef<SearchFitArm | null>(null)
  const prevSearchQueryRef = useRef(searchQuery)
  const [loc, setLoc] = useState<LocState>('idle')
  // The one-time cluster hint (audit v3 N15a): cluster blobs are bare
  // numbers, so the first time this device sees the map a chip says
  // what tapping one does. It follows the codebase's one-time-hint
  // persistence pattern (components/verify-email-banner): a
  // localStorage 'vp-…' key holding '1', read in an effect behind
  // try/catch. The key is written the moment the chip shows, so it is
  // shown exactly once per device — dismissing it, or simply having
  // seen it, retires it for good.
  const [clusterHint, setClusterHint] = useState(false)
  useEffect(() => {
    if (!ready) return
    let seen = false
    try { seen = localStorage.getItem(CLUSTER_HINT_KEY) === '1' } catch { seen = false }
    if (seen) return
    try { localStorage.setItem(CLUSTER_HINT_KEY, '1') } catch {}
    setClusterHint(true)
  }, [ready])
  // The visitor's own position. Session-only state: coordinates are
  // never persisted or sent anywhere (see lib/map-near-me).
  const [userPos, setUserPos] = useState<{ lat: number; lng: number } | null>(null)
  const nearMe = loc === 'found' && !!userPos
  const [box, setBox] = useState<{ south: number; north: number; west: number; east: number } | null>(null)
  const { resolvedTheme } = useTheme()
  const dark = resolvedTheme !== 'light'
  const locked = Array.isArray(eventsOverride)
  const windowRows = useMemo(
    () => {
      if (!(boardWindow && windowApplied && !locked)) return null
      const rows = boardWindowRows(fetchedEvents, { window: boardWindow.window, day: boardWindow.day, today: boardWindow.today, nowMinutes: sydneyNow().minutes, hideEnded })
      // The List's rendered set leaves its first-screenful rail drop
      // out; the applied scope states that same set (P1-002).
      return dropIds?.length ? rows.filter((row) => !dropIds.includes(row.id)) : rows
    },
    [boardWindow, windowApplied, locked, fetchedEvents, hideEnded, dropIds],
  )
  // The span scope's rows on the same basis: the List's rail drop is
  // out of the span's pins too, not just the windowed scope's — the
  // drop is a fact about the board's rendered set, and a scope that
  // kept the dropped pins would state (and draw) rows the headline
  // excludes (P1-002 fix round 2). Locked surfaces pass no dropIds,
  // so their override sets pass through untouched.
  const spanRows = useMemo(
    () => (dropIds?.length ? fetchedEvents.filter((row) => !dropIds.includes(row.id)) : fetchedEvents),
    [fetchedEvents, dropIds],
  )
  const events = windowRows ?? spanRows
  const windowCounts = windowRows ? pinCounts(windowRows) : null
  const onSelectRef = useRef(onSelect)
  onSelectRef.current = onSelect

  useEffect(() => {
    const openPeek = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.('a[data-event-peek]')
      if (!(link instanceof HTMLAnchorElement)) return
      const href = link.getAttribute('href')
      if (!href) return
      event.preventDefault()
      router.push(href, { scroll: false })
    }
    document.addEventListener('click', openPeek)
    return () => document.removeEventListener('click', openPeek)
  }, [router])

  const categoryKey = knownCategories(filters.categories?.length ? filters.categories : filters.category ? [filters.category] : []).join('\u0000')
  const selectedTags = selectedSubTags(filters)
  const subTagsKey = selectedTags.join(',')
  const fetchEvents = useCallback(async () => {
    const seq = ++fetchSeq.current
    try {
      setLoading(true)
      const params = new URLSearchParams()
      params.set('limit', '300')
      if (city) params.set('city', city)
      if (searchQuery) params.set('search', searchQuery)
      const cats = categoryKey ? categoryKey.split('\u0000') : []
      if (cats.length === 1) params.set('category', cats[0])
      else if (cats.length > 1) params.set('categories', cats.join(','))
      if (selectedTags.length) params.set('subTags', selectedTags.join(','))
      // While Near me is on the suburb clause stays out of the map's
      // fetch — the visitor is looking at where they stand, not the
      // selected suburb. The shared filter state is untouched —
      // selecting an area turns Near me off (below).
      if (filters.suburb && !nearMe) params.set('suburb', filters.suburb)
      if (filters.isFree) params.set('isFree', 'true')
      if (filters.isLGBTI) params.set('isLGBTI', 'true')
      if (filters.dateFrom) params.set('dateFrom', filters.dateFrom)
      if (filters.dateTo) params.set('dateTo', filters.dateTo)
      type EventsBody = { events?: { id?: string; price?: string | null; priceMin?: number | null }[]; total?: number; totalPages?: number; mapCounts?: { pinned: number; total: number; unpinned: number } | null; mapCountsWithEnded?: { pinned: number; total: number; unpinned: number } | null }
      const featuredPromise = readJson<{ items?: unknown[] }>(`/api/featured${city ? `?city=${encodeURIComponent(city)}` : ''}`)
      const first = await readJson<EventsBody>(`/api/events?${params.toString()}`)
      const featuredResult = await featuredPromise
      if (seq !== fetchSeq.current) return
      if ((!first.ok && first.reason === 'abort') || (!featuredResult.ok && featuredResult.reason === 'abort')) return
      if ((!first.ok && first.reason === 'network') || (!featuredResult.ok && featuredResult.reason === 'network')) {
        setOffline(true)
        return
      }
      if (!first.ok) {
        console.error('Failed to fetch events for map:', first.status)
        return
      }
      // The map holds the board's whole scope, not its first page: the
      // list loads every page of the board so its stated count matches
      // its cards, and the chip's pinned count is only true of this map
      // if the same is done here (H8) — otherwise the pins counted past
      // page 1 are never held, never drawn, and no pan or zoom can
      // reveal them. When the feed certifies the scope (mapCounts
      // present, which is exactly when its totalPages is the real page
      // count), pages follow page 1 in order to the end of the set,
      // under a high safety ceiling; the load then proves itself
      // complete against the body's own total, and only a complete
      // load earns the scope wording (see scopeCertified below) — a
      // load that ends short degrades the chip instead of claiming
      // pins it doesn't hold. When the feed cannot certify the scope
      // its totalPages only claims the pages known to exist, so page 1
      // alone is held, as before. State is replaced only once the load
      // finishes, so a failed later page keeps the previous query's
      // consistent events/counts pair on screen.
      const PAGE_CEILING = 40
      const certified = first.data.mapCounts != null
      const totalPages = certified ? Math.max(1, Math.min(first.data.totalPages ?? 1, PAGE_CEILING)) : 1
      const gathered = [...(first.data.events ?? [])]
      let failed = false
      for (let pageNum = 2; pageNum <= totalPages; pageNum++) {
        params.set('page', String(pageNum))
        const more = await readJson<EventsBody>(`/api/events?${params.toString()}`)
        if (seq !== fetchSeq.current) return
        if (!more.ok) {
          if (more.reason === 'network') setOffline(true)
          else if (more.reason !== 'abort') console.error('Failed to fetch events for map:', more.status)
          failed = true
          break
        }
        const rows = more.data.events ?? []
        gathered.push(...rows)
        if (rows.length === 0) break
      }
      if (failed) return
      // Pages are separate cached gathers, so a set that shifts
      // mid-load can hand back an overlapping page: dedupe by id so
      // the held set never carries a row twice, and judge completeness
      // on distinct ids — a page count alone proves nothing about
      // which rows are held, and a duplicate would otherwise mask a
      // missing row behind an equal length.
      const deduped = [...new Map(gathered.map((row) => [row.id, row])).values()]
      const list = deduped.filter((ev) => !filters.isFree || !isPaidListing(ev))
      setEvents(list)
      setScopeCounts(first.data.mapCounts ?? null)
      setScopeCountsWithEnded(first.data.mapCountsWithEnded ?? null)
      // Complete only when the distinct held rows are exactly the
      // scope the feed counted: a short load is missing counted pins,
      // and an over-long or duplicate-padded one means the set shifted
      // under the load. Either way the chip must not claim the scope
      // — it degrades to the held-pins wording.
      setScopeComplete(deduped.length === (first.data.total ?? -1))
      if (featuredResult.ok) setFeatured(featuredResult.data.items ?? [])
      setOffline(false)
    } catch (err) {
      if (!isBareNetworkFault(err)) console.error('Failed to fetch events for map:', err)
      else setOffline(true)
    } finally {
      if (seq === fetchSeq.current) setLoading(false)
    }
  }, [searchQuery, city, categoryKey, subTagsKey, filters.suburb, filters.isFree, filters.isLGBTI, filters.dateFrom, filters.dateTo, nearMe])

  // Arm the one-off search framing when the applied (debounced) query
  // changes; clearing the query disarms it, so clearing never frames.
  useEffect(() => {
    if (prevSearchQueryRef.current === searchQuery) return
    prevSearchQueryRef.current = searchQuery
    searchFitRef.current = searchQuery
      ? { query: searchQuery, gen: locateGenRef.current, before: events }
      : null
  }, [searchQuery, events])

  useEffect(() => { if (!locked) fetchEvents() }, [fetchEvents, locked])

  useEffect(() => {
    if (!offline || locked) return
    const retry = createReconnectRetry()
    armReconnect(retry, () => { void fetchEvents() })
    return () => retry.stop()
  }, [offline, locked, fetchEvents])

  useEffect(() => {
    if (!locked) return
    setEvents(eventsOverride ?? [])
    setFeatured([])
    setLoading(false)
  }, [locked, eventsOverride])

  // Create the map once Leaflet has loaded
  useEffect(() => {
    // Start the basemap plugin chunk downloading now so it loads in
    // parallel with Leaflet and the events fetch, not after them.
    preloadBasemap()
    let cancelled = false
    // Hybrid devices can switch their primary pointer after load (dock,
    // flip, attach a mouse): follow later switches so dragging always
    // matches the pointer currently in charge.
    const coarseQuery = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)')
      : null
    const onCoarseChange = (event: MediaQueryListEvent) => {
      const map = mapInstanceRef.current
      if (!map) return
      if (event.matches) map.dragging.disable()
      else map.dragging.enable()
    }
    coarseQuery?.addEventListener('change', onCoarseChange)
    ;(async () => {
      const Leaflet = await loadLeaflet()
      if (cancelled || !mapRef.current || mapInstanceRef.current) return
      Lref.current = Leaflet
      const map = Leaflet.map(mapRef.current, { zoomControl: false, maxZoom: MAP_MAX_ZOOM, ...mapGestureOptions(hasCoarsePointer()) }).setView([-33.8688, 151.2093], 12)
      // Inside the map: pins, clusters, popups, the Near Me button and
      // the count and +/− zoom overlays (the zoom buttons are React
      // overlays, never Leaflet controls — page scroll over the map
      // never zooms it, the Local map's rule, so zooming is the buttons,
      // pinch and double-tap). The attribution prints below the map as
      // MapCredit. The Leaflet attribution control still receives the
      // line; CSS keeps it out of the tiles.
      map.attributionControl?.addAttribution(MAP_ATTRIBUTION)
      mapInstanceRef.current = map
      setReady(true)
    })()
    return () => {
      cancelled = true
      coarseQuery?.removeEventListener('change', onCoarseChange)
      destroyLeafletMap(mapInstanceRef.current)
      mapInstanceRef.current = null
    }
  }, [])

  useEffect(() => {
    const map = mapInstanceRef.current
    const L = Lref.current
    if (!ready || !map || !L) return
    let cancelled = false
    let offReady: (() => void) | undefined
    let fallback: number | undefined
    ;(async () => {
      try {
        const layer = await createBasemap(L, dark)
        if (cancelled || !mapIsLive(map)) return
        if (tileRef.current) map.removeLayer(tileRef.current)
        tileRef.current = layer.addTo(map)
        const paint = () => {
          if (cancelled) return
          if (fallback !== undefined) window.clearTimeout(fallback)
          setBasemapReady(true)
        }
        // The layer never fires a Leaflet 'load' event (see onBasemapReady),
        // so readiness comes from the GL map itself. The fallback timer is
        // armed first, so even a subscription failure cannot trap the loader.
        fallback = window.setTimeout(paint, 2500)
        offReady = onBasemapReady(layer, paint)
      } catch (err) {
        if (!isBareNetworkFault(err)) console.error('Map style failed to load:', err)
      }
    })()
    return () => {
      cancelled = true
      offReady?.()
      if (fallback !== undefined) window.clearTimeout(fallback)
      detachBasemap(mapInstanceRef.current, tileRef.current)
      tileRef.current = null
    }
  }, [ready, dark])

  // Re-centre when the city changes
  const centredCityRef = useRef(city)
  useEffect(() => {
    const map = mapInstanceRef.current
    if (!ready || !map) return
    if (locked) return
    // Picking another city is a jump elsewhere: Near me belongs to the
    // place the visitor was standing in, so a real city change turns it
    // off. (The first run after the map is ready is
    // not a change — an auto-locate already in flight must survive it.)
    if (centredCityRef.current !== city) {
      centredCityRef.current = city
      locateGenRef.current++
      setUserPos(null)
      setLoc((cur) => locateStateAfterInvalidation(cur))
    }
    if (city) { const c = cityDef(city); map.setView([c.lat, c.lng], 12) }
    else map.setView([-27.5, 134], 4)
  }, [ready, city, locked])

  // Selecting an area is a jump elsewhere too: it turns Near me off (the
  // suburb clause the board already applies takes over) and, when the
  // value names one of the board's area groups, pans
  // to that group's centre. A plain suburb has no stored centre; its pins
  // are already the only ones fetched, so the view stays put.
  const suburbRef = useRef(filters.suburb)
  useEffect(() => {
    const prev = suburbRef.current
    suburbRef.current = filters.suburb
    if (!filters.suburb || filters.suburb === prev) return
    locateGenRef.current++
    setUserPos(null)
    setLoc((cur) => locateStateAfterInvalidation(cur))
    const map = mapInstanceRef.current
    if (!ready || !map || locked) return
    const target = areaJumpTarget(city, filters.suburb)
    if (target) map.setView([target.lat, target.lng], 12)
  }, [filters.suburb, ready, city, locked])

  useEffect(() => {
    const map = mapInstanceRef.current
    if (!ready || !map) return
    const read = () => {
      if (!mapIsLive(map) || typeof map.getBounds !== 'function') return
      const bounds = map.getBounds()
      setBox({ south: bounds.getSouth(), north: bounds.getNorth(), west: bounds.getWest(), east: bounds.getEast() })
    }
    read()
    map.on('moveend', read)
    return () => map.off('moveend', read)
  }, [ready, city])

  // Zoom to the visitor's own location (only after they've opted in; used in the browser only).
  // The mount auto-locate passes { silent: true }: it runs unprompted, so an
  // error settles back to 'idle' instead of owning a card the visitor never
  // asked for (locateStateAfterError). A tap keeps the honest outcome.
  const locate = useCallback((opts?: { silent?: boolean }) => {
    const silent = opts?.silent === true
    if (typeof navigator === 'undefined' || !navigator.geolocation) { setLoc(locateStateAfterError({ permissionDenied: false, silent })); return }
    const gen = ++locateGenRef.current
    setLoc('locating')
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (gen !== locateGenRef.current) return
        // Settle the locate state before the map work: the returns below
        // (no map instance, Leaflet not in hand) must not strand the
        // button in 'locating'. The browser answered and the position is
        // held, so the locate is 'found' whatever happens to the marker.
        try { localStorage.setItem(LOC_KEY, 'granted') } catch {}
        setUserPos({ lat: pos.coords.latitude, lng: pos.coords.longitude })
        setLoc('found')
        const map = mapInstanceRef.current
        if (!map) return
        const ll: [number, number] = [pos.coords.latitude, pos.coords.longitude]
        if (youRef.current) map.removeLayer(youRef.current)
        const L = Lref.current
        if (!L) return
        youRef.current = L.marker(ll, {
          icon: L.divIcon({ className: 'se-you-wrap', html: '<div style="width:18px;height:18px;border-radius:9999px;background:#3b82f6;border:3px solid #fff;box-shadow:0 0 0 6px rgba(59,130,246,.25)"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
          zIndexOffset: 2000, keyboard: false,
        }).bindTooltip('You are here').addTo(map)
        map.setView(ll, 14)
      },
      (err) => {
        // Logged before the generation guard, so a refusal stays capturable
        // even when a jump has already superseded this locate: the code and
        // message are the only way to see why the browser refused.
        console.error('[near-me] geolocation error', err.code, err.message)
        if (gen !== locateGenRef.current) return
        setUserPos(null)
        const denied = err.code === err.PERMISSION_DENIED
        // Only a tapped denial is recorded as consent: a silent
        // (unprompted) refusal persists nothing, so a transient browser
        // 'no' during the mount check is never stored as the visitor
        // having declined.
        if (denied && !silent) { try { localStorage.setItem(LOC_KEY, 'declined') } catch {} }
        setLoc(locateStateAfterError({ permissionDenied: denied, silent }))
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    )
  }, [])

  // The "You are here" dot belongs to Near me: whenever the held position
  // is dropped — an area/suburb jump, a city change, a failed re-locate —
  // the marker goes too, so the map never keeps showing the visitor's dot
  // while Near me is off.
  useEffect(() => {
    if (userPos) return
    const map = mapInstanceRef.current
    if (map && youRef.current) {
      map.removeLayer(youRef.current)
      youRef.current = null
    }
  }, [userPos])

  // On mount, centre on the visitor when location is already granted — the
  // Permissions API where it can be read, else the stored consent from a
  // previous Near Me success (see shouldAutoLocate). Otherwise the map opens
  // on the board's selected area as usual and the Near Me button offers to
  // enable location; the map never waits on a permission answer to render,
  // and no in-app prompt pops up on its own.
  useEffect(() => {
    if (!ready) return
    let cancelled = false
    ;(async () => {
      let stored: string | null = null
      try { stored = localStorage.getItem(LOC_KEY) } catch {}
      let permission: 'granted' | 'denied' | 'prompt' | null = null
      try {
        const status = await navigator.permissions?.query({ name: 'geolocation' as PermissionName })
        if (status) permission = status.state
      } catch { /* the Permissions API cannot answer here; the stored consent decides */ }
      if (cancelled) return
      if (shouldAutoLocate({ storedConsent: stored, permission })) locate({ silent: true })
    })()
    return () => { cancelled = true }
  }, [ready, locate])

  // Re-centre on the visitor's own position (the Near Me button while Near
  // me is on). Uses the position already held — no fresh permission request.
  const recentre = useCallback(() => {
    const map = mapInstanceRef.current
    if (!map || !userPos) return
    const zoom = typeof map.getZoom === 'function' ? map.getZoom() : 14
    map.setView([userPos.lat, userPos.lng], Math.max(zoom, 14))
  }, [userPos])

  useEffect(() => {
    const map = mapInstanceRef.current
    const L = Lref.current
    if (!ready || !map || !L) return
    if (markersRef.current) map.removeLayer(markersRef.current)
    if (goldRef.current) map.removeLayer(goldRef.current)

    const tierById = new Map<string, string>(featured.map((f: any) => [f.id, f.tier]))
    markerById.current = new Map()
    const mcg = L.markerClusterGroup
      ? L.markerClusterGroup({
          showCoverageOnHover: false,
          spiderfyOnMaxZoom: true,
          zoomToBoundsOnClick: true,
          disableClusteringAtZoom: 17,
          maxClusterRadius: (zoom: number) => (zoom >= 15 ? 48 : zoom >= 13 ? 64 : 84),
          spiderfyDistanceMultiplier: 2,
          iconCreateFunction: (cl: any) => L.divIcon({
            className: 'se-cluster-wrap',
            html: `<div class="se-cluster">${cl.getChildCount()}</div>`,
            iconSize: [40, 40],
            iconAnchor: [20, 20],
          }),
        })
      : L.layerGroup()

    const addMarker = (e: any, tier?: string) => {
      if (!e?.latitude || !e?.longitude) return
      const color = CATEGORIES.find((c) => c.name === e?.category)?.color ?? '#FF7A35'
      const m = L.marker([e.latitude, e.longitude], {
        icon: markerIcon(L, e, color, tier),
        title: e?.title,
        zIndexOffset: tier === 'GOLD' ? 1000 : tier === 'BRONZE' ? 500 : 0,
      }).bindPopup(popupHtml(e, tier), { className: 'se-popup', maxWidth: 280 })
      m.on('click', () => onSelectRef.current?.(e.id))
      markerById.current.set(e.id, m)
      mcg.addLayer(m)
    }

    for (const e of events) {
      const tier = e.promoTier ?? tierById.get(e.id)
      if (tier === 'GOLD' && !locked) continue
      addMarker(e, tier)
    }
    // GOLD featured pins arrive as their own set, drawn alongside the
    // fetched events.
    const goldFeatured = featured.filter((f: any) => f.tier === 'GOLD')
    for (const f of goldFeatured) addMarker(f, 'GOLD')
    map.addLayer(mcg)
    markersRef.current = mcg
    goldRef.current = null
    if (locked && typeof mcg.getBounds === 'function') {
      const bounds = mcg.getBounds()
      if (bounds?.isValid?.()) map.fitBounds(bounds.pad(0.25), { maxZoom: 14, animate: false })
    }
  }, [events, featured, ready, locked])

  const displayPoints = useMemo(() => searchPinPoints(events), [events])

  // Frame a pin set the way locked mode frames its pins: the whole set in
  // view with a margin, the zoom capped so a single match doesn't slam to
  // street level. A single point (or several on one spot) has a zero-size
  // bounds; the cap is what it zooms to.
  const fitToPoints = useCallback((points: readonly { lat: number; lng: number }[]) => {
    const map = mapInstanceRef.current
    const L = Lref.current
    if (!map || !L || !points.length) return
    const bounds = L.latLngBounds(points.map((p) => [p.lat, p.lng]))
    if (bounds?.isValid?.()) map.fitBounds(bounds.pad(0.25), { maxZoom: 14, animate: false })
  }, [])

  // Frame a search's results once, when the fetch for an applied query
  // lands (lib/map-search): a search only replaces the pin set wherever
  // it happens to sit, so without this its matches can all land outside
  // the frame and the map reads as if the search did nothing.
  useEffect(() => {
    const arm = searchFitRef.current
    if (!arm) return
    if (arm.query !== searchQuery || arm.gen !== locateGenRef.current) { searchFitRef.current = null; return }
    if (!ready) return
    if (!searchFitDue(arm, { query: searchQuery, gen: locateGenRef.current, loading, locked, events })) return
    searchFitRef.current = null
    fitToPoints(displayPoints)
  }, [displayPoints, events, loading, ready, searchQuery, locked, fitToPoints])

  const inView = (e: any) => {
    if (e?.latitude == null || e?.longitude == null) return false
    if (!box) return true
    return e.latitude >= box.south && e.latitude <= box.north && e.longitude >= box.west && e.longitude <= box.east
  }
  const visiblePins = events.filter(inView)
  const count = visiblePins.length
  // The chip's three numbers (audit v2 H8): pinned / board total /
  // without a location, all from the one scope the map was fetched
  // for — the feed's own full-set counts when it provides them, a
  // locked surface's countsOverride when it passes one (its override
  // set is pins-only, so deriving from the held set there would claim
  // nothing lacks a location). When the feed could not certify the
  // scope (mapCounts null — a truncated scan), or the page load ended
  // short of the certified scope's total, the claim degrades with the
  // data: the chip falls back to the held-pins-only wording rather
  // than present a held page's numbers as the scope's totals.
  // Panning and zooming never change any of them: the in-view count
  // above survives only as an internal input to the empty-state logic
  // below and is not displayed anywhere.
  // The scope counts on the board's current ended basis (audit v3
  // B02b): with "Show ended" on, the feed's ended-shown counts state
  // the chip — the same total the List states for that state. The
  // ended-hidden counts are the fallback only when the feed did not
  // provide the second basis (an older cached feed response).
  const feedScopeCounts = hideEnded ? scopeCounts : scopeCountsWithEnded ?? scopeCounts
  // The feed's certified span counts still include the List's
  // first-screenful rail drop, which the headline excludes in every
  // board state — so the span scope the chip states (and the
  // whole-day line under the map) is those counts with the drop
  // taken out, membership-exactly against the gathered set the feed
  // counted (P1-002 fix round 2). With no drop reported — every
  // locked surface, and any board whose drop has been retired by a
  // filter change — the feed's counts stand as certified.
  const statedScopeCounts = useMemo(
    () => {
      if (!feedScopeCounts || locked || !dropIds?.length) return feedScopeCounts
      const now = sydneyNow()
      return dropAdjustedPinCounts(feedScopeCounts, fetchedEvents, dropIds, { dateFrom: filters.dateFrom ?? '', dateTo: filters.dateTo ?? '' }, now.date, now.minutes, hideEnded)
    },
    [feedScopeCounts, locked, dropIds, fetchedEvents, filters.dateFrom, filters.dateTo, hideEnded],
  )
  const heldCounts = (() => {
    let pinned = 0
    for (const e of events) if (e?.latitude != null && e?.longitude != null) pinned++
    return { pinned, total: events.length, unpinned: events.length - pinned }
  })()
  const chipCounts = windowCounts ?? countsOverride ?? (locked ? heldCounts : statedScopeCounts ?? heldCounts)
  // Certification comes only from a counts source that describes the
  // whole scope: a locked surface's override, or the feed's counts
  // paired with a load that gathered every counted row. A locked
  // mount WITHOUT an override deliberately does not certify — its
  // override set is pins-only, so the scope wording would repeat the
  // degenerate claim this fix removed; it degrades instead.
  const scopeCertified = windowCounts != null || countsOverride != null || (statedScopeCounts != null && scopeComplete)
  // The honest search empty state (lib/map-search): which of the three
  // ways "no pins here" is true, and the line that says exactly that —
  // the day scope the search silently ran in included.
  const emptyKind = searchQuery
    ? searchEmptyKind({ fetchedPins: searchPinPoints(events).length, shownPins: displayPoints.length, inView: count })
    : null
  const emptyMessage = emptyKind
    ? searchEmptyMessage(emptyKind, {
        query: searchQuery,
        cityName: city ? cityDef(city).name : '',
        scope: searchScopeLabel({ from: filters.dateFrom, to: filters.dateTo }, sydneyNow().date),
        shownPins: displayPoints.length,
        countNoun,
      })
    : null
  const focus = (e: any) => {
    const map = mapInstanceRef.current
    if (!map || !e?.latitude || !e?.longitude) return
    map.setView([e.latitude, e.longitude], 15)
    markerById.current.get(e.id)?.openPopup()
  }
  useEffect(() => {
    if (!ready || !focusId) return
    const match = events.find((event) => event.id === focusId)
    if (match) focus(match)
    // Markers are rebuilt in the effect above. Re-open after that paint.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, focusId, events])
  useEffect(() => {
    if (!ready) return
    const map = mapInstanceRef.current
    const id = requestAnimationFrame(() => map?.invalidateSize())
    return () => cancelAnimationFrame(id)
  }, [ready, bleed])
  const zoomBy = (delta: number) => {
    const map = mapInstanceRef.current
    if (map) map.setZoom(map.getZoom() + delta)
  }
  return (
    <div className="w-full">
      <ReachBeacon surface={searchQuery ? 'search' : 'map'} ids={events.map((event) => event.id)} term={searchQuery} />
      <div className={bleed ? 'flex w-full flex-col overflow-hidden rounded-2xl border border-border bg-background' : undefined}>
      <div className={bleed ? 'flex min-h-0 min-w-0 flex-1 flex-col' : 'min-w-0'}>
      {bleed && chips ? (
        <div className="vp-map-chips flex min-w-0 shrink-0 touch-pan-x items-center gap-1.5 overflow-x-auto overscroll-x-contain border-b border-border bg-background px-3 py-2 [scrollbar-width:none] sm:px-4 [&::-webkit-scrollbar]:hidden" role="toolbar" aria-label="When and what">
          {chips}
        </div>
      ) : null}
      <div className={bleed ? 'vp-map-stage vp-map-frame relative w-full' : 'vp-map-stage relative h-[88vh] min-h-[420px] w-full overflow-hidden rounded-2xl border border-border sm:h-[calc(100vh-120px)] sm:min-h-[500px]'}>
      {!basemapReady && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#151a19] text-[#f5f5f2]" role="status">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
          <p className="text-sm font-semibold">Pulling the map into place…</p>
        </div>
      )}
      <div ref={mapRef} className="se-map absolute inset-0 overflow-hidden" />
      {ready && (
        <button
          onClick={nearMe ? recentre : () => locate()}
          disabled={loc === 'locating'}
          aria-pressed={nearMe}
          className={(bleed ? 'vp-map-float absolute right-4 top-4 z-20 inline-flex h-11 w-11 items-center justify-center gap-2 rounded-full bg-white/90 text-sm font-semibold text-neutral-900 shadow-lg backdrop-blur-xl disabled:opacity-60 dark:bg-neutral-900/80 dark:text-white sm:w-auto sm:px-4' : 'vp-map-float absolute right-4 top-4 z-20 inline-flex items-center gap-2 rounded-full bg-white/90 px-4 py-2 text-sm font-semibold text-neutral-900 shadow-lg backdrop-blur-xl hover:bg-white disabled:opacity-60 dark:bg-neutral-900/80 dark:text-white dark:hover:bg-neutral-900') + (nearMe ? ' ring-2 ring-primary' : '')}
          aria-label={nearMe ? 'Re-centre on my location' : 'Zoom to my location'}
        >
          {loc === 'locating' ? <Loader2 className="h-4 w-4 animate-spin text-primary" /> : <LocateFixed className="h-4 w-4 text-primary" />}
          <span className="hidden sm:inline">Near Me</span>
        </button>
      )}
      <p className="vp-map-count absolute left-4 top-4 z-20 inline-flex items-center whitespace-nowrap rounded-full bg-white/90 px-3 py-2 text-caption text-neutral-900 shadow-lg backdrop-blur-xl dark:bg-neutral-900/80 dark:text-white">
        {loading && events.length === 0 ? <span>Loading map…</span> : scopeCertified ? <><span className="font-bold text-primary">{chipCounts.pinned}</span>&nbsp;of {chipCounts.total} mapped</> : <><span className="font-bold text-primary">{heldCounts.pinned}</span>&nbsp;{countNoun} mapped</>}
      </p>
      {ready && clusterHint && (
        <div className="absolute bottom-[7.5rem] left-4 z-20 inline-flex items-center gap-1 rounded-full bg-white/90 py-2 pl-4 pr-2 text-sm text-neutral-900 shadow-lg backdrop-blur-xl dark:bg-neutral-900/80 dark:text-white" role="status">
          <span>Tap a number to zoom into that area</span>
          <button type="button" onClick={() => setClusterHint(false)} aria-label="Dismiss" className="inline-flex h-7 w-7 items-center justify-center rounded-full hover:bg-black/10 dark:hover:bg-white/10">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
      {ready && (
        <div className="absolute bottom-4 right-4 z-20 flex flex-col gap-2" role="group" aria-label="Map zoom">
          <button type="button" onClick={() => zoomBy(1)} aria-label="Zoom in" className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-white/90 text-neutral-900 shadow-lg backdrop-blur-xl hover:bg-white dark:bg-neutral-900/80 dark:text-white dark:hover:bg-neutral-900">
            <Plus className="h-4 w-4" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => zoomBy(-1)} aria-label="Zoom out" className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-white/90 text-neutral-900 shadow-lg backdrop-blur-xl hover:bg-white dark:bg-neutral-900/80 dark:text-white dark:hover:bg-neutral-900">
            <Minus className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}
      </div>
      </div>
      </div>
      {/* Below the map: the notices and the credit, in the page flow
          under it. The count and the zoom buttons live in the map
          itself, as overlays. */}
      <div className="vp-map-below mt-3">
      {boardWindow && !locked && statedScopeCounts != null && scopeComplete && (
        <div className="relative mb-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl bg-card p-3 text-sm text-card-foreground shadow-sm ring-1 ring-border" role="status">
          {windowApplied && windowCounts ? (
            <>
              <span>Showing the list’s ‘{boardWindow.label}’ scope — {windowCounts.total} {windowCounts.total === 1 ? 'event' : 'events'} today.</span>
              <button type="button" onClick={() => setWindowApplied(false)} className="rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground">Show the whole day</button>
            </>
          ) : (
            <>
              <span>{statedScopeCounts.total} {statedScopeCounts.total === 1 ? 'event' : 'events'} today in total — the map shows the whole day and ignores the ‘{boardWindow.label}’ filter.</span>
              <button type="button" onClick={() => setWindowApplied(true)} className="rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground">Apply ‘{boardWindow.label}’</button>
            </>
          )}
        </div>
      )}
      {(loc === 'denied' || loc === 'unavailable') && (
        <div className="relative mb-3 rounded-xl bg-card p-3 pr-9 text-sm text-card-foreground shadow-sm ring-1 ring-border">
          <button onClick={() => setLoc('idle')} className="absolute right-2 top-2 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Dismiss">
            <X className="h-4 w-4" />
          </button>
          {loc === 'denied'
            ? 'No worries. Location access is off, so we\'ll stick to the city view. You can turn it on in your browser settings any time.'
            : 'We couldn\'t pin you down just now. Give Near Me another tap in a moment.'}
        </div>
      )}
      {!loading && offline && count === 0 && (
        <div className="mb-3 rounded-2xl bg-card px-5 py-4 text-center text-card-foreground shadow-sm ring-1 ring-border" role="status">
          <p className="font-display text-lg font-bold">The signal dropped.</p>
          <p className="mt-1 text-sm text-muted-foreground">The map is fine. We just couldn\'t load the pins.</p>
          <button type="button" onClick={() => { void fetchEvents() }} className="mt-3 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">Try again</button>
        </div>
      )}
      {!loading && !offline && count === 0 && (
        <div className="mb-3 rounded-2xl bg-card px-5 py-4 text-center text-card-foreground shadow-sm ring-1 ring-border">
          <VibePeepMascot className="mx-auto mb-2 w-20" alt="" />
          <p className="font-display text-lg font-bold">No pins from up here.</p>
          <p className="mt-1 text-sm text-muted-foreground">{searchQuery ? emptyMessage : 'Nothing with a map pin matches these filters. Try another city or loosen the filters.'}</p>
          {emptyKind === 'out-of-frame' && (
            <button type="button" onClick={() => fitToPoints(displayPoints)} className="mt-3 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground">Zoom to them</button>
          )}
        </div>
      )}
      {!loading && offline && count > 0 && (
        <p className="mb-3 text-sm text-muted-foreground" role="status">Offline — showing the last loaded pins.</p>
      )}
      <MapCredit className="mt-2" />
      </div>
    </div>
  )
}
