'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Bell, CalendarDays, Check, ChevronDown, ChevronUp, Heart, LayoutGrid, LayoutList, MapPin, Plus, X } from 'lucide-react'
import { SaveButton } from '@/components/save-button'
import { FilterBar, filterSegmentClass } from '@/components/filter-bar'
import { writeSharedSearch } from '@/lib/shared-search'
import { preserveScrollThroughCommit } from '@/lib/scroll-memory'
import { FilterSheet, LocalFilterMenuPanel, PanelResetFooter, panelChipClass } from '@/components/filter-menu'
import { ViewToggle } from '@/components/view-toggle'
import { BrowseHeader, BrowsePanel } from '@/components/browse-shell'
import { CategoryChip } from '@/components/filter-chips'
import { CATEGORIES } from '@/lib/categories'
import { boardDisplayName, isGenericPlaceName } from '@/lib/cities'
import { clearSuburbSeen, followKey, freshNearYou, isFollowed, nearYouItemKey, readSuburbFollows, readSuburbSeen, recordSeen, toggleFollow, writeSuburbFollows, writeSuburbSeen, type SuburbFollow } from '@/lib/local-follows'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Calendar } from '@/components/ui/calendar'
import { HeroCard } from '@/components/hero-card'
import { CityPicker } from '@/components/city-picker'
import { SearchBar } from '@/components/search-bar'
import { sectionByKey, isCancelledStatus } from '@/lib/community-shared'
import { categoryIcon, dayLabel } from '@/lib/board'
import { listPriceLabel } from '@/lib/price'
import { formatBoardRange } from '@/lib/listing-window'
import { listPlaceLine } from '@/components/list-clock'
import { fmtTime, localFeedSaveId } from '@/lib/local-shared'
import { picksCardTitle, picksMetaLine, picksPhoto } from '@/lib/local-picks'
import { EventImage } from '@/components/event-image'
import { LOCAL_TILES, localTileFor, type LocalTile } from '@/lib/local-tiles'
import type { PlaceholderSlot } from '@/lib/placeholders'
import { citySlug } from '@/lib/seo'
import { cn } from '@/lib/utils'
import { ItineraryButton } from '@/components/itinerary-button'
import { ListingBoardCard } from '@/components/listing-board-card'
import { BoardHeadings, BoardRow, GroupBar, getStatus, type BoardEvent } from '@/components/board-row'
import type { FilterState } from '@/components/filter-panel'

const MapView = dynamic(() => import('@/components/map-view').then((m) => m.MapView), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Unfolding the map…</div>,
})

// MapView's filters prop is required even in locked (eventsOverride) mode,
// where it is never read — the same stub Saved passes (saved-board.tsx).
const QUIET_FILTERS: FilterState = { category: '', categories: [], subTags: [], suburb: '', isFree: false, isLGBTI: false, dateFrom: '', dateTo: '', datePreset: '' }

export type LocalItem = {
  id: string
  title: string
  section: string
  suburb: string
  city: string
  date: string
  time: string | null
  endTime?: string | null
  isFree: boolean
  price: string | null
  href: string
  kind?: string
  status?: string | null
  /** A permanent venue listing itself, flagged by the feed (R-64). */
  venue?: boolean
  lat?: number | null
  lng?: number | null
  blurb?: string | null
  imageUrl?: string | null
  /** Street address for a Local listing, as stored (from the feed). */
  address?: string | null
  /** Venue name for a community event, already redacted for public view. */
  venueName?: string | null
  /** Venue address for a community event, already redacted. */
  venueAddress?: string | null
}

const PREVIEW = 4
const ACCENT: Record<string, string> = {
  'garage-sales': '#c2410c',
  'warehouse-sales': '#be123c',
  'school-fundraisers': '#db2777',
  'farmers-markets': '#15803d',
  'neighbourhood-popups': '#ea580c',
  'community-sport': '#0369a1',
  'community-events': '#0f766e',
  'charity-events': '#be185d',
  'dog-friendly': '#b45309',
  'local-art': '#7c3aed',
  'workshops-classes': '#0891b2',
  'fairs-festivals': '#dc2626',
  'trivia-games': '#4f46e5',
  'kids-family': '#059669',
}

const rowKey = (ev: LocalItem) => `${ev.kind ?? 'row'}:${ev.id}:${ev.date}`

function clock(time: string | null) {
  if (!time || !/^\d{1,2}:\d{2}/.test(time)) return ''
  return fmtTime(time)
}

function ListingPicture({ ev, slot, className, alt, priority }: { ev: LocalItem; slot: PlaceholderSlot; className?: string; alt?: string; priority?: boolean }) {
  const kind = slot === 'hero' || slot === 'featured' || slot === 'square' ? slot : 'card'
  // The picks card's photo runs through the board card's filter
  // (audit v3 N2): a missing picture, a stock placeholder or filename
  // artwork becomes null here, and EventImage renders the section's
  // category holding image for a null source — the same fallback
  // machinery the board uses. There is no relevance judgement beyond
  // those deterministic filters (see lib/local-picks).
  const photo = picksPhoto(ev.imageUrl)
  return (
    <span className={cn('relative block overflow-hidden bg-[#110e16]', className)}>
      <EventImage src={photo} category={ev.section} slot={slot} kind={kind} alt={alt || ''} sizes={slot === 'hero' ? '(min-width: 1024px) 520px, 100vw' : '(min-width: 1024px) 280px, 45vw'} crop={!!photo} priority={priority} />
    </span>
  )
}

function MascotFrame({ tile, className }: { tile: LocalTile | null; className?: string }) {
  if (!tile?.src || !tile.srcSmall) {
    return (
      <span className={cn('grid place-items-center bg-primary/10 text-primary', className)}>
        <Heart className="h-6 w-6" aria-hidden />
      </span>
    )
  }
  return (
    <span className={cn('relative block overflow-hidden bg-card', className)}>
      <picture>
        <source srcSet={tile.srcSmall} media="(max-width: 640px)" />
        <img src={tile.src} alt={tile.alt} className="absolute inset-0 h-full w-full object-cover object-center" />
      </picture>
    </span>
  )
}

export function LocalBrowse({
  city, setCity, query, setQuery, applyQuery, appliedQuery, suburb, setSuburb, suburbs, categories, setCategories, when, setWhen,
  isFree, isLGBTI, onToggleFilter, onResetFilters, dateFrom, dateTo, onRange, onPreset,
  items, error, onRetry, days, today, hotKey, setHotKey,
  closed, setClosed, more, setMore, isSaved, save, onList, onMine, onHow, hasListings, nowMinutes, updatedAt,
}: {
  city: string
  setCity: (city: string) => void
  query: string
  setQuery: (query: string) => void
  applyQuery: (query: string) => void
  appliedQuery: string
  suburb: string
  setSuburb: (suburb: string) => void
  /** The suburbs this window's listings actually sit in — the Area facet's choices. */
  suburbs: string[]
  categories: string[]
  setCategories: (keys: string[]) => void
  when: string
  setWhen: (when: string) => void
  isFree: boolean
  isLGBTI: boolean
  onToggleFilter: (key: 'isFree' | 'isLGBTI', value: boolean) => void
  onResetFilters: () => void
  dateFrom: string
  dateTo: string
  onRange: (from: string, to: string) => void
  onPreset: (key: 'weekend' | 'week' | 'month') => void
  items: LocalItem[] | null
  error: string | null
  onRetry?: () => void
  days: [string, LocalItem[]][]
  today: string | null
  hotKey: string | null
  setHotKey: (key: string | null) => void
  closed: Record<string, boolean>
  setClosed: (next: Record<string, boolean> | ((current: Record<string, boolean>) => Record<string, boolean>)) => void
  more: Record<string, boolean>
  setMore: (next: Record<string, boolean> | ((current: Record<string, boolean>) => Record<string, boolean>)) => void
  isSaved: (id: string) => boolean
  save: (ev: LocalItem) => void
  onList: () => void
  onMine: () => void
  onHow: () => void
  hasListings: boolean
  nowMinutes: number
  updatedAt: number | null
}) {
  const router = useRouter()
  const [mode, setModeState] = useState<'board' | 'map' | 'list'>('list')
  // View persistence is scoped per surface (audit v3 N5): Discover
  // remembers its view under its own key (lib/lineup-view), but Local
  // ALWAYS lands on List — its listings lead, never a map — so Local
  // neither reads nor writes any stored view. A Board/Map pick made
  // here lives only in this visit's state and is never carried into
  // Discover, and Discover's Map pick can no longer bury Local's
  // listings under a map on arrival.
  const setMode = (next: 'board' | 'map' | 'list') => {
    setModeState(next)
  }
  const [calOpen, setCalOpen] = useState(false)
  // The panel below is mounted twice — a desktop mount and a phone
  // mount, one of them CSS-hidden at any width — and Radix renders
  // popover content through a portal, outside the hidden wrapper.
  // The two mounts must therefore never share one open state: with a
  // shared state both calendars open at once, the hidden mount's
  // anchored to a display:none trigger. One open state per mount.
  const [calOpenMobile, setCalOpenMobile] = useState(false)
  const [panelOpen, setPanelOpen] = useState(false)
  const filtersBtnRef = useRef<HTMLButtonElement>(null);
  // Closing the panel dismisses any open calendar, so a stale open
  // can never greet the next panel open.
  useEffect(() => {
    if (!panelOpen) {
      setCalOpen(false)
      setCalOpenMobile(false)
    }
  }, [panelOpen])
  // The panel's staged edits (owner direction, 2026-12-09): while the
  // panel is open, everything it holds — its own controls, the lead
  // row and calendar, and the type rail it shares its facet with —
  // edits this snapshot, not the board. Local's committed state is
  // the URL (local-client's setters write it), so nothing here writes
  // it until the panel's Apply hands the snapshot to those setters
  // and closes the panel; closing the panel any other way drops the
  // snapshot, and the next open re-reads the committed state. Reset
  // inside the panel returns the snapshot to Local's resting default
  // and takes effect on Apply, like any other staged edit.
  const [staged, setStaged] = useState<{ categories: string[]; suburb: string; isFree: boolean; isLGBTI: boolean; when: string; dateFrom: string; dateTo: string } | null>(null)
  const stagedBaseRef = useRef<string | null>(null)
  const committedKey = [categories.join(','), suburb, isFree ? '1' : '', isLGBTI ? '1' : '', when, dateFrom, dateTo].join('|')
  const openPanel = () => {
    stagedBaseRef.current = committedKey
    setStaged({ categories, suburb, isFree, isLGBTI, when, dateFrom, dateTo })
    setPanelOpen(true)
  }
  const closePanel = () => {
    stagedBaseRef.current = null
    setStaged(null)
    setPanelOpen(false)
  }
  // A committed change that lands while the panel is open from
  // outside the panel session (a URL landing, the empty state's
  // widen) re-bases the snapshot onto it, so the panel never sits on
  // state the board has left behind. Runs every render; the key
  // guard makes it a no-op unless the committed state actually moved.
  useEffect(() => {
    if (!staged || stagedBaseRef.current === null || stagedBaseRef.current === committedKey) return
    stagedBaseRef.current = committedKey
    setStaged({ categories, suburb, isFree, isLGBTI, when, dateFrom, dateTo })
  })
  // If the viewport crosses the md breakpoint while a calendar is
  // open, close both: the open calendar's mount is now CSS-hidden
  // and its portal content would stay up, anchored to a
  // display:none trigger.
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)')
    const onCross = () => {
      setCalOpen(false)
      setCalOpenMobile(false)
    }
    mq.addEventListener('change', onCross)
    return () => mq.removeEventListener('change', onCross)
  }, [])
  const pickedDate = /^\d{4}-\d{2}-\d{2}$/.test(when)
  const rangeActive = !!(dateFrom && dateTo)
  const shortDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' })
  const whenLabel = rangeActive ? `${shortDay(dateFrom)} – ${shortDay(dateTo)}` : when === 'today' ? 'today' : when === 'tonight' ? 'tonight' : when === 'weekend' ? 'this weekend' : when === '7' ? 'this week' : when === '30' ? 'this month' : pickedDate ? new Date(`${when}T12:00:00Z`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : 'soon'
  const searching = appliedQuery.trim()
  // The "Updated" clock goes through the shared house formatter
  // (fmtTime → lib/format's formatTime, one unit "2:25pm"); the
  // toLocaleString form printed "2:25 pm" inside the browse panel —
  // the same spaced-meridiem drift as audit v4 H2.
  const updatedDate = updatedAt ? new Date(updatedAt) : null
  const freshLine = `${updatedDate ? `Updated ${updatedDate.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}, ${fmtTime(`${String(updatedDate.getHours()).padStart(2, '0')}:${String(updatedDate.getMinutes()).padStart(2, '0')}`)} · ` : ''}${boardDisplayName(city)}`
  // Clearing Local's search clears the shared store too (H3): the
  // SearchEmpty path calls this directly, bypassing FilterBar's wrapper.
  const clearQuery = () => { writeSharedSearch(''); setQuery(''); applyQuery('') }
  // The Filters badge counts SELECTIONS, not facet groups (audit v4
  // N3): every picked type counts, plus one each for the area, the two
  // toggles, and any When activity beyond the resting weekend — a
  // preset, a picked date, Day/Night, or an explicit range (the When
  // facet holds a single value at a time, so it contributes at most 1).
  const activeFilterCount = categories.length + (suburb ? 1 : 0) + (isFree ? 1 : 0) + (isLGBTI ? 1 : 0) + ((rangeActive || when !== 'weekend' ? 'when' : '') ? 1 : 0)
  // Local's resting state, which the panel footer's Reset returns to
  // (audit v3 H2): no type picks, no area, both toggles off, no
  // explicit range, and the resting weekend window. Reset renders
  // only outside it.
  const isDefaultLocal = staged ? (!staged.categories.length && !staged.suburb && !staged.isFree && !staged.isLGBTI && !(staged.dateFrom && staged.dateTo) && staged.when === 'weekend') : (!categories.length && !suburb && !isFree && !isLGBTI && !rangeActive && when === 'weekend')
  // The staged session's derived state and actions: while the panel
  // is open its mounts read these, so what the panel shows — its lead
  // row's active pick, its calendar, its Reset — is the snapshot's
  // state, never the board's.
  const stagedRangeActive = staged ? !!(staged.dateFrom && staged.dateTo) : false
  const stagedPickedDate = staged ? /^\d{4}-\d{2}-\d{2}$/.test(staged.when) : false
  const stagedWhenLabel = staged
    ? stagedRangeActive
      ? `${shortDay(staged.dateFrom)} – ${shortDay(staged.dateTo)}`
      : staged.when === 'today'
        ? 'today'
        : staged.when === 'tonight'
          ? 'tonight'
          : staged.when === 'weekend'
            ? 'this weekend'
            : staged.when === '7'
              ? 'this week'
              : staged.when === '30'
                ? 'this month'
                : stagedPickedDate
                  ? new Date(`${staged.when}T12:00:00Z`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', timeZone: 'UTC' })
                  : 'soon'
    : ''
  // The type rail reads these while the panel is open, so the whole
  // filter stack presents the one editing state.
  const shownCategories = staged ? staged.categories : categories
  const stagedOnSuburb = (value: string) => setStaged((s) => (s ? { ...s, suburb: value } : s))
  const stagedOnToggle = (key: 'isFree' | 'isLGBTI', value: boolean) => setStaged((s) => (s ? { ...s, [key]: value } : s))
  /** A staged range write, with local-client's onRange swap: a reversed pair is normalised before it is staged. */
  const stagedOnRange = (from: string, to: string) =>
    setStaged((s) => {
      if (!s) return s
      const [f, t] = from && to && from > to ? [to, from] : [from, to]
      return { ...s, dateFrom: f, dateTo: t }
    })
  /** A staged preset pick, with local-client's onPreset semantics: re-picking the active Week/Month preset toggles back to the resting weekend. */
  const stagedOnPreset = (key: 'weekend' | 'week' | 'month') =>
    setStaged((s) => {
      if (!s) return s
      const w = key === 'weekend' ? 'weekend' : key === 'week' ? '7' : '30'
      const next = w !== 'weekend' && s.when === w && !s.dateFrom && !s.dateTo ? 'weekend' : w
      return { ...s, dateFrom: '', dateTo: '', when: next }
    })
  /** A staged lead pick (Day / Night / Weekend) or calendar pick: the range clears and the snapshot's When moves. */
  const stagedLeadPick = (w: string) => setStaged((s) => (s ? { ...s, dateFrom: '', dateTo: '', when: w } : s))
  /** The lead row's committed pick (the panel's fallback when no session is staged): the range clears and When moves, through the URL. */
  const committedLeadPick = (w: string) => { onRange('', ''); setWhen(w) }
  /** Reset inside the panel: the snapshot returns to Local's resting default; the board follows only when the reset is applied. */
  const resetStaged = () => setStaged({ categories: [], suburb: '', isFree: false, isLGBTI: false, when: 'weekend', dateFrom: '', dateTo: '' })
  /** Apply: the snapshot is handed to the committed setters (state + URL) and the panel closes. */
  const applyStaged = () => {
    // The commit refetches and the feed swaps for skeletons and back;
    // that re-layout loses the reader's place (the board collapses to
    // a fraction of its height mid-flight and nothing restores the
    // position afterwards). Pin the position the panel was opened
    // from across the commit, as the back-navigation restore does.
    const y = window.scrollY
    if (staged) {
      setCategories(staged.categories)
      setSuburb(staged.suburb)
      onToggleFilter('isFree', staged.isFree)
      onToggleFilter('isLGBTI', staged.isLGBTI)
      onRange(staged.dateFrom, staged.dateTo)
      setWhen(staged.when)
    }
    stagedBaseRef.current = null
    setStaged(null)
    setPanelOpen(false)
    // Keep focus inside the board, where the sheet already returns it:
    // the desktop panel's unmount would otherwise drop focus to <body>,
    // and the board's pendingScroll arrival-scroll would then misread
    // this in-board commit as an arrival from above and yank the
    // reader to the results heading, against the pin below.
    filtersBtnRef.current?.focus({ preventScroll: true })
    preserveScrollThroughCommit(y, () => document.getElementById('local-board'))
  }
  const pickedLabels = categories.map((key) => localTileFor(key)?.label ?? key)
  const typesLabel = pickedLabels.length === 1 ? pickedLabels[0] : pickedLabels.length === 2 ? `${pickedLabels[0]} or ${pickedLabels[1]}` : 'the picked types'
  const featured = useMemo(() => {
    const pool = items ?? []
    const picks: LocalItem[] = []
    const seen = new Set<string>()
    for (const ev of pool) {
      if (seen.has(ev.section)) continue
      seen.add(ev.section)
      picks.push(ev)
      if (picks.length === 4) return picks
    }
    for (const ev of pool) {
      if (picks.some((pick) => pick.id === ev.id && pick.date === ev.date)) continue
      picks.push(ev)
      if (picks.length === 4) break
    }
    return picks
  }, [items])
  // The picks subheading names the real count: a city with two picks must not
  // promise four. While listings load, four skeleton cards show, so the line
  // keeps its original wording until the true count is known.
  const picksLine = !items || featured.length >= 4
    ? 'Four picks. Swipe across, then the full list is below.'
    : `${['One', 'Two', 'Three'][featured.length - 1]} pick${featured.length === 1 ? '' : 's'}. Swipe across, then the full list is below.`
  // Suburb follows + "new near you" (R-51). Device-held (lib/local-follows):
  // follows and the seen baseline live in this browser. The baseline is the
  // stored one, snapshotted once per visit, and it is only read or written
  // in the board's default view (this weekend, unfiltered) — a filtered or
  // differently-windowed slice is never allowed to define what counts as
  // new. The first time a followed suburb's listings are seen they become
  // the baseline silently; only later arrivals are ever shown as new, and
  // the snapshot keeps the strip stable for the whole visit even as the
  // stored baseline catches up underneath it.
  const [follows, setFollows] = useState<SuburbFollow[]>([])
  const [fresh, setFresh] = useState<LocalItem[]>([])
  const baselineRef = useRef<Record<string, string[]> | null>(null)
  useEffect(() => { setFollows(readSuburbFollows()) }, [])
  const nearYouEligible = when === 'weekend' && !rangeActive && !categories.length && !suburb && !searching && !isFree && !isLGBTI
  useEffect(() => {
    if (!items || !nearYouEligible) return
    if (baselineRef.current === null) baselineRef.current = readSuburbSeen()
    const keyed = items.map((ev) => ({ ...ev, seriesKey: ev.venue ? `venue:${ev.title}|${ev.suburb}`.toLowerCase() : null }))
    const freshAll = freshNearYou(keyed, follows, baselineRef.current)
    setFresh(freshAll.slice(0, 6))
    // Arrivals past the strip's cap are not baselined unseen: they keep
    // their "new" moment for a later visit instead of being consumed by
    // a list they never appeared in.
    const overflow = new Set(freshAll.slice(6).map(nearYouItemKey))
    const seen = readSuburbSeen()
    const next = recordSeen(keyed.filter((i) => !overflow.has(nearYouItemKey(i))), follows, seen)
    if (JSON.stringify(next) !== JSON.stringify(seen)) writeSuburbSeen(next)
  }, [items, follows, nearYouEligible])
  const cityFollows = follows.filter((f) => f.city.toLowerCase() === city.toLowerCase())
  const toggleSuburb = (name: string) => {
    const wasFollowed = isFollowed(follows, city, name)
    const next = toggleFollow(follows, city, name)
    setFollows(next)
    writeSuburbFollows(next)
    if (wasFollowed) {
      clearSuburbSeen(city, name)
      // The visit snapshot forgets it too, so a re-follow later in this
      // same visit starts from the re-follow, not from the stale snapshot.
      if (baselineRef.current) {
        const snap = { ...baselineRef.current }
        delete snap[followKey({ city, suburb: name })]
        baselineRef.current = snap
      }
    }
  }
  const ordered = days
  // The shared map reads latitude/longitude, so Local items go through the
  // board adapter rather than the old map's lat/lng pin records. One record
  // per listing id (first occurrence in the current filtered set): MapView
  // keys its markers by raw id, and a recurring listing shares its id
  // across dates, so later occurrences of the same listing get no marker
  // of their own — the first occurrence's pin stands for the listing.
  const mapPins = useMemo(() => {
    const seen = new Set<string>()
    const out: BoardEvent[] = []
    for (const ev of items ?? []) {
      if (typeof ev.lat !== 'number' || typeof ev.lng !== 'number' || !Number.isFinite(ev.lat) || !Number.isFinite(ev.lng)) continue
      if (seen.has(ev.id)) continue
      seen.add(ev.id)
      out.push(toBoardEvent(ev))
    }
    return out
  }, [items])
  // The map chip's scope total (H8): the distinct listings in the same
  // filtered set the pins come from — one per listing id, matching the
  // pins' unit — so the chip can state how many of them have no pin.
  const mapScopeTotal = useMemo(() => new Set((items ?? []).map((ev) => ev.id)).size, [items])

  // Type picks are a multi-select union, the board's category semantics:
  // picking a second type adds its listings to the first's instead of
  // replacing them, and picking a picked type again takes it back out.
  // The rail's and hero's type toggle: it commits through the URL, as it
  // always has. The panel carries its own staged toggle (pickStagedType).
  const pick = (key: string) => setCategories(categories.includes(key) ? categories.filter((k) => k !== key) : [...categories, key])
  /** The panel's own type toggle: same multi-select union, written to the staged snapshot while the panel session is open. */
  const pickStagedType = (key: string) => {
    if (!staged) return
    const next = staged.categories.includes(key) ? staged.categories.filter((k) => k !== key) : [...staged.categories, key]
    setStaged((s) => (s ? { ...s, categories: next } : s))
  }
  const openListing = (href: string) => router.push(href || '/local', { scroll: false })
  return (
    <div className="min-w-0">
      <HeroCard
        image="/local/market-hero.jpg"
        density="compact"
        title={<><span className="block">Good things are happening</span><span className="vp-gradient-line block text-brand-gradient">around the corner.</span></>}
        lede="Listed by locals, not promoters — garage sales, fetes, markets and neighbourhood stuff that never makes the big board."
      >
        <div className="mt-3 grid gap-3 lg:grid-cols-[19rem_minmax(0,1fr)] lg:items-start">
          <CityPicker value={city} onChange={setCity} onDark label="City" />
          <SearchBar value={query} onChange={setQuery} onSubmit={() => applyQuery(query)} placeholder="Markets, sales" label={`Search names, places, dates and free events in ${city}`} />
        </div>
        <div className="relative mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={onList} className="inline-flex h-11 items-center rounded-full bg-white/15 px-4 text-sm font-semibold text-white">Add yours</button>
          {/* Audit v3 N15b: "Your listings" addresses a first-timer who
              has none. With zero listings the same button (same
              destination, same onMine behaviour) reads as the invitation
              instead; anyone with a listing keeps "Your listings".
              hasListings is the parent's own count (local-client: the
              signed-in user's loaded listings + community listings). */}
          <button type="button" onClick={onMine} className="inline-flex h-11 items-center rounded-full bg-white/15 px-4 text-sm font-semibold text-white">{hasListings ? 'Your listings' : 'List something'}</button>
          <button type="button" onClick={onHow} className="inline-flex h-11 items-center rounded-full bg-white/10 px-4 text-sm font-semibold text-white">How it works</button>
        </div>
      </HeroCard>

      <section className="relative mt-section" aria-labelledby="local-categories">
        <div className="flex items-end justify-between gap-3">
          <h2 id="local-categories" className="font-display text-h2">What’s your kind of local?</h2>
        </div>
        <div className="relative mt-4">
          <div className="flex snap-x snap-mandatory gap-[var(--vp-card-gap)] overflow-x-auto pb-1 [scrollbar-width:none] min-[1100px]:grid min-[1100px]:snap-none min-[1100px]:grid-cols-6 min-[1100px]:overflow-visible [&::-webkit-scrollbar]:hidden">
            {LOCAL_TILES.map((tile) => (
              <CategoryButton key={tile.key} tile={tile} on={categories.includes(tile.key)} onPick={() => pick(tile.key)} />
            ))}
          </div>
        </div>
      </section>

      <section className="relative mt-section" aria-labelledby="local-finds">
        <h2 id="local-finds" className="font-display text-h2">Little local finds.</h2>
        {(!items || featured.length > 0) && <p className="mt-1 text-muted-foreground">{picksLine}</p>}
        {!items && !error && <div className="mt-4 flex gap-3 overflow-hidden">{[0, 1, 2, 3].map((i) => <div key={i} className="h-[230.5px] w-[200px] shrink-0 animate-pulse rounded-2xl bg-muted" />)}</div>}
        {error && (
          <div className="mt-4 rounded-2xl bg-card p-6 text-sm text-muted-foreground">
            <p>{error}</p>
            {onRetry && <button type="button" onClick={onRetry} className="mt-3 inline-flex h-11 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground">Try again</button>}
          </div>
        )}
        {items && !items.length && !error && searching && <SearchEmpty query={searching} city={city} onClear={clearQuery} onList={onList} />}
        {items && !items.length && !error && !searching && (
          <div className="mt-4 rounded-2xl border border-border bg-card p-6">
            <p className="font-display text-lg font-bold">Nothing listed{categories.length ? ` under ${typesLabel}` : ''} for {city} {whenLabel} yet.</p>
            <p className="mt-1 text-sm text-muted-foreground">Try a wider window, or be the neighbour who puts the first thing on the noticeboard.</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" onClick={() => { setCategories([]); onRange('', ''); setWhen('30') }} className="h-11 rounded-full bg-muted px-4 text-sm font-semibold">Widen the search</button>
              <button type="button" onClick={onList} className="h-11 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground">Add yours</button>
            </div>
          </div>
        )}
        {!!featured.length && (
          <div className="relative mt-4">
            <div className="flex snap-x gap-[var(--vp-card-gap)] overflow-x-auto pb-2 [scrollbar-width:none] lg:grid lg:grid-cols-5 lg:overflow-visible [&::-webkit-scrollbar]:hidden">
              {featured.map((ev) => (
                <article key={rowKey(ev)} onClick={(event) => { if ((event.target as HTMLElement).closest('a,button')) return; openListing(ev.href) }} className="flex w-[200px] shrink-0 cursor-pointer snap-start flex-col overflow-hidden rounded-card border border-border bg-card shadow-sm transition hover:-translate-y-0.5 hover:shadow-md lg:w-auto">
                  <div className="relative">
                    <Link href={ev.href || '/local'} scroll={false} className="block" aria-label={ev.title}>
                      <ListingPicture ev={ev} slot="card" className="aspect-[4/3]" alt={ev.title} />
                    </Link>
                    <span aria-hidden className="absolute inset-x-0 bottom-0 h-[3px]" style={{ backgroundColor: ACCENT[ev.section] ?? '#ea580c' }} />
                    <span className="vp-media-chip absolute bottom-2 right-2 rounded-full px-1.5 py-0.5 font-mono text-xs">{listPriceLabel(ev.isFree, ev.price).text}</span>
                    <span className="absolute right-2 top-2 z-20 flex items-start gap-1.5">
                      <SaveButton tone="media" saved={isSaved(localFeedSaveId(ev))} onClick={() => save(ev)} label={isSaved(localFeedSaveId(ev)) ? `Remove ${ev.title} from saved` : `Save ${ev.title}`} />
                      <LocalPlus ev={ev} onMedia />
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col p-2.5">
                    <p className="break-words text-xs font-semibold uppercase leading-snug tracking-wide text-muted-foreground">{sectionByKey(ev.section)?.short ?? 'Local'}{ev.venue ? ' · Venue' : ''}</p>
                    <Link href={ev.href || '/local'} scroll={false} title={picksCardTitle(ev.title)} className="mt-1 line-clamp-2 break-words text-sm font-semibold hover:text-primary">{picksCardTitle(ev.title)}</Link>
                    <p className="mt-1 break-words text-xs text-muted-foreground">{picksMetaLine(ev)}</p>
                  </div>
                </article>
              ))}
            </div>
          </div>
        )}
      </section>

      {cityFollows.length > 0 && (
        <section className="relative mt-section" aria-labelledby="local-near-you">
          <h2 id="local-near-you" className="font-display text-h2">New near you</h2>
          <div className="mt-3 flex flex-wrap gap-2">
            {cityFollows.map((f) => (
              <span key={`${f.city}|${f.suburb}`} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary/10 pl-3 pr-1.5 text-sm font-semibold text-primary">
                {f.suburb}
                <button type="button" onClick={() => toggleSuburb(f.suburb)} aria-label={`Stop following ${f.suburb}`} className="grid h-6 w-6 place-items-center rounded-full hover:bg-primary/15">
                  <X className="h-3.5 w-3.5" />
                </button>
              </span>
            ))}
          </div>
          {fresh.length > 0 ? (
            <div className="mt-4 divide-y divide-border rounded-2xl border border-border bg-card">
              {fresh.map((ev) => (
                <div key={rowKey(ev)} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <Link href={ev.href || '/local'} scroll={false} className="block truncate font-semibold hover:text-primary">{ev.title}</Link>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">{[ev.suburb, dayLabel(ev.date, today), clock(ev.time)].filter(Boolean).join(' · ')}</p>
                  </div>
                  <SaveButton saved={isSaved(localFeedSaveId(ev))} onClick={() => save(ev)} label={isSaved(localFeedSaveId(ev)) ? `Remove ${ev.title} from saved` : `Save ${ev.title}`} />
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">You’re following {cityFollows.map((f) => f.suburb).join(', ')}. New listings near you will land here.</p>
          )}
        </section>
      )}

      <section id="local-board" className="mt-section scroll-mt-24" aria-labelledby="local-results">
        <BrowsePanel clip className="vp-local-panel">
          <BrowseHeader title="Your weekend, laid out." freshLine={freshLine} headingId="local-results" headingTabIndex={-1} headingClassName="outline-none" />
          <FilterBar
            searchId="local-board-search"
            searchValue={query}
            onSearch={setQuery}
            onClear={clearQuery}
            searchPlaceholder="Search…"
            searchLabel="Search local listings"
            filtersControl={(
              <button ref={filtersBtnRef} type="button" onClick={() => (panelOpen ? closePanel() : openPanel())} aria-expanded={panelOpen} className={cn(filterSegmentClass(false), 'bg-muted px-2.5 sm:px-3')}>
                Filters
                {activeFilterCount > 0 && (
                  <span className="rounded-full bg-primary px-1.5 py-0.5 text-xs font-semibold leading-none text-on-primary">
                    {activeFilterCount}
                  </span>
                )}
                {panelOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
              </button>
            )}
            viewControl={(
              <ViewToggle
                compact
                iconOnly
                value={mode}
                onChange={setMode}
                label="Local board view"
                options={[{ key: 'board', text: 'Board', Icon: LayoutGrid }, { key: 'list', text: 'List', Icon: LayoutList }, { key: 'map', text: 'Map', Icon: MapPin }]}
              />
            )}
          >
            <CategoryChip active={!categories.length} onClick={() => setCategories([])} label="All" Icon={LayoutGrid} />
            {LOCAL_TILES.map((tile) => {
              const tileCategory = sectionByKey(tile.key)?.boardCategory ?? 'Community'
              return (
                <CategoryChip
                  key={tile.key}
                  active={categories.includes(tile.key)}
                  onClick={() => pick(tile.key)}
                  label={tile.label}
                  Icon={categoryIcon(tileCategory)}
                  color={CATEGORIES.find((c) => c.name === tileCategory)?.color}
                />
              )
            })}
          </FilterBar>
          {panelOpen ? (
            <div className="mx-3 mt-3 hidden sm:mx-4 md:block">
              <LocalFilterMenuPanel
                types={LOCAL_TILES}
                pickedTypes={shownCategories}
                onToggleType={staged ? pickStagedType : pick}
                suburb={staged?.suburb ?? suburb}
                suburbs={suburbs}
                onSuburb={staged ? stagedOnSuburb : setSuburb}
                isFree={staged?.isFree ?? isFree}
                isLGBTI={staged?.isLGBTI ?? isLGBTI}
                onToggle={staged ? stagedOnToggle : onToggleFilter}
                when={staged?.when ?? when}
                onPreset={staged ? stagedOnPreset : onPreset}
                dateFrom={staged?.dateFrom ?? dateFrom}
                dateTo={staged?.dateTo ?? dateTo}
                onRange={staged ? stagedOnRange : onRange}
                lead={[
                  { key: 'today', label: 'Day', active: staged ? !stagedRangeActive && staged.when === 'today' : !rangeActive && when === 'today', onClick: () => (staged ? stagedLeadPick('today') : committedLeadPick('today')) },
                  { key: 'tonight', label: 'Night', active: staged ? !stagedRangeActive && staged.when === 'tonight' : !rangeActive && when === 'tonight', onClick: () => (staged ? stagedLeadPick('tonight') : committedLeadPick('tonight')) },
                  { key: 'weekend', label: 'Weekend', active: staged ? !stagedRangeActive && staged.when === 'weekend' : !rangeActive && when === 'weekend', onClick: () => (staged ? stagedLeadPick('weekend') : committedLeadPick('weekend')) },
                ]}
                leadExtra={(
              <Popover modal open={calOpen} onOpenChange={setCalOpen}>
                <PopoverTrigger asChild>
                  <button type="button" aria-pressed={staged ? stagedPickedDate : pickedDate} className={panelChipClass(staged ? stagedPickedDate : pickedDate)}>
                    <CalendarDays className="h-4 w-4" /> {(staged ? stagedPickedDate : pickedDate) ? (staged ? stagedWhenLabel : whenLabel) : 'Pick a date'}
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0" align="start">
                  <Calendar
                    mode="single"
                    selected={(staged ? stagedPickedDate : pickedDate) ? new Date(`${(staged?.when ?? when)}T12:00:00`) : undefined}
                    disabled={today ? { before: new Date(`${today}T00:00:00`) } : undefined}
                    onSelect={(d) => {
                      if (!d) return
                      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
                      if (staged) stagedLeadPick(iso)
                      else {
                        onRange('', '')
                        setWhen(iso)
                      }
                      setCalOpen(false)
                    }}
                    initialFocus
                  />
                </PopoverContent>
              </Popover>
                )}
                showReset={!isDefaultLocal}
                onReset={staged ? resetStaged : onResetFilters}
                onApply={applyStaged}
              />
            </div>
          ) : null}
          {/* Phone mount: the same panel in the bottom sheet (FilterSheet, owner pick
              2026-12-10) — the desktop mount above keeps the inline panel. The sheet's
              pinned footer is the panel's own PanelResetFooter; the panel omits its copy. */}
          <FilterSheet
            open={panelOpen}
            onDiscard={closePanel}
            onCloseAutoFocus={(event) => { event.preventDefault(); filtersBtnRef.current?.focus() }}
            footer={(
              <PanelResetFooter
                showReset={!isDefaultLocal}
                onReset={staged ? resetStaged : onResetFilters}
                onApply={applyStaged}
              />
            )}
          >
            <LocalFilterMenuPanel
              types={LOCAL_TILES}
              pickedTypes={shownCategories}
              onToggleType={staged ? pickStagedType : pick}
              suburb={staged?.suburb ?? suburb}
              suburbs={suburbs}
              onSuburb={staged ? stagedOnSuburb : setSuburb}
              isFree={staged?.isFree ?? isFree}
              isLGBTI={staged?.isLGBTI ?? isLGBTI}
              onToggle={staged ? stagedOnToggle : onToggleFilter}
              when={staged?.when ?? when}
              onPreset={staged ? stagedOnPreset : onPreset}
              dateFrom={staged?.dateFrom ?? dateFrom}
              dateTo={staged?.dateTo ?? dateTo}
              onRange={staged ? stagedOnRange : onRange}
              lead={[
                { key: 'today', label: 'Day', active: staged ? !stagedRangeActive && staged.when === 'today' : !rangeActive && when === 'today', onClick: () => (staged ? stagedLeadPick('today') : committedLeadPick('today')) },
                { key: 'tonight', label: 'Night', active: staged ? !stagedRangeActive && staged.when === 'tonight' : !rangeActive && when === 'tonight', onClick: () => (staged ? stagedLeadPick('tonight') : committedLeadPick('tonight')) },
                { key: 'weekend', label: 'Weekend', active: staged ? !stagedRangeActive && staged.when === 'weekend' : !rangeActive && when === 'weekend', onClick: () => (staged ? stagedLeadPick('weekend') : committedLeadPick('weekend')) },
              ]}
              leadExtra={(
            <Popover modal open={calOpenMobile} onOpenChange={setCalOpenMobile}>
              <PopoverTrigger asChild>
                <button type="button" aria-pressed={staged ? stagedPickedDate : pickedDate} className={panelChipClass(staged ? stagedPickedDate : pickedDate)}>
                  <CalendarDays className="h-4 w-4" /> {(staged ? stagedPickedDate : pickedDate) ? (staged ? stagedWhenLabel : whenLabel) : 'Pick a date'}
                </button>
              </PopoverTrigger>
              <PopoverContent className="z-[100] w-auto p-0" align="start">
                <Calendar
                  mode="single"
                  selected={(staged ? stagedPickedDate : pickedDate) ? new Date(`${(staged?.when ?? when)}T12:00:00`) : undefined}
                  disabled={today ? { before: new Date(`${today}T00:00:00`) } : undefined}
                  onSelect={(d) => {
                    if (!d) return
                    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
                    if (staged) stagedLeadPick(iso)
                    else {
                      onRange('', '')
                      setWhen(iso)
                    }
                    setCalOpenMobile(false)
                  }}
                  initialFocus
                />
              </PopoverContent>
            </Popover>
              )}
              showReset={!isDefaultLocal}
              onReset={staged ? resetStaged : onResetFilters}
              onApply={applyStaged}
              omitFooter
            />
          </FilterSheet>
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5 text-sm text-muted-foreground sm:px-5" aria-live="polite">
            <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-free" />
            <p><span className="font-semibold text-foreground">{items ? items.length : '…'}</span> listings · {whenLabel}{suburb ? ` · ${suburb}` : ''}{pickedLabels.length ? ` · ${pickedLabels.join(', ')}` : ''}{searching ? ` · “${searching}”` : ''}</p>
            {suburb && (
              <button type="button" onClick={() => toggleSuburb(suburb)} aria-pressed={isFollowed(follows, city, suburb)} className="ml-auto inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-primary hover:bg-primary/10">
                {isFollowed(follows, city, suburb) ? <Check className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
                {isFollowed(follows, city, suburb) ? `Following ${suburb}` : `Follow ${suburb}`}
              </button>
            )}
          </div>

          {mode === 'map' && (
            <div className="px-3 pb-4 pt-1 sm:px-4">
              {!items ? (
                <div className="space-y-2">{[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-muted" />)}</div>
              ) : mapPins.length > 0 ? (
                <MapView filters={QUIET_FILTERS} searchQuery="" city={city} eventsOverride={mapPins} countsOverride={{ pinned: mapPins.length, total: mapScopeTotal, unpinned: mapScopeTotal - mapPins.length }} countNoun="listings" />
              ) : (
                <p className="text-sm text-muted-foreground">No pins for this filter yet. The list still has the goods.</p>
              )}
            </div>
          )}

          {mode !== 'map' && error && (
            <div className="p-6 text-sm">
              <p>{error}</p>
              {onRetry && <button type="button" onClick={onRetry} className="mt-3 inline-flex h-11 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground">Try again</button>}
            </div>
          )}
          {mode !== 'map' && !items && !error && <div className="mt-4 space-y-2 px-3 sm:px-4">{[0, 1, 2].map((i) => <div key={i} className="h-16 animate-pulse rounded-xl bg-muted" />)}</div>}
          {mode !== 'map' && items && !items.length && !error && searching && <SearchEmpty query={searching} city={city} onClear={clearQuery} onList={onList} centered flat />}
          {mode !== 'map' && items && !items.length && !error && !searching && (
            <div className="p-6">
              <p className="font-display text-h3">Nothing listed{categories.length ? ` under ${typesLabel}` : ''} for {city} {whenLabel} yet.</p>
              <p className="mt-1 text-sm text-muted-foreground">Try a wider window, or be the neighbour who puts the first thing on the noticeboard.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" onClick={() => { setCategories([]); onRange('', ''); setWhen('30') }} className="h-11 rounded-full bg-muted px-4 text-sm font-semibold">Widen the search</button>
                <button type="button" onClick={onList} className="h-11 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground">Add yours</button>
              </div>
            </div>
          )}
          {mode !== 'map' && items && !items.length && !error && !searching && (
            <div className="p-8 text-center">
              <p className="font-display text-lg font-bold">The noticeboard’s quiet for {city} {whenLabel}.</p>
              <p className="mt-1 text-sm text-muted-foreground">Clear a filter, open Peep, or list the thing you already know about.</p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button type="button" onClick={() => { setCategories([]); onRange('', ''); setWhen('30') }} className="h-11 rounded-full bg-muted px-4 text-sm font-semibold">Next 30 days</button>
                <Link href={`/${citySlug(city)}`} className="inline-flex h-11 items-center rounded-full bg-muted px-4 text-sm font-semibold">Back to what’s on</Link>
              </div>
            </div>
          )}

          {mode === 'board' && ordered.length > 0 && (
            <div>
              {ordered.map(([day, rows]) => {
                const open = !closed[day]
                const shown = more[day] ? rows : rows.slice(0, PREVIEW)
                const hidden = rows.length - shown.length
                return (
                  <section key={day}>
                    <GroupBar label={dayLabel(day, today)} count={rows.length} open={open} onToggle={() => setClosed((current) => ({ ...current, [day]: open }))} />
                    {open && (
                      <div className="vp-board-grid is-local">
                        {shown.map((ev) => <BoardCard key={rowKey(ev)} ev={ev} hot={hotKey === rowKey(ev)} onHot={setHotKey} saved={isSaved(localFeedSaveId(ev))} onSave={() => save(ev)} onOpen={() => openListing(ev.href)} />)}
                      </div>
                    )}
                    {open && hidden > 0 && (
                      <div className="flex justify-center border-t border-border px-4 py-3">
                        <button type="button" onClick={() => setMore((current) => ({ ...current, [day]: true }))} className="h-10 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground">See all {rows.length} events</button>
                      </div>
                    )}
                  </section>
                )
              })}
            </div>
          )}

          {mode === 'list' && (
            <div className="vp-local-list-shell">
              <BoardHeadings />
              {ordered.map(([day, rows]) => {
                const open = !closed[day]
                const shown = more[day] ? rows : rows.slice(0, PREVIEW)
                const hidden = rows.length - shown.length
                return (
                  <div key={day}>
                    <GroupBar label={dayLabel(day, today)} count={rows.length} open={open} onToggle={() => setClosed((current) => ({ ...current, [day]: open }))} />
                    {open && shown.map((ev) => {
                      const key = rowKey(ev)
                      const board = toBoardEvent(ev)
                      return (
                        <div key={key} data-row={key} onMouseEnter={() => setHotKey(key)} onMouseLeave={() => setHotKey(null)}>
                          <BoardRow
                            ev={board}
                            status={getStatus(board, ev.date, today, nowMinutes)}
                            saved={isSaved(localFeedSaveId(ev))}
                            onToggleSave={() => save(ev)}
                            active={hotKey === key}
                          />
                        </div>
                      )
                    })}
                    {open && hidden > 0 && (
                      <div className="flex justify-center border-t border-border px-4 py-3">
                        <button type="button" onClick={() => setMore((current) => ({ ...current, [day]: true }))} className="h-10 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground">See all {rows.length} events</button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </BrowsePanel>
      </section>

      <section className="mt-12 rounded-3xl bg-gradient-to-br from-primary/15 via-card to-accent/15 p-6 sm:p-8">
        <h2 className="font-display text-h2">Got something happening?</h2>
        <p className="mt-2 max-w-2xl text-muted-foreground">Big community event or little neighbourhood find? There’s a place for it on VibePeep. Garage sales, fundraisers, school fetes, markets and pop-ups are all welcome, and it’s free to add yours.</p>
        <button type="button" onClick={onList} className="mt-4 inline-flex h-12 items-center gap-1.5 rounded-full bg-primary px-5 text-base font-semibold text-primary-foreground">
          <Plus className="h-4 w-4" />List your thing free
        </button>
      </section>
    </div>
  )
}

function SearchEmpty({ query, city, onClear, onList, centered, flat }: { query: string; city: string; onClear: () => void; onList: () => void; centered?: boolean; flat?: boolean }) {
  return (
    <div className={cn(flat ? 'px-4 py-8 text-center' : 'mt-4 rounded-2xl border border-border bg-card p-6', !flat && centered && 'p-8 text-center')}>
      <p className="font-display text-lg font-bold">Nothing on the local board matches “{query}” in {city}.</p>
      <p className="mt-1 text-sm text-muted-foreground">Clear the search to see what’s listed here.</p>
      <div className={cn('mt-4 flex flex-wrap gap-2', centered && 'justify-center')}>
        <button type="button" onClick={onClear} className="h-11 rounded-full bg-muted px-4 text-sm font-semibold">Clear search</button>
        <button type="button" onClick={onList} className="h-11 rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground">Add yours</button>
      </div>
    </div>
  )
}

function CategoryButton({ tile, on, onPick }: { tile: LocalTile; on: boolean; onPick: () => void }) {
  return (
    <button type="button" aria-pressed={on} aria-label={tile.label} onClick={onPick} className={cn('flex w-[8.5rem] shrink-0 snap-start flex-col overflow-hidden rounded-2xl border border-border bg-card text-left shadow-sm transition min-[1100px]:h-full min-[1100px]:w-auto min-[1100px]:min-w-0', on && 'ring-2 ring-primary ring-offset-2 ring-offset-background')}>
      <MascotFrame tile={tile} className="aspect-[5/4] w-full shrink-0" />
      <span className="flex min-h-control items-center justify-center px-1 text-center text-caption font-semibold leading-tight">{tile.label}</span>
    </button>
  )
}

/**
 * The place a row should name for this item. Imported Local listings store
 * the city name as their suburb and the real place as the address, so naming
 * the suburb renders as "TBA" on the row; the detail page shows the address.
 * Community events name their venue instead. Mirrors localToBoard in
 * lib/local-shared. Used by the row, the itinerary add and the save snapshot
 * so all three agree.
 */
export function localItemVenue(ev: LocalItem): { venueName: string; venueAddress: string | null } {
  if (ev.kind === 'community') return { venueName: ev.venueName || ev.suburb || ev.title, venueAddress: ev.venueAddress ?? null }
  return { venueName: ev.address || ev.suburb || ev.title, venueAddress: ev.address ?? null }
}

const STATE_NAME = /^(new south wales|victoria|queensland|western australia|south australia|tasmania|northern territory|australian capital territory)$/i

/**
 * The suburb a row should print for this item. The feed's stored suburb is
 * usually the real one; when it is a state or city name (an import
 * artefact) it is worse than useless, so the row falls back to parsing
 * the suburb out of the address, which is what BoardRow does with null.
 */
function rowSuburb(ev: LocalItem): string | null {
  const stored = (ev.suburb ?? '').trim()
  if (!stored || STATE_NAME.test(stored) || isGenericPlaceName(stored)) return null
  return stored
}

function toBoardEvent(ev: LocalItem): BoardEvent {
  const section = sectionByKey(ev.section)
  const place = localItemVenue(ev)
  return {
    id: ev.id,
    title: ev.title,
    description: ev.blurb ?? null,
    date: ev.date,
    endDate: null,
    time: ev.time,
    endTime: ev.endTime ?? null,
    venueName: place.venueName,
    venueAddress: place.venueAddress,
    // The item's real suburb (R-35): BoardRow used to receive null here
    // and re-parse a "suburb" out of the address — for an address like
    // "Beare Park, 16 Esplanade" that parse returns the venue's own name,
    // so the row printed the venue twice ("Beare Park, 16 Esplanade ·
    // Beare Park"). With the suburb carried through, the row reads
    // venue once, then the suburb.
    suburb: rowSuburb(ev),
    category: section?.boardCategory ?? 'Community',
    // The Local section key rides along so the map popup's picture
    // resolves from the section (its holding scene), not the board
    // category the pin and the row type are keyed to.
    section: ev.section,
    // BoardRow's Type column reads subTags[0] before the category. On
    // Local surfaces the one classification is the section's own label
    // (the standing one-label rule: picks rail, board cards, peek, detail,
    // Saved and the map popup all carry it), so the section's short label
    // leads, with the section's own subTags kept behind it.
    subTags: [...new Set([section?.short, ...(section?.subTags ?? [])].filter((t): t is string => !!t))],
    isLGBTI: false,
    isFree: ev.isFree,
    price: ev.price,
    ticketUrl: null,
    city: ev.city,
    latitude: ev.lat ?? null,
    longitude: ev.lng ?? null,
    status: ev.status,
    href: ev.href || '/local',
    imageUrl: ev.imageUrl,
  }
}

function BoardCard({ ev, hot, onHot, saved, onSave, onOpen }: { ev: LocalItem; hot: boolean; onHot: (key: string | null) => void; saved: boolean; onSave: () => void; onOpen: () => void }) {
  const section = sectionByKey(ev.section)
  const status = isCancelledStatus(ev.status) ? 'Cancelled' : ev.status === 'POSTPONED' ? 'Postponed' : ''
  const when = formatBoardRange({ date: ev.date, time: ev.time, endTime: ev.endTime, city: ev.city })
  const price = listPriceLabel(ev.isFree, ev.price)
  const place = listPlaceLine([ev.suburb, status, ev.venue ? 'Venue' : ''].filter(Boolean).join(' · '), when.endNote)
  return (
    <ListingBoardCard
      rowId={rowKey(ev)}
      title={ev.title}
      href={ev.href || '/local'}
      imageUrl={ev.imageUrl}
      imageCategory={ev.section}
      venue={place}
      tag={section?.short ?? 'Local'}
      accent={ACCENT[ev.section] ?? '#ea580c'}
      priceText={price.text}
      priceKind={price.kind}
      when={when}
      icon={categoryIcon(section?.boardCategory ?? 'Community')}
      hot={hot}
      onHot={(on) => onHot(on ? rowKey(ev) : null)}
      onOpen={onOpen}
      actions={(
        <>
          <SaveButton variant="bare" saved={saved} onClick={onSave} label={saved ? `Remove ${ev.title} from saved` : `Save ${ev.title}`} />
          <LocalPlus ev={ev} bare />
        </>
      )}
    />
  )
}

function LocalPlus({ ev, onMedia = false, bare = false }: { ev: LocalItem; onMedia?: boolean; bare?: boolean }) {
  return (
    <ItineraryButton
      lineup={!onMedia && !bare}
      compact={onMedia}
      bare={bare}
      surface="local"
      event={{
        id: ev.id,
        title: ev.title,
        date: ev.date,
        time: ev.time,
        venueName: localItemVenue(ev).venueName,
        venueAddress: localItemVenue(ev).venueAddress,
        suburb: ev.suburb,
        city: ev.city,
        href: ev.href || '/local',
        lat: ev.lat,
        lng: ev.lng,
        imageUrl: ev.imageUrl,
      }}
      className={bare ? undefined : onMedia ? "h-11 w-11" : "grid h-11 w-11 place-items-center rounded-full p-0"}
    />
  )
}
