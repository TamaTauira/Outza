'use client'

import { useState, useEffect } from 'react'
import { EventImage, eventImageSizes } from '@/components/event-image'
import { eventPictureFrom } from '@/lib/images/display-spec'
import Link from 'next/link'
import { ArrowLeft, ExternalLink, Tag, Loader2, Megaphone, Ticket, Users, Share2, Repeat } from 'lucide-react'
import { EventActionButton, eventActionRowClass } from '@/components/event-action-button'
import { EventDetailRow, EventDetails } from '@/components/event-details'
import { SaveButton } from '@/components/save-button'
import { Navbar } from '@/components/navbar'
import { useSaved } from '@/lib/saved'
import { cn } from '@/lib/utils'
import { EventCard } from '@/components/event-card'
import { BRAND_ORANGE } from '@/lib/brand'
import { CATEGORIES } from '@/lib/categories'
import { StatusBanner } from '@/components/data-confidence'
import { LocalRecommendations } from '@/components/local-recommendations'
import { ItineraryButton } from '@/components/itinerary-button'
import { EventExtras, EventGallery, HERO_FRAME, HERO_HOLD, shareEvent } from './event-extras'
import { hasListingPhoto } from '@/lib/placeholders'
import { declaredPhotoIsLowQuality, storedPhotoIsLowQuality } from '@/lib/images/listing-photo'
import { ListingTrustActions } from '@/components/listing-trust-actions'
import { eventOutbound } from '@/lib/listing-link'
import { BackToEventsLink } from '@/components/back-to-events-link'
import { FollowPromoterButton } from '@/components/follow-promoter-button'
import { FollowListing } from '@/components/follow-listing'
import { AddToPlanButton } from '@/components/add-to-plan'
import { AddToCollection, collectionEventFrom } from '@/components/collections-panel'
import { cityDef, displaySuburb } from '@/lib/cities'
import { cityPath } from '@/lib/seo'
import { resolveEventEnded } from '@/lib/event-ended'
import { eventDetailPrice } from '@/lib/event-facts'
import { eventEntryLine } from '@/lib/event-entry'
import { boardClockLine, hasPublishedEndTime } from '@/lib/listing-window'
import { displayTitle } from '@/lib/display-public'
import { formatDate } from '@/lib/format'
import { mapsDirectionsUrl, normalisedAddressLine, placeLine, venueNameLine } from '@/lib/place'
import { descriptionParagraphs } from '@/lib/description-text'
import { OrganiserUpdateNotice } from '@/components/organiser-update-notice'
import { ClaimedTick } from '@/components/ClaimedTick'
import { EventReactions } from '@/components/event-reactions'
import { ListingSources, ListingHowItWorks } from '@/components/listing-sources'

const REDUNDANT_SCHEDULE = new Set(['Start time listed', 'Start and finish listed'])

function Lowdown({ text }: { text: string }) {
  const paragraphs = descriptionParagraphs(text)
  if (!paragraphs.length) return null
  return (
    <section>
      <h2 className="font-display font-semibold text-base mb-1.5">The lowdown</h2>
      <div className="vp-measure space-y-3 text-sm leading-relaxed text-muted-foreground">
        {paragraphs.map((paragraph, index) => (
          <p key={`${index}-${paragraph.slice(0, 24)}`} className="whitespace-pre-line">{paragraph}</p>
        ))}
      </div>
    </section>
  )
}

export function EventDetailClient({ eventId, initial }: { eventId: string; initial?: { event: any; related: any[]; signedIn?: boolean } }) {
  const [event, setEvent] = useState<any>(initial?.event ?? null)
  const [signedIn, setSignedIn] = useState<boolean>(!!initial?.signedIn)
  const [related, setRelated] = useState<any[]>(initial?.related ?? [])
  const [loading, setLoading] = useState(!initial)
  const { saved, isSaved, toggle } = useSaved()
  const nav = <Navbar savedCount={saved.length} />

  useEffect(() => {
    if (initial) return
    fetch(`/api/events/${eventId}`)
      .then((r) => r.json())
      .then((data) => {
        setEvent(data?.event ?? null)
        setRelated(data?.related ?? [])
        setSignedIn(!!data?.signedIn)
      })
      .catch(console.error)
      .finally(() => setLoading(false))
  }, [eventId, initial])

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    )
  }

  if (!event) {
    return (
      <div className="min-h-screen bg-background">
        {nav}
        <div className="text-center py-8">
          <p className="text-4xl mb-4">😔</p>
          <h2 className="font-display text-2xl font-bold mb-2">This one’s done a runner</h2>
          <BackToEventsLink className="vp-hit-link text-primary underline">Back to events</BackToEventsLink>
        </div>
      </div>
    )
  }

  const city = cityDef(event.city)
  const suburb = displaySuburb(event.suburb, event.venueAddress, event.city, event.venueName)
  const where = placeLine({ ...event, suburb })
  const addressText = typeof event.venueAddress === 'string' ? event.venueAddress.trim() : ''
  const venueLabel = typeof event.venueName === 'string' ? event.venueName.trim() : ''
  // H4 (Ruthless Audit v3): the address renders ONCE, normalised, in this
  // details card — "<street>, <Suburb> <STATE> <postcode>". The payload's
  // venueAddress already prefers the structured Venue record over the
  // event's own address when the two conflict (lib/event-detail), and the
  // map section below the map now shows suburb + distance only, never a
  // second copy of the address.
  const addressLine = normalisedAddressLine({ venueAddress: addressText, venueName: venueLabel, suburb, city: event.city, state: city.state })
  const showAddress = !!addressLine
  // Fix round 2 (H4(c)): a venue name that is itself a street address
  // does not print above its own normalised address line — the address
  // stands alone (venueNameLine, lib/place). A real venue name still does.
  const nameLabel = venueNameLine(venueLabel, addressLine) || (showAddress ? '' : where)
  const mapsHref = mapsDirectionsUrl({
    latitude: event.latitude,
    longitude: event.longitude,
    venueAddress: addressText,
    venueName: event.venueName,
    suburb,
    city: event.city,
  })
  const formattedDate = formatDate(typeof event.date === 'string' ? event.date : new Date(event.date).toISOString(), 'long')
  const clock = boardClockLine({
    date: event.date,
    endDate: event.endDate,
    time: event.time,
    endTime: event.endTime,
    city: event.city,
    allDay: event.allDay,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
  })
  // N12: a start-only clock means the source published no end time —
  // name the gap beside the start instead of leaving it silent.
  const endNotListed = !!clock && /^\d{1,2}:\d{2}[ap]m$/.test(clock) && !hasPublishedEndTime({
    date: event.date,
    endDate: event.endDate,
    time: event.time,
    endTime: event.endTime,
    city: event.city,
    allDay: event.allDay,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
  })
  const catDef = CATEGORIES.find((c) => c.name === event?.category)
  const schedule = event.quality?.schedule
  const scheduleNote = schedule && !REDUNDANT_SCHEDULE.has(schedule.label) && schedule.label !== 'Start time not listed' ? schedule : null
  const priced = eventDetailPrice({
    isFree: event?.isFree,
    price: event?.price,
    priceMin: event?.priceMin,
    priceMax: event?.priceMax,
    range: event.quality?.price?.range,
  })
  const price = priced.label
  // The one structured entry line (audit v3 N15d): rendered only from
  // the structured isFree flag on the Event record (see lib/event-entry
  // for the never-infer rule; the wording-based claims were cut before
  // merge — free-text scope could not be fenced reliably). Null renders
  // nothing. The line states the ORGANISER's entry rule; it carries no
  // link and implies no VibePeep booking (VibePeep never sells tickets).
  const entryLine = eventEntryLine({ isFree: event?.isFree, description: event?.description })
  const entryIcon = Ticket
  const tags: string[] = event?.subTags ?? []
  const savedNow = isSaved(event.id, event.seriesKey)
  const outbound = eventOutbound(event)
  // Notes that travel with the price: the booking-fee line and, when a
  // free class is pooled with paid classes, the free-tickets note —
  // beside the price, never in the headline. P1-007 (owner-ruled): the
  // fee line belongs on EVERY paid event's page, whatever kind of link
  // the event carries, so it no longer waits on a ticket link.
  const priceNotes = priced.kind === 'paid'
    ? [
        event.quality?.price?.fees ? event.quality.price.fees : null,
        event.quality?.price?.freeNote ?? null,
      ].filter((note): note is string => !!note)
    : []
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
  const sourceLink = (className: string, hideIcon = false, label?: string) => outbound && (
    <a
      href={outbound.href}
      onClick={() => {
        const kind = outbound.kind === 'ticket' ? 'ticket' : 'info'
        const body = new Blob([JSON.stringify({ kind })], { type: 'application/json' })
        navigator.sendBeacon?.(`/api/events/${event.id}/click`, body)
      }}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      <span className="min-w-0 truncate">{label ?? outbound.label}</span>{!hideIcon && <> <ExternalLink className="h-4 w-4 shrink-0" /></>}
    </a>
  )
  const ticketClass = 'flex h-12 items-center justify-center gap-2 rounded-full bg-primary px-4 text-base font-semibold text-primary-foreground transition-opacity hover:opacity-90'

  const card = (
    <aside className="rounded-xl border border-border bg-card p-4 shadow-sm space-y-3">
      <EventDetails
        date={formattedDate}
        dateNote={scheduleNote ? `${scheduleNote.label}. ${scheduleNote.detail}` : null}
        time={clock}
        timeNote={endNotListed ? 'End time not listed' : null}
        timeZoneLabel={clock ? city.name : null}
        price={price}
        priceNote={priceNotes.length ? (<>{priceNotes.map((note) => (<span key={note} className="block">{note}</span>))}</>) : null}
        venue={nameLabel ? (
          <span className="inline-flex flex-wrap items-center gap-1">
            {event?.venueId ? (
              <Link href={`/venues/${event.venueId}`} className="vp-hit-link font-medium underline underline-offset-2">{nameLabel}</Link>
            ) : (
              <span className="font-medium">{nameLabel}</span>
            )}
            {event?.venueManagedLabel ? <ClaimedTick kind="venue" /> : null}
          </span>
        ) : null}
        address={showAddress ? addressLine : null}
        directionsHref={(where || event?.venueName) ? mapsHref : null}
        directionsLabel={`Directions to ${nameLabel || event.title}`}
        placeNote={event?.venueManagedLabel || null}
        trailing={(
          <>
            {event?.capacity > 0 ? <EventDetailRow icon={Users}>Capacity {Number(event.capacity).toLocaleString('en-AU')}</EventDetailRow> : null}
            {event.quality?.recurrence ? <EventDetailRow icon={Repeat}>{event.quality.recurrence}</EventDetailRow> : null}
            {entryLine ? <EventDetailRow icon={entryIcon}>{entryLine}</EventDetailRow> : null}
          </>
        )}
      />

      {/* P1-003: an ended event renders NO outbound link — the old
          ternary demoted it to a live "Tickets at organiser" link. */}
      {outbound && !ended ? sourceLink(cn(ticketClass, 'w-full max-lg:hidden')) : outbound ? null : <p className="text-sm text-muted-foreground">No ticket link yet</p>}
      {ended ? (
        <div data-print-hide className={eventActionRowClass(true)}>
          <EventActionButton icon={Share2} label="Share" onClick={() => shareEvent(event)} />
        </div>
      ) : (
        <div data-print-hide className="space-y-2">
          {/* Save and Itinerary keep a line of their own on desktop; on
              phones they ride in the sticky bar instead (unchanged). */}
          <div className="hidden gap-2 lg:grid lg:grid-cols-2">
            <SaveButton saved={savedNow} onClick={() => toggle(event)} variant="stack" />
            <ItineraryButton event={event} stack />
          </div>
          {/* P1-004, with the owner's modification (2026-12-10): Add to
              collection sits in the same line as Plan and Share, with
              Plan and Share reduced to w-12 so the collection pill
              keeps its full label at 375px and on desktop alike, with
              width to spare for browser-chrome variance. */}
          <div className="flex gap-2">
            <AddToPlanButton eventId={event.id} city={event.city} icon className="w-12 shrink-0" />
            <EventActionButton icon={Share2} label="Share" onClick={() => shareEvent(event)} className="w-12 shrink-0" />
            <AddToCollection event={collectionEventFrom(event)} fill className="min-w-0 flex-1" />
          </div>
        </div>
      )}
    </aside>
  )

  return (
    <div className="min-h-screen bg-background">
      {nav}

      <main className="vp-wrap vp-page-top px-4 pb-36 sm:px-6 lg:pb-5">
        <BackToEventsLink className="vp-hit-link items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-[-2px] transition-colors">
          <ArrowLeft className="w-4 h-4" /> Back to events
        </BackToEventsLink>

        <div className="flex flex-col gap-[var(--vp-card-gap)] lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-[var(--vp-card-gap)]">
          <header className="min-w-0 space-y-3 lg:col-start-1">
            <EventGallery event={event}>
              <div className={cn(hasListingPhoto(event.imageUrl, event.imageAsset?.variants) && !storedPhotoIsLowQuality(event.imageWidth, event.imageHeight) && !declaredPhotoIsLowQuality(event.imageUrl) ? HERO_FRAME : HERO_HOLD, 'rounded-xl border border-border')}>
                <EventImage
                  key={event.id}
                  image={event.imageAsset}
                  picture={eventPictureFrom(event)}
                  src={event.imageUrl}
                  sourceWidth={event.imageWidth}
                  sourceHeight={event.imageHeight}
                  kind="hero"
                  alt={event?.title ?? 'Event'}
                  sizes={eventImageSizes('page')}
                  priority
                  category={event.communityKey || event.category}
                  subTags={event.subTags}
                  slot="hero"
                  wideSlot="hero-wide"
                />
                {event?.isLGBTI && (
                  <div className="absolute top-3 right-3 z-10 rainbow-bg text-white text-xs font-bold px-2.5 py-1 rounded-lg shadow-lg">
                    🏳️‍🌈 LGBTIQ+ Event
                  </div>
                )}
                {event?.isFree && (
                  <div className="absolute left-3 top-3 z-10 rounded-[var(--vp-radius-sm)] bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white">
                    Free
                  </div>
                )}
              </div>
            </EventGallery>
            {(event?.category || tags.length > 0) && (
              <div className="flex flex-wrap gap-1.5">
                {event?.category && (
                  <span className="px-2.5 py-0.5 rounded-md text-xs font-semibold text-white" style={{ backgroundColor: catDef?.color ?? BRAND_ORANGE }}>
                    {event.category}
                  </span>
                )}
                {tags.map((tag: string) => (
                  <span key={tag} className="px-2.5 py-0.5 rounded-md text-xs font-medium bg-muted text-muted-foreground">
                    <Tag className="w-3 h-3 inline mr-1" />{tag}
                  </span>
                ))}
              </div>
            )}

            <StatusBanner status={event.quality?.status ?? null} />
            {ended && (
              <div className="rounded-xl border border-border bg-card px-4 py-3" role="status">
                <p className="font-display text-lg font-bold">This event has ended</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  It was on {formattedDate}{where ? ` · ${where}` : ''}. This page stays up, so a link from a message, a calendar or a share still opens.
                </p>
                <Link href={cityPath(city)} className="mt-2 inline-flex min-h-11 items-center text-sm font-semibold text-primary underline underline-offset-2">
                  See what’s on in {city.name}
                </Link>
              </div>
            )}
            <h1 className="font-display text-h1 font-bold">{displayTitle(event?.title)}</h1>
            {event?.provenance && <ListingSources provenance={event.provenance} />}
            {event?.venueUpdate && <OrganiserUpdateNotice notice={event.venueUpdate} kind="venue" />}
            {event?.organiserUpdate && <OrganiserUpdateNotice notice={event.organiserUpdate} />}
            {event?.listingCaution && <p className="text-xs text-muted-foreground">{event.listingCaution}</p>}
            {event?.isMine && (
              <Link href={`/promoter?tab=promote&event=${event.id}`} className="inline-flex items-center gap-2 h-9 px-3 rounded-md bg-primary text-primary-foreground text-sm font-semibold hover:opacity-90">
                <Megaphone className="w-4 h-4" />Promote this event
              </Link>
            )}
            {event?.canManageListing && (
              <Link href={`/events/${event.id}/manage`} className="vp-hit-link text-sm text-muted-foreground underline underline-offset-2">Manage this event</Link>
            )}
            {event?.promoter && (
              <p className="text-sm text-muted-foreground flex flex-wrap items-center gap-1.5">
                Presented by {event.promoter.publicProfile ? <Link href={`/organisers/${event.promoter.id}`} className="vp-hit-link font-medium text-foreground underline underline-offset-2">{event.promoter.orgName || event.promoter.name || 'a local promoter'}</Link> : <span className="font-medium text-foreground">{event.promoter.orgName || event.promoter.name || 'a local promoter'}</span>}
                {event.organiserClaimed && <ClaimedTick kind="organiser" />}
                {!event.isMine && <FollowPromoterButton promoterId={event.promoter.id} initialFollowing={!!event.followingPromoter} signedIn={signedIn} />}
              </p>
            )}
          </header>

          <div className="lg:sticky lg:top-24 lg:col-start-2 lg:row-start-1 lg:row-span-2">{card}</div>

          <div className="min-w-0 space-y-4 lg:col-start-1">
            {event?.description ? <Lowdown text={event.description} /> : null}
            {!ended && (
              <div data-print-hide>
                <EventReactions eventId={event.id} signedIn={signedIn} explainer />
              </div>
            )}
            <EventExtras event={event} />
            <FollowListing category={event.category} venueName={event.venueName} city={event.city} />
          </div>
        </div>

        {(related?.length ?? 0) > 0 && (
          <div className="mt-8" data-print-hide>
            <h2 className="font-display text-xl font-bold mb-4">{ended ? 'Similar events coming up' : 'If you like this, you’ll love…'}</h2>
            <div className="grid grid-cols-1 items-stretch gap-[var(--vp-card-gap)] md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {(related ?? []).slice(0, 6).map((ev: any, i: number) => (
                <EventCard key={ev?.id ?? i} event={ev} index={i} />
              ))}
            </div>
          </div>
        )}

        <div data-print-hide>
          <LocalRecommendations eventId={event.id} eventTitle={event.title} venue={event.venueName} />
        </div>

        <div data-print-hide>
          <ListingTrustActions event={event} />
        </div>

        <div className="mt-8" data-print-hide>
          <ListingHowItWorks provenance={event?.provenance ?? null} />
        </div>
      </main>

      {!ended && (
        <div className="vp-ticket-bar fixed inset-x-0 z-30 border-t border-border bg-background px-2 py-2 lg:hidden">
          {/* H4 (Ruthless Audit v3): exactly three LABELLED actions —
              [Save] [Add to Itinerary] [exit] — raised clear of the nav
              (bottom-nav.css), with the Ask orb suppressed on event
              pages. The price no longer sits in the bar; it stays in the
              details card. N1/N6 (v4): the exit label is the SHORT form
              of the shared per-slot label (lib/listing-link barLabel —
              "Tickets \u2197" with a ticket link, "Organiser site \u2197"
              without), so it never truncates at 390px, and the bar is
              fully opaque so page text cannot bleed through. */}
          <div className="mx-auto flex max-w-lg items-center gap-1">
            <SaveButton saved={savedNow} onClick={() => toggle(event)} variant="bar" />
            <ItineraryButton event={event} bar />
            {outbound ? sourceLink('flex h-11 min-w-0 flex-1 items-center justify-center gap-1 whitespace-nowrap rounded-full bg-primary px-2 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90', true, `${outbound.barLabel} \u2197`) : <p className="shrink-0 text-sm text-muted-foreground">No ticket link yet</p>}
          </div>
        </div>
      )}
    </div>
  )
}
