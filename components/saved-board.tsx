'use client'

import { useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import Link from 'next/link'
import { Bell, BellOff, LayoutList, Map as MapIcon, MapPin } from 'lucide-react'
import { CalendarCheckIcon, CalendarPlusIcon } from '@/components/calendar-plus-icon'
import { SegmentedControl } from '@/components/ui/segmented-control'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { CtaBanner } from '@/components/cta-banner'
import { AddToCollection, CollectionsPanel, collectionEventFrom } from '@/components/collections-panel'
import { FollowedVenues } from '@/components/followed-venues'
import { PlanningExplainer } from '@/components/planning-explainer'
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
import { isLocalSaveId, savedWhenParts, sortSavedSoonest } from '@/lib/saved-scope'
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
type ResultsView = 'list' | 'map'

const located = (ev: SavedEvent) => ev.latitude != null && ev.longitude != null && coordsFitCity(ev.latitude, ev.longitude, ev.city)

function weekendKeys(today: string) {
  const day = new Date(`${today}T00:00:00Z`).getUTCDay()
  const satOffset = day === 6 ? 0 : day === 0 ? -1 : 6 - day
  const sat = addDays(today, satOffset)
  return [sat, addDays(sat, 1)]
}

export function SavedBoard({ today, nowMinutes, onBrowse }: { today: string | null; nowMinutes: number; onBrowse: () => void }) {
  const { saved, isSaved, toggle, signedIn, reminderOn, toggleReminder } = useSaved()
  void nowMinutes
  const itinerary = useItinerary()
  const [tab, setTab] = useState<Tab>('all')
  const [resultsView, setResultsView] = useState<ResultsView>('list')
  const [focusId, setFocusId] = useState<string | null>(null)

  useEffect(() => {
    try {
      const remembered = sessionStorage.getItem('vp-saved-view')
      if (remembered === 'list' || remembered === 'map') setResultsView(remembered)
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
  const weekendEvents = useMemo(() => sorted.filter((ev) => weekend.includes(ev.date.slice(0, 10))), [sorted, weekend])
  const visible = useMemo(() => (tab === 'weekend' ? weekendEvents : tab === 'past' ? [] : sorted), [tab, weekendEvents, sorted])
  const pins = useMemo(() => visible.filter(located), [visible])

  useEffect(() => {
    if (resultsView !== 'list' || !focusId) return
    document.getElementById(`saved-${focusId}`)?.scrollIntoView({ block: 'center' })
  }, [resultsView, focusId])

  const tabs: { key: Tab; label: string; count?: number }[] = [
    { key: 'all', label: 'All saved', count: saved.length },
    { key: 'upcoming', label: 'Coming up', count: saved.length },
    { key: 'weekend', label: 'This weekend', count: weekendEvents.length },
    { key: 'past', label: 'Past events' },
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

  if (!signedIn) {
    const deviceSaves = sorted.length
    return (
      <div className="mb-10">
        {/* R-14: one compact header, the ask inside the first viewport,
            and the visitor's real device saves as the preview — no
            mascot stack, no fake example collections. */}
        <section className="rounded-card bg-card px-5 py-6 shadow-vp-md sm:px-8 sm:py-8">
          <h1 className="font-display text-h2 font-bold tracking-tight">
            {deviceSaves > 0 ? 'Your saves are on this device.' : 'Save events. Get them on every device.'}
          </h1>
          <p className="mt-2 max-w-[var(--vp-measure)] text-body text-muted-foreground">
            {deviceSaves > 0
              ? `${deviceSaves === 1 ? 'One save lives' : `${deviceSaves} saves live`} in this browser for now. Create a free account and they’ll move into it — on every device, with a reminder the day before.`
              : 'Tap the bookmark on anything you like and it starts here, on this device. A free account keeps your keepers on every device, with a reminder the day before.'}
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <Button asChild size="md"><Link href="/signup?next=/saved">Create free account</Link></Button>
            <Button type="button" size="md" variant="outline" onClick={onBrowse}>{COPY.browse}</Button>
          </div>
        </section>
        {deviceSaves === 0 && <PlanningExplainer />}
        {deviceSaves > 0 && (
          <div className="vp-card-grid mt-[var(--vp-card-gap)] grid-cols-[repeat(auto-fill,minmax(min(100%,var(--vp-card-min)),1fr))]">
            {sorted.map((ev) => (
              <SavedCard key={ev.id} {...cardProps(ev)} />
            ))}
          </div>
        )}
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

  // The next thing on gets the hero card (R-47); the grid holds the rest.
  const heroEvent = resultsView === 'list' && (tab === 'all' || tab === 'upcoming') && visible.length > 0 ? visible[0] : null
  const gridEvents = heroEvent ? visible.slice(1) : visible

  return (
    <div className="mb-10">
      <PageHero variant="saved">
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex gap-2 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Saved">
            {tabs.map((item) => (
              <Chip key={item.key} onDark pressed={tab === item.key} onClick={() => setTab(item.key)}>
                {item.label}{saved.length > 0 && item.count != null ? ` (${item.count})` : ''}
              </Chip>
            ))}
          </div>
          <SegmentedControl value={resultsView} onChange={chooseView} label="List or map" className="bg-white/90" options={[{ key: 'list', text: 'List', Icon: LayoutList }, { key: 'map', text: 'Map', Icon: MapIcon }]} />
        </div>
      </PageHero>

      {saved.length === 0 && <PlanningExplainer />}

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
      ) : tab === 'past' ? (
        <p className="mt-[var(--vp-card-gap)] rounded-2xl border border-dashed border-border bg-muted/40 px-4 py-6 text-sm text-muted-foreground">The ones that have been. We’ll line them up here.</p>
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

      <FollowedVenues />

      <CollectionsPanel />

      <CtaBanner
        tone="card"
        title="Looking for more to save?"
        lede="The good stuff is still out there."
        action={<Button type="button" size="md" onClick={onBrowse}>{COPY.browse}</Button>}
      />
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
  const { ev, today, weekend, saved, active, onSave } = props
  const price = formatPrice(ev.isFree, ev.price, ev.priceMin, ev.priceMax)
  const when = whenLine(ev, today)
  const suburb = displaySuburb(ev.suburb, ev.venueAddress, ev.city)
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
  const suburb = displaySuburb(ev.suburb, ev.venueAddress, ev.city)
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
