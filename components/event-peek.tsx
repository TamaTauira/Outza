'use client'

import { useEffect, useRef } from 'react'
import dynamic from 'next/dynamic'
import * as Dialog from '@radix-ui/react-dialog'
import { useRouter } from 'next/navigation'
import { ExternalLink, Share2, Tag, X } from 'lucide-react'
import { EventActionButton, eventActionRowClass } from '@/components/event-action-button'
import { EventDetails } from '@/components/event-details'
import { SaveButton } from '@/components/save-button'
import { SheetHandle, sheetCloseClass } from '@/components/ui/sheet'
import { AddToPlanButton } from '@/components/add-to-plan'
import { AddToCollection, collectionEventFrom } from '@/components/collections-panel'
import { EventImage, eventImageSizes } from '@/components/event-image'
import { eventPictureFrom } from '@/lib/images/display-spec'
import { EventReactions } from '@/components/event-reactions'
import { ItineraryButton } from '@/components/itinerary-button'
const VenueMap = dynamic(() => import('@/components/venue-map').then((mod) => mod.VenueMap), { ssr: false })
import { CATEGORIES, categoryInk } from '@/lib/categories'
import { cityDef, displaySuburb } from '@/lib/cities'
import { descriptionParagraphs } from '@/lib/description-text'
import { eventOutbound } from '@/lib/listing-link'
import { eventDetailPrice } from '@/lib/event-facts'
import { resolveEventEnded } from '@/lib/event-ended'
import { boardClockLine } from '@/lib/listing-window'
import { displayTitle } from '@/lib/display-public'
import { addressBesideVenue, mapsDirectionsUrl, placeLine } from '@/lib/place'
import { formatDate } from '@/lib/format'
import { useSaved, type SavedEvent } from '@/lib/saved'
import { fullPageNavigation } from '@/lib/full-page-nav'
import { cityPath, eventPath } from '@/lib/seo'
import Link from 'next/link'
import { shareEvent } from '@/app/events/[id]/_components/event-extras'
import { cn } from '@/lib/utils'

type PeekEvent = {
  id: string
  title: string
  description?: string | null
  date: string
  endDate?: string | null
  time?: string | null
  endTime?: string | null
  allDay?: boolean | null
  startsAt?: string | null
  endsAt?: string | null
  venueName?: string | null
  venueAddress?: string | null
  suburb?: string | null
  city?: string | null
  category?: string | null
  subTags?: string[] | null
  isFree?: boolean | null
  isLGBTI?: boolean | null
  price?: string | null
  priceMin?: number | null
  priceMax?: number | null
  imageUrl?: string | null
  imageWidth?: number | null
  imageHeight?: number | null
  imageColor?: string | null
  imageBlur?: string | null
  imageDisplay?: unknown
  imageAsset?: unknown
  latitude?: number | null
  longitude?: number | null
  ticketUrl?: string | null
  sourceUrl?: string | null
  organiserUrl?: string | null
  source?: string | null
  communityKey?: string | null
  seriesKey?: string | null
  // Carried by the shared event payload (lib/event-detail selects the
  // event's occurrences); the peek needs them for the same ended
  // determination the full page makes (P1-003).
  occurrences?: { startsAt: string; endsAt?: string | null; timezone?: string | null; allDay?: boolean | null; status?: string | null }[] | null
  quality?: { price?: { range?: string | null; fees?: string | null; freeNote?: string | null } | null } | null
}

/** Event opened over the page you were on. The address is the real event URL. */
export function EventPeek({ event, fullHref, surface }: { event: PeekEvent; fullHref?: string; surface?: string }) {
  const router = useRouter()
  const sheet = useRef<HTMLDivElement>(null)
  const drag = useRef<{ y: number; dy: number } | null>(null)
  const closing = useRef(false)
  const path = fullHref || eventPath(event)
  const { isSaved, toggle, signedIn } = useSaved()
  const saved = isSaved(event.id, event.seriesKey)
  const savedEvent: SavedEvent = {
    id: event.id,
    title: event.title,
    description: event.description ?? null,
    date: event.date,
    endDate: event.endDate ?? null,
    time: event.time ?? null,
    endTime: event.endTime ?? null,
    allDay: event.allDay ?? undefined,
    startsAt: event.startsAt ?? null,
    endsAt: event.endsAt ?? null,
    venueName: event.venueName ?? '',
    suburb: event.suburb ?? null,
    category: event.category ?? '',
    subTags: event.subTags ?? [],
    isLGBTI: !!event.isLGBTI,
    isFree: !!event.isFree,
    price: event.price ?? null,
    venueAddress: event.venueAddress,
    ticketUrl: event.ticketUrl ?? null,
    city: event.city ?? undefined,
    latitude: event.latitude,
    longitude: event.longitude,
    seriesKey: event.seriesKey ?? null,
  }

  const fallbackTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearFallback = () => {
    if (!fallbackTimer.current) return
    clearTimeout(fallbackTimer.current)
    fallbackTimer.current = null
  }

  const peekPathname = () => new URL(path, window.location.href).pathname

  // Fallback escape for a Back that goes nowhere. If Back goes nowhere (no
  // in-app history entry, a duplicated entry, or a router-state quirk) this
  // controlled-open dialog can never unmount, so every close affordance is
  // dead. If the peek is still mounted shortly after, escape with a hard
  // document load of the full page for this same URL — the pattern the 'Open
  // the full event page' link below already uses, because a same-path client
  // navigation is a no-op. Arming is shared by close() and the popstate
  // handler and is idempotent, so a second arm never stacks a second timer.
  // A popstate that lands on a DIFFERENT pathname means a Back is succeeding
  // (navigation to another page is under way), so it clears the timer; only
  // unmount or that clear may stop it. A popstate that lands on the SAME
  // pathname is the duplicate-entry dead end, so it arms the timer instead —
  // this also covers a browser Back pressed before any close affordance,
  // which latches `closing` and would otherwise leave the modal dead. At
  // fire time the pathname is re-checked: if it no longer matches the
  // peek's, a navigation (Back or an in-peek router.push) is already under
  // way and the fallback aborts rather than dragging the user back here.
  const armFallback = () => {
    if (fallbackTimer.current) return
    fallbackTimer.current = setTimeout(() => {
      fallbackTimer.current = null
      if (window.location.pathname !== peekPathname()) return
      const href = new URL(path, window.location.href).href
      if (fullPageNavigation(window.location.pathname, href) === 'reload') window.location.reload()
      else window.location.assign(href)
    }, 400)
  }

  const close = () => {
    if (closing.current) return
    closing.current = true
    router.back()
    armFallback()
  }

  useEffect(() => {
    const onPop = () => {
      closing.current = true
      if (window.location.pathname !== peekPathname()) clearFallback()
      else armFallback()
    }
    window.addEventListener('popstate', onPop)
    return () => { window.removeEventListener('popstate', onPop); clearFallback() }
  }, [])

  const city = cityDef(event.city)
  const suburb = displaySuburb(event.suburb, event.venueAddress, event.city, event.venueName)
  const where = placeLine({ ...event, suburb })
  const addressText = (event.venueAddress ?? '').trim()
  const venueLabel = (event.venueName ?? '').trim()
  const addressLine = addressBesideVenue(addressText, venueLabel)
  const placeTitle = venueLabel || where
  const dateLabel = formatDate(typeof event.date === 'string' ? event.date : new Date(event.date).toISOString(), 'long')
  const clock = boardClockLine(event)
  const cat = CATEGORIES.find((item) => item.name === event.category)
  const priced = eventDetailPrice({
    isFree: event.isFree,
    price: event.price,
    priceMin: event.priceMin,
    priceMax: event.priceMax,
    range: event.quality?.price?.range,
  })
  const tags = event.subTags ?? []
  const paragraphs = descriptionParagraphs(event.description)
  const outbound = eventOutbound(event)
  // P1-003: the same ended determination the full event page makes
  // (event-detail-client), from the same payload fields.
  const ended = resolveEventEnded({
    date: event.date,
    startsAt: event.startsAt,
    endDate: event.endDate,
    time: event.time,
    endTime: event.endTime,
    endsAt: event.endsAt,
    allDay: event.allDay,
    city: event.city,
  }, event.occurrences)
  const mapsHref = mapsDirectionsUrl({
    latitude: event.latitude,
    longitude: event.longitude,
    venueAddress: event.venueAddress,
    venueName: event.venueName,
    suburb,
    city: event.city,
  })

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!window.matchMedia('(max-width: 639px)').matches) return
    drag.current = { y: e.clientY, dy: 0 }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current || !sheet.current) return
    const dy = Math.max(0, e.clientY - drag.current.y)
    drag.current.dy = dy
    sheet.current.style.transform = `translateY(${dy}px)`
  }
  const onPointerUp = () => {
    const dy = drag.current?.dy ?? 0
    drag.current = null
    if (!sheet.current) return
    if (dy > 96) {
      close()
      return
    }
    sheet.current.style.transform = ''
  }

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) close() }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <Dialog.Content
          ref={sheet}
          aria-modal="true"
          aria-describedby="event-peek-summary"
          onCloseAutoFocus={(e) => {
            const link = document.querySelector<HTMLElement>(`a[href="${path}"], a[href^="${path}?"]`)
            if (!link) return
            e.preventDefault()
            link.focus()
          }}
          className={cn(
            'fixed z-[80] flex flex-col overflow-hidden bg-background text-foreground shadow-2xl outline-none',
            'vp-bottom-sheet inset-x-0 bottom-0 top-10 rounded-t-3xl',
            'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
            'data-[state=open]:slide-in-from-bottom data-[state=closed]:slide-out-to-bottom data-[state=closed]:duration-200 data-[state=open]:duration-300',
            'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-auto sm:max-h-[min(88dvh,860px)] sm:w-[min(56rem,calc(100vw-3rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-3xl',
            'sm:data-[state=open]:zoom-in-95 sm:data-[state=closed]:zoom-out-95 sm:data-[state=open]:slide-in-from-bottom-0 sm:data-[state=closed]:slide-out-to-bottom-0',
          )}
        >
          <SheetHandle
            className="sm:hidden"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
          />
          <Dialog.Close className={cn(sheetCloseClass, 'bg-black/70 text-white hover:bg-black sm:right-4 sm:top-4')} aria-label="Close">
            <X className="h-5 w-5" />
          </Dialog.Close>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
            <div className="relative aspect-[16/9] bg-background sm:aspect-[2/1]">
              <EventImage
                image={event.imageAsset as never}
                picture={eventPictureFrom(event)}
                src={event.imageUrl}
                sourceWidth={event.imageWidth}
                sourceHeight={event.imageHeight}
                kind="hero"
                alt={displayTitle(event.title)}
                sizes={eventImageSizes('sheet')}
                category={event.communityKey || event.category}
                subTags={event.subTags}
                slot="hero"
                wideSlot="peek-wide"
              />
              {event.isFree && <span className="vp-media-chip absolute left-3 top-3 z-10 rounded-lg bg-emerald-700 px-2.5 py-1 text-xs font-bold text-white">Free</span>}
            </div>
            <div className="space-y-4 px-4 py-4 sm:px-6 sm:py-5">
              <div className="flex flex-wrap gap-1.5">
                {event.category && (
                  <span className="rounded-md px-2.5 py-0.5 text-xs font-semibold" style={{ backgroundColor: cat?.color ?? '#c2410c', color: categoryInk(cat?.color ?? '#c2410c') }}>{event.category}</span>
                )}
                {tags.map((tag) => (
                  <span key={tag} className="rounded-md bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground"><Tag className="mr-1 inline h-3 w-3" />{tag}</span>
                ))}
              </div>
              {ended && (
                <div className="rounded-xl border border-border bg-card px-4 py-3" role="status">
                  <p className="font-display text-lg font-bold">This event has ended</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    It was on {dateLabel}{where ? ` · ${where}` : ''}. This page stays up, so a link from a message, a calendar or a share still opens.
                  </p>
                  <Link href={cityPath(city)} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-2">
                    See what’s on in {city.name}
                  </Link>
                </div>
              )}
              <Dialog.Title className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">{displayTitle(event.title)}</Dialog.Title>
              <p id="event-peek-summary" className="sr-only">{[dateLabel, clock, priced.label, where].filter(Boolean).join('. ')}</p>
              <EventDetails
                date={dateLabel}
                time={clock}
                timeZoneLabel={city.name}
                price={priced.label}
                priceNote={priced.kind === 'paid' && event.quality?.price?.freeNote ? (<span className="block">{event.quality.price.freeNote}</span>) : null}
                venue={placeTitle ? (
                  <>
                    <span className="font-medium">{placeTitle}</span>
                    {!addressLine && suburb && suburb.toLowerCase() !== placeTitle.toLowerCase() ? <span className="text-muted-foreground"> · {suburb}</span> : null}
                  </>
                ) : null}
                address={addressLine || null}
                directionsHref={placeTitle ? mapsHref : null}
                directionsLabel={`Directions to ${placeTitle || event.title}`}
              />
              {paragraphs.length > 0 && (
                <div className="space-y-2 text-sm leading-relaxed text-muted-foreground">
                  {paragraphs.slice(0, 4).map((paragraph) => <p key={paragraph.slice(0, 32)} className="whitespace-pre-line">{paragraph}</p>)}
                </div>
              )}
              <div className="relative h-64 overflow-hidden rounded-2xl border border-border bg-muted">
                <VenueMap
                  lat={event.latitude}
                  lng={event.longitude}
                  query={[event.venueAddress, event.venueName, suburb, event.city].filter(Boolean).join(', ')}
                  city={event.city}
                  color={cat?.color}
                  letter={event.category?.[0] ?? 'E'}
                  label={event.venueName || event.title}
                />
              </div>
              {!ended && <EventReactions eventId={event.id} signedIn={signedIn} />}
              <a
                href={path}
                onClick={(click) => {
                  click.preventDefault()
                  const href = click.currentTarget.href
                  if (fullPageNavigation(window.location.pathname, href) === 'reload') window.location.reload()
                  else window.location.assign(href)
                }}
                className="block text-center text-sm font-semibold text-primary underline underline-offset-2"
              >
                Open the full event page
              </a>
            </div>
          </div>
          <div className="shrink-0 space-y-2 border-t border-border bg-background px-4 py-3 sm:px-6">
            <div className={eventActionRowClass(ended)}>
              {!ended && <SaveButton saved={saved} onClick={() => toggle(savedEvent, surface)} variant="stack" />}
              {!ended && <ItineraryButton event={savedEvent} stack surface={surface} />}
              {!ended && <AddToPlanButton eventId={event.id} city={event.city} icon surface={surface} className="min-w-0" />}
              <EventActionButton icon={Share2} label="Share" onClick={() => shareEvent(event, surface)} />
            </div>
            {/* P1-004 (Option A): the same collection control the Saved
                board cards carry, in its own row under the action row —
                the moment a user has just saved is the moment filing it
                occurs to them. */}
            {!ended && (
              <div className="flex">
                <AddToCollection event={collectionEventFrom({ ...savedEvent, imageUrl: event.imageUrl ?? null, href: path })} />
              </div>
            )}
            {ended ? null : outbound ? (
              <a
                href={outbound.href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => {
                  const kind = outbound.kind === 'ticket' ? 'ticket' : 'info'
                  const body = new Blob([JSON.stringify({ kind })], { type: 'application/json' })
                  navigator.sendBeacon?.(`/api/events/${event.id}/click`, body)
                }}
                className="flex h-12 items-center justify-center gap-2 rounded-xl bg-primary text-base font-semibold text-primary-foreground"
              >
                {outbound.label} <ExternalLink className="h-4 w-4" />
              </a>
            ) : (
              <p className="text-center text-sm text-muted-foreground">No ticket link yet</p>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
