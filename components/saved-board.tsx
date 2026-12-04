'use client'

import { useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { Bell, BellOff, ChevronDown, LayoutGrid, LayoutList, Map as MapIcon, MapPin } from 'lucide-react'
import { CalendarCheckIcon, CalendarPlusIcon } from '@/components/calendar-plus-icon'
import { ViewToggle } from '@/components/view-toggle'
import { BoardRow, getStatus } from '@/components/board-row'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { CtaBanner } from '@/components/cta-banner'
import { AddToCollection, CollectionsPanel, collectionEventFrom } from '@/components/collections-panel'
import { FollowedVenues } from '@/components/followed-venues'
import { PlanningExplainer } from '@/components/planning-explainer'
import { ExampleCardLatch } from '@/components/example-card'
import { SaveButton } from '@/components/save-button'
import { EventImage } from '@/components/event-image'
import { PageHero } from '@/components/page-hero'
import { EmptyState } from '@/components/ui/empty-state'
import { useSaved, type SavedEvent } from '@/lib/saved'
import { isHistoryNav } from '@/lib/scroll-memory'
import { eventToItem, useItinerary } from '@/lib/itinerary'
import { addDays, formatPrice } from '@/lib/board'
import { COPY } from '@/lib/copy'
import { formatDate } from '@/lib/format'
import { formatVenueLine } from '@/lib/place'
import { notifyAddedToItinerary, notifyRemovedFromItinerary } from '@/lib/notify'
import { boardClockLine } from '@/lib/listing-window'
import { displayTitle } from '@/lib/display-public'
import { isLocalSaveId, isSavedEvent, nextUpSave, partitionSaved, savedWhenParts, sortSavedSoonest } from '@/lib/saved-scope'
import { displaySuburb, tidyVenueName } from '@/lib/cities'
import { coordsFitCity } from '@/lib/travel'
import { eventPath } from '@/lib/seo'
import { cn } from '@/lib/utils'
import type { FilterState } from '@/components/filter-panel'

const MapView = dynamic(() => import('@/components/map-view').then((m) => m.MapView), {
  ssr: false,
  loading: () => <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Unfolding the map…</div>,
})

const QUIET_FILTERS: FilterState = { category: '', categories: [], subTags: [], suburb: '', isFree: false, isLGBTI: false, dateFrom: '', dateTo: '', datePreset: '' }
type Tab = 'all' | 'upcoming' | 'weekend' | 'past'
type ResultsView = 'list' | 'board' | 'map'

// The Saved hero's view options, shared by the toggle's two mounts
// (phone icon-only form and the labelled form from sm up — see the
// control row in the signed-in render below).
const VIEW_OPTIONS: { key: ResultsView; text: string; Icon: typeof LayoutList }[] = [
  { key: 'list', text: 'List', Icon: LayoutList },
  { key: 'board', text: 'Board', Icon: LayoutGrid },
  { key: 'map', text: 'Map', Icon: MapIcon },
]

const located = (ev: SavedEvent) => ev.latitude != null && ev.longitude != null && coordsFitCity(ev.latitude, ev.longitude, ev.city)

function weekendKeys(today: string) {
  const day = new Date(`${today}T00:00:00Z`).getUTCDay()
  const satOffset = day === 6 ? 0 : day === 0 ? -1 : 6 - day
  const sat = addDays(today, satOffset)
  return [sat, addDays(sat, 1)]
}

export function SavedBoard({ today, nowMinutes, onBrowse }: { today: string | null; nowMinutes: number; onBrowse: () => void }) {
  const { allSaved, toggle, signedIn, reminderOn, toggleReminder, loaded: savedLoaded } = useSaved()
  // Audit v4 H1: the board reads the account's full save list (past
  // saves included) and partitions it below — useSaved's `saved` list
  // keeps its finished-event filter for every other surface. isSaved
  // is judged against this same full list, so a past save's row still
  // reads as saved in its Past saves grouping.
  const saved = allSaved
  const isSaved = (id: string, seriesKey?: string | null) => isSavedEvent(saved, id, seriesKey)
  const itinerary = useItinerary()
  const [tab, setTab] = useState<Tab>('all')
  // The default view is the compact list (audit v3 H6): the shared 92px
  // list row, with Board — the image cards — as the opt-in visual mode.
  const [resultsView, setResultsView] = useState<ResultsView>('list')
  const [focusId, setFocusId] = useState<string | null>(null)
  const [pastOpen, setPastOpen] = useState(false)
  // One "now" for the whole render pass, taken at mount: the past /
  // upcoming partition and the NEXT UP pick both judge against it.
  const [now] = useState(() => new Date())

  useEffect(() => {
    try {
      const remembered = sessionStorage.getItem('vp-saved-view')
      if (remembered === 'list' || remembered === 'board' || remembered === 'map') setResultsView(remembered)
    } catch {}
  }, [])

  // A fresh navigation here (tab tap, link) starts at the top. The board and
  // Saved share one layout, so without this the board's deeper scroll position
  // carries over the view swap and the shorter saved page clamps it to the
  // bottom (E2E-29). A history return (Back) keeps its remembered position —
  // scroll-memory restores that itself.
  useEffect(() => {
    if (!isHistoryNav()) window.scrollTo(0, 0)
  }, [])
  const chooseView = (next: ResultsView) => {
    setResultsView(next)
    try { sessionStorage.setItem('vp-saved-view', next) } catch {}
  }

  const weekend = useMemo(() => (today ? weekendKeys(today) : []), [today])
  // Soonest first, always (B10 / R-47): tonight leads, next year trails.
  const sorted = useMemo(() => sortSavedSoonest(saved), [saved])
  // Audit v3 H6: a save whose end time has passed leaves Coming up for
  // the collapsed Past saves section — it is excluded from the Coming up
  // count and can never be NEXT UP. Display partitioning only; what is
  // stored does not change.
  const { upcoming, past } = useMemo(() => partitionSaved(sorted, now), [sorted, now])
  // NEXT UP is the earliest upcoming save whose start is still ahead;
  // a save that is on now is upcoming, but it is not next up. A
  // tombstone (audit v5 H1 — the listing is no longer public) is never
  // NEXT UP: it renders as its minimal row in its grouping instead.
  const nextUp = useMemo(() => nextUpSave(upcoming.filter((ev) => !ev.unlisted), now), [upcoming, now])
  const weekendEvents = useMemo(() => upcoming.filter((ev) => weekend.includes(ev.date.slice(0, 10))), [upcoming, weekend])
  const visible = useMemo(() => (tab === 'weekend' ? weekendEvents : tab === 'past' ? past : upcoming), [tab, weekendEvents, upcoming, past])
  const pins = useMemo(() => visible.filter(located), [visible])

  useEffect(() => {
    if (resultsView === 'map' || !focusId) return
    document.getElementById(`saved-${focusId}`)?.scrollIntoView({ block: 'center' })
  }, [resultsView, focusId])

  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: 'all', label: 'All saved', count: saved.length },
    { key: 'upcoming', label: 'Coming up', count: upcoming.length },
    { key: 'weekend', label: 'This weekend', count: weekendEvents.length },
    { key: 'past', label: 'Past saves', count: past.length > 0 ? past.length : undefined },
  ]

  const cardProps = (ev: SavedEvent) => ({
    ev,
    today,
    weekend: weekend.includes(ev.date.slice(0, 10)),
    saved: isSaved(ev.id, ev.seriesKey),
    inPlan: itinerary.has(ev.id),
    active: focusId === ev.id,
    onSave: () => toggle(ev),
    onPlan: () => {
      if (itinerary.has(ev.id)) { itinerary.remove(ev.id); notifyRemovedFromItinerary(); return }
      itinerary.add(eventToItem(ev))
      notifyAddedToItinerary()
    },
    onMap: located(ev) ? () => { setFocusId(ev.id); chooseView('map') } : undefined,
    // Local listings live only on this device and never join the
    // reminder mail, so they get no toggle — a control that cannot
    // work is worse than none.
    reminder: signedIn && !isLocalSaveId(ev.id) ? { on: reminderOn(ev), onToggle: () => { void toggleReminder(ev) } } : undefined,
  })

  const pastSection = past.length > 0 && tab !== 'past' ? (
    <section className="mt-[var(--vp-card-gap)]" aria-label="Past saves">
      <button
        type="button"
        aria-expanded={pastOpen}
        onClick={() => setPastOpen((open) => !open)}
        className="flex min-h-11 w-full items-center gap-3 rounded-card border border-border bg-card px-4 py-2 text-left"
      >
        <span className="font-semibold text-sm">Past saves</span>
        <span className="font-mono text-xs text-muted-foreground">{past.length} {past.length === 1 ? 'event' : 'events'}</span>
        <span className="h-px flex-1 bg-primary/25" />
        <ChevronDown className={cn('h-4 w-4 text-primary transition-transform', pastOpen && 'rotate-180')} aria-hidden />
      </button>
      {pastOpen && (
        <div className="mt-[var(--vp-card-gap)]">
          <SavedRows events={past} today={today} nowMinutes={nowMinutes} isSaved={isSaved} onToggleSave={toggle} activeId={focusId} />
        </div>
      )}
    </section>
  ) : null

  if (!signedIn) {
    const deviceSaves = sorted.length
    return (
      <div className="mb-10">
        {/* R-14: one compact header, the ask inside the first viewport,
            and the visitor's real device saves as the preview — no
            mascot stack, no fake example collections. */}
        <section className="rounded-card bg-card px-5 py-6 shadow-vp-md sm:px-8 sm:py-8">
          <h1 className="font-display text-h1 font-bold tracking-tight">
            {deviceSaves > 0 ? 'Your saves are on this device.' : 'Save events. Get them on every device.'}
          </h1>
          <p className="mt-2 max-w-[var(--vp-measure)] text-body text-muted-foreground">
            {deviceSaves > 0
              ? `${deviceSaves === 1 ? 'One save lives' : `${deviceSaves} saves live`} in this browser for now. Join free and they’ll move into it — on every device, with a reminder the day before.`
              : 'Tap the bookmark on anything you like and it starts here, on this device. A free account keeps your keepers on every device, with a reminder the day before.'}
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button asChild size="md"><Link href="/signup?next=/saved">Join free</Link></Button>
            <Button type="button" size="md" variant="outline" onClick={onBrowse}>{COPY.browse}</Button>
          </div>
        </section>
        {deviceSaves === 0 && <PlanningExplainer surface="saved" ready={savedLoaded} />}
        <ExampleCardLatch surface="saved" hasRealItem={saved.length > 0} />
        {upcoming.length > 0 && (
          <div className="vp-card-grid mt-[var(--vp-card-gap)] grid-cols-[repeat(auto-fill,minmax(min(100%,var(--vp-card-min)),1fr))]">
            {upcoming.map((ev) => (
              <SavedCard key={ev.id} {...cardProps(ev)} />
            ))}
          </div>
        )}
        {pastSection}
        <CollectionsPanel showExamples={false} />
        <CtaBanner
          tone="card"
          title="Looking for more to save?"
          lede="The good stuff is still out there."
          action={<Button type="button" size="md" onClick={onBrowse}>{COPY.browse}</Button>}
        />
      </div>
    )
  }

  // The NEXT UP hero (R-47) belongs to Board mode and only to a save
  // whose start is still ahead; in List mode the same save leads the
  // rows under a NEXT UP eyebrow. The grid/rows hold the rest.
  const heroEvent = resultsView === 'board' && (tab === 'all' || tab === 'upcoming') && nextUp && visible.includes(nextUp) ? nextUp : null
  const gridEvents = heroEvent ? visible.filter((ev) => ev !== heroEvent) : visible
  const listEvents = resultsView === 'list' && (tab === 'all' || tab === 'upcoming') && nextUp && visible.includes(nextUp) ? visible.filter((ev) => ev !== nextUp) : visible

  return (
    <div className="mb-10">
      <PageHero variant="saved" slim={signedIn}>
        {/* One true row (owner decision 2026-12-04 — the B27
            restructure): the chip rail and the view toggle share a
            single row inside the slim hero; nothing wraps onto a
            second line and nothing overlaps. The rail takes the
            flexible width and keeps the standard rail edge treatment
            (audit v3 H6/H7): it snaps chip-by-chip so a chip never
            rests clipped mid-word, and its right edge fades where it
            overflows (the fade lifts at lg, where the rail fits its
            row beside the toggle). Audit v4 N11: in this one-row
            composition the phone rail window is ~206px — even a
            shortened "Upcoming (N)" label cannot fit whole beside
            "All saved (N)" and the gap (118 + 8 + ~115px > 206px),
            so the fade is the fix that works at every count width;
            it is widened to 3.5rem so a chip entering the fade reads
            unmistakably as scrollable overflow, not as a chip covered
            by the toggle. Audit v5 N6: the fade completed AT the rail's
            right edge, 12px from the toggle's left edge, so the clipped
            chip still read as fading UNDER the toggle. The mask now
            completes 1.5rem before the rail's edge (fade from 4rem to
            1.5rem out), so the fade finishes in clear hero space —
            36px clear of the toggle at both phone widths — and the
            first chip (125px, ending 66–72px from the rail's edge)
            stays fully opaque. Label shortening was re-measured and
            is still impossible: "All saved (20)" 125px + 8px gap +
            "Upcoming (10)" 131px = 264px against a 206px window at
            390px (191px at 375px). The row's structure is unchanged. The chips themselves are the
            standard Chip — flat-orange selected, the one treatment.
            The toggle sits beside the rail at its own natural
            width: at phone widths it takes the shared control's
            icon-only form (the browse row's phone form; the labels
            ride on aria), and from sm up the full labelled form
            renders. Both mounts are the one shared ViewToggle
            driving the same state, each hidden at the other's
            widths. */}
        <div className={`${signedIn ? 'mt-2' : 'mt-5'} flex items-center gap-3`}>
          <div className="flex min-w-0 flex-1 snap-x gap-2 overflow-x-auto [scrollbar-width:none] [mask-image:linear-gradient(to_right,black_calc(100%-4rem),transparent_calc(100%-1.5rem))] lg:[mask-image:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Saved">
            {tabs.map((item) => (
              <Chip key={item.key} onDark pressed={tab === item.key} onClick={() => setTab(item.key)} className="snap-start">
                {item.label}{saved.length > 0 && item.count != null ? ` (${item.count})` : ''}
              </Chip>
            ))}
          </div>
          <ViewToggle value={resultsView} onChange={chooseView} label="List, board or map" iconOnly className="sm:hidden" options={VIEW_OPTIONS} />
          <ViewToggle value={resultsView} onChange={chooseView} label="List, board or map" className="hidden sm:inline-flex" options={VIEW_OPTIONS} />
        </div>
      </PageHero>

      {saved.length === 0 && <PlanningExplainer surface="saved" ready={savedLoaded} />}
      <ExampleCardLatch surface="saved" hasRealItem={saved.length > 0} />

      {saved.length === 0 ? (
        resultsView === 'map' ? (
          <p className="mt-[var(--vp-card-gap)] rounded-card bg-card px-5 py-6 text-sm text-muted-foreground shadow-vp-md">Nothing with a pin yet. Save a night out and we’ll drop it on the map.</p>
        ) : (
          <EmptyState
            className="mt-[var(--vp-card-gap)]"
            size="page"
            mascot={false}
            title="Nothing saved. Yet."
            body="See something you love? Tap the bookmark and we’ll keep it here for you."
            action={<Button type="button" onClick={onBrowse}>Find something good.</Button>}
          />
        )
      ) : tab === 'past' && past.length === 0 ? (
        <p className="mt-[var(--vp-card-gap)] rounded-2xl border border-dashed border-border bg-muted/40 px-4 py-6 text-sm text-muted-foreground">Nothing here yet — saves move here once they’ve been and gone.</p>
      ) : visible.length === 0 ? (
        tab === 'weekend' && weekend.length === 2 ? (
          <EmptyState
            className="mt-[var(--vp-card-gap)]"
            size="page"
            mascot={false}
            title="Nothing saved for this weekend."
            body="None of your keepers land this Saturday or Sunday. The board, on the other hand, is full."
            action={{ href: `/?dateFrom=${weekend[0]}&dateTo=${weekend[1]}`, label: 'See what’s on this weekend' }}
          />
        ) : upcoming.length === 0 ? (
          <EmptyState
            className="mt-[var(--vp-card-gap)]"
            size="page"
            mascot={false}
            title="Nothing coming up."
            body="Everything you’ve saved has been and gone — your past saves are kept below."
          />
        ) : (
          <EmptyState
            className="mt-[var(--vp-card-gap)]"
            size="page"
            mascot={false}
            title="Nothing in this set."
            body="None of your saved events fall in this window. Try All saved, or come back when the weekend lands."
            action={<Button type="button" onClick={() => setTab('all')}>Try All saved</Button>}
          />
        )
      ) : resultsView === 'map' && pins.length === 0 ? (
        <p className="mt-[var(--vp-card-gap)] rounded-2xl border border-dashed border-border bg-muted/40 px-4 py-6 text-sm text-muted-foreground">None of these have a pin we trust, so the map’s sitting this one out.</p>
      ) : resultsView === 'map' ? (
        <div className="mt-4">
          {pins.length < visible.length && <p className="mb-2 text-sm text-muted-foreground">{visible.length - pins.length} of these haven’t got a spot on the map yet.</p>}
          <MapView filters={QUIET_FILTERS} searchQuery="" city="" bleed eventsOverride={pins} countsOverride={{ pinned: pins.length, total: visible.length, unpinned: visible.length - pins.length }} focusId={focusId} onSelect={setFocusId} countNoun="saved events" />
        </div>
      ) : resultsView === 'list' ? (
        <div className="mt-[var(--vp-card-gap)]">
          {listEvents !== visible && nextUp && (
            <>
              <p className="vp-eyebrow mb-2 text-primary">Next up</p>
              <div className="overflow-hidden rounded-card border border-border bg-card">
                <div id={`saved-${nextUp.id}`}>
                  <BoardRow ev={nextUp} status={getStatus(nextUp, nextUp.date.slice(0, 10), today, nowMinutes)} saved={isSaved(nextUp.id, nextUp.seriesKey)} onToggleSave={toggle} active={focusId === nextUp.id} />
                </div>
              </div>
            </>
          )}
          {listEvents.length > 0 && (
            <div className={listEvents !== visible && nextUp ? 'mt-[var(--vp-card-gap)]' : undefined}>
              <SavedRows events={listEvents} today={today} nowMinutes={nowMinutes} isSaved={isSaved} onToggleSave={toggle} activeId={focusId} />
            </div>
          )}
        </div>
      ) : (
        <>
          {heroEvent && <NextUpCard {...cardProps(heroEvent)} />}
          {gridEvents.length > 0 && (
            <div className="vp-card-grid mt-[var(--vp-card-gap)] grid-cols-[repeat(auto-fill,minmax(min(100%,var(--vp-card-min)),1fr))]">
              {gridEvents.map((ev) => (
                <SavedCard key={ev.id} {...cardProps(ev)} />
              ))}
            </div>
          )}
        </>
      )}

      {pastSection}

      <FollowedVenues />

      <CollectionsPanel hasRealSaves={saved.length > 0} />

      <CtaBanner
        tone="card"
        title="Looking for more to save?"
        lede="The good stuff is still out there."
        action={<Button type="button" size="md" onClick={onBrowse}>{COPY.browse}</Button>}
      />
    </div>
  )
}

/**
 * The compact default view (audit v3 H6): the shared Discover list row
 * (BoardRow — 92px on phones, the owner-settled Save / Add to Itinerary
 * glyph stack included) grouped under a heading per day, soonest first.
 * The full cards — reminder toggle, collections, remove — live in Board
 * mode; the row's own glyphs cover save and plan here.
 */
function SavedRows({ events, today, nowMinutes, isSaved, onToggleSave, activeId }: {
  events: SavedEvent[]
  today: string | null
  nowMinutes: number
  isSaved: (id: string, seriesKey?: string | null) => boolean
  onToggleSave: (ev: SavedEvent) => void
  activeId: string | null
}) {
  const groups: { key: string; rows: SavedEvent[] }[] = []
  for (const ev of events) {
    const key = ev.date.slice(0, 10)
    const last = groups[groups.length - 1]
    if (last && last.key === key) last.rows.push(ev)
    else groups.push({ key, rows: [ev] })
  }
  return (
    <div className="flex flex-col gap-[var(--vp-card-gap)]">
      {groups.map((group) => {
        const parts = today ? savedWhenParts(group.key, today) : { year: null, relative: null }
        return (
          <div key={group.key}>
            <p className="mb-2 flex items-baseline gap-2 px-1 text-sm font-semibold">
              <span>{formatDate(group.key, 'card')}{parts.year ? ` ${parts.year}` : ''}</span>
              {parts.relative && <span className="text-xs font-semibold text-primary">{parts.relative}</span>}
            </p>
            <div className="overflow-hidden rounded-card border border-border bg-card">
              {group.rows.map((ev) => (
                <div key={ev.id} id={`saved-${ev.id}`}>
                  {ev.unlisted ? (
                    <TombstoneRow ev={ev} onRemove={() => onToggleSave(ev)} />
                  ) : (
                    <BoardRow ev={ev} status={getStatus(ev, group.key, today, nowMinutes)} saved={isSaved(ev.id, ev.seriesKey)} onToggleSave={onToggleSave} active={activeId === ev.id} />
                  )}
                </div>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}

type CardProps = {
  ev: SavedEvent
  today: string | null
  weekend: boolean
  saved: boolean
  inPlan: boolean
  active: boolean
  onSave: () => void
  onPlan: () => void
  onMap?: () => void
  reminder?: { on: boolean; onToggle: () => void }
}

function whenLine(ev: SavedEvent, today: string | null) {
  const parts = today ? savedWhenParts(ev.date, today) : { year: null, relative: null }
  const date = formatDate(ev.date, 'card')
  return {
    label: `${date}${parts.year ? ` ${parts.year}` : ''} · ${boardClockLine(ev) || COPY.timeNotListed}`,
    chip: parts.relative ?? null,
  }
}

function ReminderToggle({ reminder, title }: { reminder: { on: boolean; onToggle: () => void }; title: string }) {
  return (
    <Button
      type="button"
      size="md"
      variant="outline"
      aria-pressed={reminder.on}
      aria-label={`Day-before reminder for ${title}: ${reminder.on ? 'on' : 'off'}`}
      onClick={reminder.onToggle}
      className={reminder.on ? 'border-primary/60 text-primary' : undefined}
    >
      {reminder.on ? <Bell className="h-4 w-4" aria-hidden /> : <BellOff className="h-4 w-4" aria-hidden />}
      Reminder {reminder.on ? 'on' : 'off'}
    </Button>
  )
}

function CardActions({ ev, inPlan, onPlan, onMap, onSave, reminder }: CardProps) {
  return (
    <div className="mt-auto flex flex-wrap gap-2 pt-2">
      <Button type="button" size="md" onClick={onPlan}>
        {inPlan ? <CalendarCheckIcon className="h-4 w-4" aria-hidden /> : <CalendarPlusIcon className="h-4 w-4" aria-hidden />} {inPlan ? COPY.onItinerary : COPY.addToItinerary}
      </Button>
      {reminder && <ReminderToggle reminder={reminder} title={ev.title} />}
      {onMap && <Button type="button" size="md" variant="outline" onClick={onMap}><MapPin className="h-4 w-4" /> Map</Button>}
      <AddToCollection event={collectionEventFrom(ev)} />
      <Button type="button" size="md" variant="outline" onClick={onSave}>Remove</Button>
    </div>
  )
}

function SavedCard(props: CardProps) {
  // Audit v5 H1: a tombstone (the listing is no longer public) renders
  // as its minimal card — never the full card, whose venue, price and
  // ticket link the API no longer sends for it.
  if (props.ev.unlisted) return <TombstoneCard {...props} />
  const { ev, today, weekend, saved, active, onSave } = props
  const price = formatPrice(ev.isFree, ev.price, ev.priceMin, ev.priceMax)
  const when = whenLine(ev, today)
  const suburb = displaySuburb(ev.suburb, ev.venueAddress, ev.city, ev.venueName)
  const venue = tidyVenueName(ev.venueName, ev.venueAddress, ev.city)
  const href = ev.href ?? eventPath(ev)
  return (
    <article id={`saved-${ev.id}`} className={cn('flex h-full flex-col overflow-hidden rounded-card border bg-card', active ? 'border-primary ring-2 ring-primary/40' : 'border-border')}>
      <Link href={href} scroll={false} className="relative block aspect-[4/3]">
        <EventImage src={ev.imageUrl} sourceWidth={ev.imageWidth} sourceHeight={ev.imageHeight} kind="card" alt="" sizes="(min-width: 1280px) 30vw, 100vw" category={ev.category} subTags={ev.subTags} slot="card" />
        <span className="vp-media-chip absolute bottom-3 left-3 z-10 rounded-full px-2 py-0.5 text-xs font-semibold">{when.chip ?? (weekend ? 'This weekend' : today && ev.date.slice(0, 10) < today ? 'Past' : 'Coming up')}</span>
      </Link>
      <div className="flex flex-1 flex-col gap-2 p-card">
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-display text-h3 leading-tight"><Link href={href} scroll={false} className="hover:text-primary">{displayTitle(ev.title)}</Link></h3>
          <SaveButton saved={saved} onClick={onSave} label={saved ? `Remove ${ev.title} from saved` : `Save ${ev.title}`} />
        </div>
        <p className="text-sm text-muted-foreground">{when.label}</p>
        <p className="text-sm">{formatVenueLine({ venueName: venue, suburb, city: ev.city })}</p>
        <p className="font-mono text-sm">{[price.prefix, price.value].filter(Boolean).join(' ')} · {ev.category}</p>
        <CardActions {...props} />
      </div>
    </article>
  )
}

/** The next saved event, featured (R-47): bigger art, the relative day up front, every action the grid cards carry. */
function NextUpCard(props: CardProps) {
  const { ev, today, saved, active, onSave } = props
  const price = formatPrice(ev.isFree, ev.price, ev.priceMin, ev.priceMax)
  const when = whenLine(ev, today)
  const suburb = displaySuburb(ev.suburb, ev.venueAddress, ev.city, ev.venueName)
  const venue = tidyVenueName(ev.venueName, ev.venueAddress, ev.city)
  const href = ev.href ?? eventPath(ev)
  return (
    <article id={`saved-${ev.id}`} className={cn('mt-[var(--vp-card-gap)] overflow-hidden rounded-card border bg-card shadow-vp-md sm:grid sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]', active ? 'border-primary ring-2 ring-primary/40' : 'border-border')}>
      <Link href={href} scroll={false} className="relative block aspect-[4/3] sm:aspect-auto sm:h-full sm:min-h-56">
        <EventImage src={ev.imageUrl} sourceWidth={ev.imageWidth} sourceHeight={ev.imageHeight} kind="card" alt="" sizes="(min-width: 640px) 40vw, 100vw" category={ev.category} subTags={ev.subTags} slot="card" />
        {when.chip && <span className="vp-media-chip absolute bottom-3 left-3 z-10 rounded-full px-2 py-0.5 text-xs font-semibold">{when.chip}</span>}
      </Link>
      <div className="flex flex-col gap-2 p-card sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <p className="vp-eyebrow text-primary">Next up</p>
          <SaveButton saved={saved} onClick={onSave} label={saved ? `Remove ${ev.title} from saved` : `Save ${ev.title}`} />
        </div>
        <h3 className="font-display text-h2 leading-tight"><Link href={href} scroll={false} className="hover:text-primary">{displayTitle(ev.title)}</Link></h3>
        <p className="text-body text-muted-foreground">{when.label}</p>
        <p className="text-body">{formatVenueLine({ venueName: venue, suburb, city: ev.city })}</p>
        <p className="font-mono text-sm">{[price.prefix, price.value].filter(Boolean).join(' ')} · {ev.category}</p>
        <CardActions {...props} />
      </div>
    </article>
  )
}

/**
 * Audit v5 H1 — the tombstone: a save whose listing is no longer
 * public. The API returns only the title and the timing for these
 * (app/api/me/saved tombstoneOf), so the row renders exactly that —
 * title + date + the plain fact — in the save's own grouping, with the
 * one action that still makes sense (taking the save back out). A
 * save can never again be counted by a chip and rendered nowhere.
 */
function TombstoneRow({ ev, onRemove }: { ev: SavedEvent; onRemove: () => void }) {
  return (
    <div className="flex min-h-[92px] items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate font-display text-h3 leading-tight">{displayTitle(ev.title)}</p>
        <p className="mt-1 text-sm text-muted-foreground">{formatDate(ev.date, 'card')} · This event is no longer listed</p>
      </div>
      <Button type="button" size="md" variant="outline" onClick={onRemove}>Remove</Button>
    </div>
  )
}

/** The Board-mode form of the tombstone: the minimal card. */
function TombstoneCard(props: CardProps) {
  const { ev, today, onSave } = props
  const when = whenLine(ev, today)
  return (
    <article id={`saved-${ev.id}`} className="flex h-full flex-col overflow-hidden rounded-card border border-border bg-card">
      <div className="flex flex-1 flex-col gap-2 p-card">
        <h3 className="font-display text-h3 leading-tight">{displayTitle(ev.title)}</h3>
        <p className="text-sm text-muted-foreground">{when.label}</p>
        <p className="text-sm text-muted-foreground">This event is no longer listed.</p>
        <div className="mt-auto flex flex-wrap gap-2 pt-2">
          <Button type="button" size="md" variant="outline" onClick={onSave}>Remove</Button>
        </div>
      </div>
    </article>
  )
}
