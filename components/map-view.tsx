'use client'

import { useEffect, useId, useMemo, useRef, useState, useCallback, type ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { useTheme } from 'next-themes'
import { FilterState } from '@/components/filter-panel'
import { ChevronDown, Loader2, LocateFixed, Minus, Plus, X } from 'lucide-react'
import { eventPath } from '@/lib/seo'
import { CATEGORIES, knownCategories } from '@/lib/categories'
import { cityDef } from '@/lib/cities'
import { formatPrice, sydneyNow } from '@/lib/board'
import { boardClockLine } from '@/lib/listing-window'
import { createBasemap, onBasemapReady, preloadBasemap } from '@/lib/map-basemap'
import { destroyLeafletMap, detachBasemap, mapIsLive } from '@/lib/leaflet-map'
import { MAP_ATTRIBUTION, MAP_MAX_ZOOM } from '@/lib/map-style'
import { hasCoarsePointer, mapGestureOptions } from '@/lib/map-gestures'
import { loadLeaflet } from '@/lib/load-leaflet'
import { areaJumpTarget, locateStateAfterError, locateStateAfterInvalidation, shouldAutoLocate, type LocateState } from '@/lib/map-near-me'
import { searchEmptyKind, searchEmptyMessage, searchFitDue, searchPinPoints, searchScopeLabel, type SearchFitArm } from '@/lib/map-search'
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
  /** Fill the parent. Desktop gets a side list; mobile gets a card strip. */
  bleed?: boolean
  /** Category chips. They sit in the map column, never over the list. */
  chips?: ReactNode
  /** When set, the map draws these records instead of fetching. Same pin, popup and cluster behaviour. */
  eventsOverride?: any[]
  focusId?: string | null
  onSelect?: (id: string) => void
  countNoun?: string
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string))

function pictureSrc(e: { imageUrl?: string | null; imageAsset?: ClientImage | null; category?: string | null; imageWidth?: number | null; imageHeight?: number | null }, slot: PlaceholderSlot) {
  if (declaredPhotoIsLowQuality(e.imageUrl) || storedPhotoIsLowQuality(e.imageWidth, e.imageHeight)) return eventPictureSrc(null, e.category, slot)
  const kind: VariantKind = slot === 'marker' || slot === 'square' ? 'square' : 'card'
  const m = e.imageAsset?.variants
  const widths = m?.sizes?.[kind]
  if (m && widths?.length) return variantUrl(m, kind, slot === 'marker' ? widths[0] : widths[widths.length - 1], 'webp')
  const sized = displaySourceUrl(e.imageUrl, slot === 'marker' ? 96 : slot === 'popup' ? 480 : 640)
  return sized || eventPictureSrc(e.imageUrl, e.category, slot)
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
  const date = new Date(e?.date).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
  const clock = boardClockLine(e)
  const p = formatPrice(e?.isFree, e?.price, e?.priceMin, e?.priceMax)
  const img = pictureSrc(e, 'popup')
  const photo = holdingPicture(e, 'popup') ? `<img class="se-pop-hold" src="${esc(img)}" alt="" />` : popupPhotoHtml(e, img)
  return `<div class="se-pop">${tier ? `<span class="se-pop-tier se-${tier.toLowerCase()}">${esc(tier)}</span>` : ''}
    ${photo}
    <div class="se-pop-title">${esc(e?.title)}</div>
    <div class="se-pop-meta">${esc(date)}${clock ? ` · ${esc(clock)}` : ''}<br/>${esc(e?.venueName)}</div>
    <div class="se-pop-row"><span class="se-pop-price ${p.kind === 'free' ? 'free' : ''}">${esc(p.prefix ? `${p.prefix} ` : '')}${esc(p.value)}</span>
    <a data-event-peek="1" href="${esc(eventPath({ id: String(e?.id ?? ''), title: e?.title }))}">Details →</a></div></div>`
}

function markerIcon(L: any, e: { category?: string | null }, color: string, tier?: string) {
  const size = tier === 'GOLD' ? 28 : 18
  const ring = tier === 'GOLD' ? '#F5B700' : '#fff'
  const mark = tier === 'GOLD' ? '★' : (e.category || '?').trim().charAt(0).toUpperCase() || '?'
  return L.divIcon({
    className: 'se-marker-wrap',
    html: `<div class="se-marker ${tier ? `se-marker-${tier.toLowerCase()}` : ''}" style="width:${size}px;height:${size}px;background-color:${color};border-color:${ring}">${esc(mark)}</div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
  })
}

type LegendRow = { key: string; name: string; color: string; letter: string; ring: 'gold' | 'bronze' | null; size: number }

function LegendSwatch({ row, small = false }: { row: LegendRow; small?: boolean }) {
  const size = small ? 18 : row.size
  return (
    <span
      className={`se-marker shrink-0${row.ring === 'gold' ? ' se-marker-gold' : ''}${row.ring === 'bronze' ? ' se-marker-bronze' : ''}`}
      // The bronze entry replicates markerIcon exactly: markerIcon paints
      // every non-GOLD ring inline as #fff, which overrides the bronze
      // border colour in .se-marker-bronze — on the real pin that class
      // contributes only its 3px width and 14px letter, so the swatch
      // must show the same white ring rather than a bronze one.
      style={{ width: size, height: size, backgroundColor: row.color, ...(row.ring === 'gold' ? { borderColor: '#F5B700', fontSize: Math.round(size * 0.71) } : null), ...(row.ring === 'bronze' ? { borderColor: '#fff' } : null) }}
      aria-hidden="true"
    >
      {row.letter}
    </span>
  )
}

const LOC_KEY = 'outza-location-v1' // 'granted' | 'declined' (consent only, coordinates are never stored)
type LocState = LocateState

export function MapView({ filters, searchQuery, city = '', bleed = false, chips = null, eventsOverride, focusId = null, onSelect, countNoun = 'events' }: MapViewProps) {
  const router = useRouter()
  const mapRef = useRef<HTMLDivElement>(null)
  const mapInstanceRef = useRef<any>(null)
  const tileRef = useRef<any>(null)
  const markersRef = useRef<any>(null)
  const markerById = useRef<Map<string, any>>(new Map())
  const goldRef = useRef<any>(null)
  const [events, setEvents] = useState<any[]>([])
  const [featured, setFeatured] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [offline, setOffline] = useState(false)
  const [ready, setReady] = useState(false)
  const [basemapReady, setBasemapReady] = useState(false)
  const [legendOpen, setLegendOpen] = useState(false)
  const legendPanelId = useId()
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
  // The visitor's own position. Session-only state: coordinates are
  // never persisted or sent anywhere (see lib/map-near-me).
  const [userPos, setUserPos] = useState<{ lat: number; lng: number } | null>(null)
  const nearMe = loc === 'found' && !!userPos
  const [box, setBox] = useState<{ south: number; north: number; west: number; east: number } | null>(null)
  const { resolvedTheme } = useTheme()
  const dark = resolvedTheme !== 'light'
  const locked = Array.isArray(eventsOverride)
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
      if (filters.subTag) params.set('subTag', filters.subTag)
      // While Near me is on the suburb clause stays out of the map's
      // fetch — the visitor is looking at where they stand, not the
      // selected suburb. The shared filter state is untouched —
      // selecting an area turns Near me off (below).
      if (filters.suburb && !nearMe) params.set('suburb', filters.suburb)
      if (filters.isFree) params.set('isFree', 'true')
      if (filters.isLGBTI) params.set('isLGBTI', 'true')
      if (filters.dateFrom) params.set('dateFrom', filters.dateFrom)
      if (filters.dateTo) params.set('dateTo', filters.dateTo)
      const [eventsResult, featuredResult] = await Promise.all([
        readJson<{ events?: { price?: string | null; priceMin?: number | null }[] }>(`/api/events?${params.toString()}`),
        readJson<{ items?: unknown[] }>(`/api/featured${city ? `?city=${encodeURIComponent(city)}` : ''}`),
      ])
      if (seq !== fetchSeq.current) return
      if ((!eventsResult.ok && eventsResult.reason === 'abort') || (!featuredResult.ok && featuredResult.reason === 'abort')) return
      if ((!eventsResult.ok && eventsResult.reason === 'network') || (!featuredResult.ok && featuredResult.reason === 'network')) {
        setOffline(true)
        return
      }
      if (!eventsResult.ok) {
        console.error('Failed to fetch events for map:', eventsResult.status)
        return
      }
      const list = (eventsResult.data.events ?? []).filter((ev) => !filters.isFree || !isPaidListing(ev))
      setEvents(list)
      if (featuredResult.ok) setFeatured(featuredResult.data.items ?? [])
      setOffline(false)
    } catch (err) {
      if (!isBareNetworkFault(err)) console.error('Failed to fetch events for map:', err)
      else setOffline(true)
    } finally {
      if (seq === fetchSeq.current) setLoading(false)
    }
  }, [searchQuery, city, categoryKey, filters.subTag, filters.suburb, filters.isFree, filters.isLGBTI, filters.dateFrom, filters.dateTo, nearMe])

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
      // Nothing but pins lives inside the map: no zoom buttons (pinch,
      // double-tap and the below-map buttons do that job — page scroll
      // over the map never zooms it, the Local map's rule) and the attribution
      // prints below the map as MapCredit. The Leaflet attribution
      // control still receives the line; CSS keeps it out of the tiles.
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
      const color = tier === 'GOLD' ? '#F5B700' : (CATEGORIES.find((c) => c.name === e?.category)?.color ?? '#FF7A35')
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

  // The pin key: exactly the pins the marker effect above can draw, nothing
  // more. This mirrors that effect's logic value for value: a letter pin's
  // colour is looked up with the category string exactly as stored (the
  // marker effect does not trim before its lookup, so a padded name falls
  // back to brand orange there and must here), its letter is the stored
  // name's first character trimmed and upper-cased (as markerIcon does),
  // a GOLD pin is the gold star, a BRONZE pin is told apart by its wider
  // ring and larger letter (see LegendSwatch), and a pin whose event has
  // no category is the '?' pin markerIcon falls back to. Category rows
  // are built only from pins that render in the plain style — a category
  // drawn only as BRONZE pins gets no plain row, because no such pin
  // exists on the map. The tier rows use the tier names the pin's own
  // popup badge prints (popupHtml renders the tier verbatim). Categories are listed in
  // catalogue order, then any others in first-seen order; tier rows and
  // the no-category row follow. Cluster badges get no row: the badge
  // prints its own count, so there is nothing to translate, and a sample
  // number could assert a grouping that is not on screen.
  const legendRows = useMemo<LegendRow[]>(() => {
    const tierById = new Map<string, string>(featured.map((f: any) => [f.id, f.tier]))
    const byCategory = new Map<string, LegendRow>()
    let gold = false
    let bronze: LegendRow | null = null
    let uncategorised = false
    const notePin = (e: any, tier?: string) => {
      if (!e?.latitude || !e?.longitude) return
      if (tier === 'GOLD') { gold = true; return }
      const raw = String(e?.category ?? '')
      const color = CATEGORIES.find((c) => c.name === raw)?.color ?? '#FF7A35'
      const letter = raw.trim().charAt(0).toUpperCase() || '?'
      if (tier === 'BRONZE') {
        // A BRONZE pin never renders in the plain style, so it is
        // represented by the BRONZE row alone: it must not also mint a
        // plain category (or no-category) row for a pin that is not drawn.
        if (!bronze) bronze = { key: 'tier-bronze', name: 'BRONZE', color, letter, ring: 'bronze', size: 18 }
        return
      }
      if (!raw.trim()) { uncategorised = true; return }
      if (byCategory.has(raw)) return
      byCategory.set(raw, { key: raw, name: raw.trim(), color, letter, ring: null, size: 18 })
    }
    for (const e of events) {
      const tier = e.promoTier ?? tierById.get(e.id)
      if (tier === 'GOLD' && !locked) continue
      notePin(e, tier)
    }
    for (const f of featured) if (f.tier === 'GOLD') notePin(f, 'GOLD')
    const rows: LegendRow[] = [
      ...CATEGORIES.filter((c) => byCategory.has(c.name)).map((c) => byCategory.get(c.name) as LegendRow),
      ...[...byCategory.values()].filter((entry) => !CATEGORIES.some((c) => c.name === entry.key)),
    ]
    if (gold) rows.push({ key: 'tier-gold', name: 'GOLD', color: '#F5B700', letter: '★', ring: 'gold', size: 28 })
    if (bronze) rows.push(bronze)
    if (uncategorised) rows.push({ key: 'no-category', name: 'No category', color: '#FF7A35', letter: '?', ring: null, size: 18 })
    return rows
  }, [events, featured, locked])

  // If the pins behind an open key go away, close it: the key must never
  // reappear already open over a new pin set.
  useEffect(() => {
    if (legendRows.length === 0) setLegendOpen(false)
  }, [legendRows.length])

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
  // While a search is applied the pill counts the matches the map holds,
  // not just the ones in frame — the same total the empty card cites when
  // the matches sit out of frame, so the two never contradict. The rail
  // keeps the in-view count under its own "in view" label.
  const pillCount = searchQuery ? displayPoints.length : count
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
  const pinned = visiblePins.slice(0, 40)
  const showCards = bleed && pinned.length > 0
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
  }, [ready, bleed, pinned.length])
  // A rail row (or a card tap) focuses an event: slide its card in the
  // below-map strip into view — but only when the strip is already on
  // screen. A pin tap keeps the visitor on the map (the popup surfaces
  // the event there), and a focus restored on load must not jump the
  // page back to where they left off mid-scroll.
  const focusScrollArmed = useRef(false)
  useEffect(() => {
    if (!focusId) return
    if (!focusScrollArmed.current) { focusScrollArmed.current = true; return }
    const el = document.querySelector(`[data-map-card="${CSS.escape(focusId)}"]`)
    if (!el) return
    const r = el.getBoundingClientRect()
    if (r.bottom < 0 || r.top > window.innerHeight) return
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
  }, [focusId])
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
      <div className={bleed ? 'vp-map-stage vp-map-frame relative w-full' : 'vp-map-stage relative h-[70vh] min-h-[420px] w-full overflow-hidden rounded-2xl border border-border sm:h-[calc(100vh-200px)] sm:min-h-[500px]'}>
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
      </div>
      </div>
      </div>
      {/* Below the map: everything that used to float over the tiles —
          the count, the pin key, the cards, the notices and the credit —
          in the page flow under it. The map itself holds only pins,
          clusters, popups and the Near Me button. */}
      <div className="vp-map-below mt-3">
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
      <div className="flex flex-wrap items-center gap-2">
        <p className="vp-map-below-count text-sm text-muted-foreground">
          {loading && events.length === 0 ? <span>Loading map…</span> : <><span className="font-bold text-primary">{pillCount}</span> {countNoun} on map{offline ? ' \u00b7 last loaded' : ''}</>}
        </p>
        {ready && legendRows.length > 0 && (
          <button
            type="button"
            onClick={() => setLegendOpen((open) => !open)}
            onKeyDown={(ev) => { if (ev.key === 'Escape') setLegendOpen(false) }}
            aria-expanded={legendOpen}
            aria-controls={legendPanelId}
            aria-label="Map pin key"
            className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-2 text-sm font-medium text-card-foreground shadow-sm"
          >
            <LegendSwatch row={legendRows[0]} small />
            Key
            <ChevronDown className={`h-4 w-4 transition-transform ${legendOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
          </button>
        )}
        <span className="flex-1" />
        {ready && (
          <div className="hidden items-center gap-1 lg:inline-flex" role="group" aria-label="Map zoom">
            <button type="button" onClick={() => zoomBy(-1)} aria-label="Zoom out" className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-card text-card-foreground shadow-sm hover:bg-muted">
              <Minus className="h-4 w-4" aria-hidden="true" />
            </button>
            <button type="button" onClick={() => zoomBy(1)} aria-label="Zoom in" className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-card text-card-foreground shadow-sm hover:bg-muted">
              <Plus className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </div>
      {ready && legendRows.length > 0 && (
        <div id={legendPanelId} hidden={!legendOpen} className="mt-2 w-full max-w-sm rounded-2xl border border-border bg-card p-3 shadow-sm" role="group" aria-label="Map pin key">
          <ul className="space-y-1.5">
            {legendRows.map((row) => (
              <li key={row.key} className="flex items-center gap-2.5 text-sm text-card-foreground">
                <LegendSwatch row={row} />
                <span className="truncate" title={row.name}>{row.name}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {showCards && (
        <div className="vp-map-below-cards mt-3 flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none] lg:hidden [&::-webkit-scrollbar]:hidden">
          {pinned.slice(0, 12).map((e) => {
            const price = formatPrice(e.isFree, e.price, e.priceMin, e.priceMax)
            return (
              <button key={e.id} type="button" data-map-card={e.id} onClick={() => { onSelect?.(e.id); focus(e) }} title={e.title} className={`w-44 shrink-0 rounded-xl border bg-card p-3 text-left shadow-sm ${focusId === e.id ? 'border-primary' : 'border-border'}`}>
                <span className="block truncate text-sm font-semibold">{e.title}</span>
                <span className="vp-map-card-venue block truncate text-xs text-muted-foreground">{e.venueName}</span>
                <span className="mt-1 block truncate font-mono text-xs">{[price.prefix, price.value].filter(Boolean).join(' ')}</span>
              </button>
            )
          })}
        </div>
      )}
      {bleed && (
        <div className="vp-map-below-rail mt-4 hidden lg:block">
          <div className="flex items-baseline justify-between gap-3 border-b border-border pb-2">
            <p className="font-display text-lg font-bold">In view</p>
            <p className="text-xs text-muted-foreground">{loading ? 'Loading pins…' : `${count} ${countNoun} in view`}</p>
          </div>
          <div className="mt-2 grid max-h-[26rem] gap-2 overflow-y-auto pr-1 sm:grid-cols-2 xl:grid-cols-3">
            {pinned.map((e) => {
              const price = formatPrice(e.isFree, e.price, e.priceMin, e.priceMax)
              const when = `${boardClockLine(e) || 'All day'} · ${e.venueName} · ${[price.prefix, price.value].filter(Boolean).join(' ')}`
              return (
                <button key={e.id} type="button" onClick={() => { onSelect?.(e.id); focus(e) }} title={e.title} className={`grid min-w-0 grid-cols-[minmax(0,1fr)] gap-0.5 overflow-hidden rounded-xl border border-border bg-card px-4 py-3 text-left shadow-sm hover:bg-muted ${focusId === e.id ? 'border-primary bg-primary/10' : ''}`}>
                  <span className="truncate font-semibold">{e.title}</span>
                  <span className="truncate text-xs text-muted-foreground">{when}</span>
                </button>
              )
            })}
            {!loading && pinned.length === 0 && <p className="px-1 py-4 text-sm text-muted-foreground">{searchQuery && displayPoints.length > 0 ? 'No pins in this part of the map.' : 'No pins match these filters.'}</p>}
          </div>
        </div>
      )}
      <MapCredit className="mt-2" />
      </div>
    </div>
  )
}
