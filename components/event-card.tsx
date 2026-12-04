'use client'

import { motion } from 'framer-motion'
import { MapPin, Clock, ExternalLink, Tag } from 'lucide-react'
import Link from 'next/link'
import { EventImage, eventImageSizes } from '@/components/event-image'
import type { ClientImage } from '@/lib/images/spec'
import { eventPictureFrom } from '@/lib/images/display-spec'
import { cn } from '@/lib/utils'
import { CATEGORIES } from '@/lib/categories'
import { ItineraryButton } from '@/components/itinerary-button'
import { SaveButton } from '@/components/save-button'
import { eventOutbound } from '@/lib/listing-link'
import { eventPath } from '@/lib/seo'
import { formatPrice } from '@/lib/board'
import { displayTitle } from '@/lib/display-public'
import { displaySuburb, tidyVenueName } from '@/lib/cities'
import { SAVE_PROOF_MIN } from '@/lib/format'
import { boardClockLine } from '@/lib/listing-window'
import { MobileEventRow, type BoardEvent } from '@/components/board-row'
import { useSaved } from '@/lib/saved'
interface EventData {
  id: string
  title: string
  description?: string | null
  date: string
  time: string | null
  venueName: string
  suburb: string | null
  category: string
  subTags: string[]
  isLGBTI: boolean
  isFree: boolean
  price: string | null
  priceMin?: number | null
  priceMax?: number | null
  imageUrl: string | null
  imageAsset?: ClientImage | null
  imageWidth?: number | null
  imageHeight?: number | null
  imageColor?: string | null
  imageBlur?: string | null
  imageDisplay?: unknown
  venueAddress?: string | null
  city?: string | null
  ticketUrl: string | null
  sourceUrl?: string | null
  organiserUrl?: string | null
  source?: string | null
  communityKey?: string | null
  seriesKey?: string | null
  availabilityKind?: 'possibly'
  endTime?: string | null
  endDate?: string | Date | null
  /** Real SavedEvent aggregate when the feed supplies it (R-49). */
  saveCount?: number | null
}

export function EventCard({ event, index, listingQuery }: { event: EventData; index: number; listingQuery?: string }) {
  const clock = boardClockLine(event)
  const dateObj = new Date(event.date)
  const day = dateObj.getUTCDate()
  const month = dateObj.toLocaleDateString('en-AU', { month: 'short', timeZone: 'UTC' })
  const catDef = CATEGORIES.find((c) => c.name === event.category)
  const price = formatPrice(event.isFree, event.price, event.priceMin, event.priceMax)
  const suburb = displaySuburb(event.suburb, event.venueAddress, event.city, event.venueName)
  const title = displayTitle(event.title)
  const { isSaved, toggle } = useSaved()
  const saved = isSaved(event.id, event.seriesKey)
  // The card's CTA label comes from the event's own outbound link — the
  // same per-slot rule the event page applies (lib/listing-link, N6):
  // "Tickets at organiser" with a ticket link, "Organiser site" without.
  const ctaLabel = eventOutbound(event)?.label ?? 'More info'
  // A sub-tag that repeats the category (or an earlier tag) would render as a
  // duplicated chip ("Community, Community"). Drop repeats before slicing.
  const tags = (event.subTags ?? []).filter((tag, i, all) => {
    const key = tag.trim().toLowerCase()
    if (!key || key === event.category.trim().toLowerCase()) return false
    return all.findIndex((t) => t.trim().toLowerCase() === key) === i
  }).slice(0, 2)

  return (
    <motion.div
      className="h-full"
      initial={{ y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, delay: Math.min(index * 0.05, 0.5) }}
    >
      <Link href={listingQuery ? `${eventPath(event)}?${listingQuery}` : eventPath(event)} scroll={false} className="block h-full group">
        <div className="flex h-full flex-col overflow-hidden rounded-[var(--vp-radius-lg)] border border-border bg-card transition-colors duration-300 group-hover:border-[var(--vp-border-default)]">
          {/* Image */}
          <div className="relative aspect-[4/3] overflow-hidden bg-card">
            <EventImage
              image={event.imageAsset}
              picture={eventPictureFrom(event)}
              src={event.imageUrl}
              sourceWidth={event.imageWidth}
              sourceHeight={event.imageHeight}
              kind="card"
              alt={title}
              sizes={eventImageSizes('card')}
              category={event.communityKey || event.category}
              subTags={event.subTags}
              slot="card"
            />

            {/* Date badge */}
            {/* Date badge: the numeral is the day of the month, labelled
                by the month beneath it (N6, Ruthless Audit v3 — the
                numeral carries real meaning, so it stays, labelled). */}
            <div className="absolute z-10 top-3 left-3 bg-white/95 dark:bg-card/95 backdrop-blur-sm rounded-lg px-2.5 py-1.5 text-center shadow-md" role="img" aria-label={`Date: ${day} ${month}`} title={`Date: ${day} ${month}`}>
              <div className="text-lg font-bold text-primary leading-none" aria-hidden="true">{day}</div>
              <div className="text-xs font-medium text-muted-foreground uppercase" aria-hidden="true">{month}</div>
            </div>

            {/* Free badge */}
            {event.isFree && (
              <div className="absolute z-10 top-3 right-3 rounded-[var(--vp-radius-sm)] bg-emerald-700 px-2.5 py-1 text-xs font-semibold text-white">
                Free
              </div>
            )}

            <div className="absolute z-10 bottom-3 left-3 flex items-center gap-2">
              <ItineraryButton event={event} compact />
              <SaveButton tone="media" saved={saved} onClick={() => toggle(guideToBoard(event, listingQuery))} label={saved ? 'Remove from saved' : 'Save event'} className="h-9 w-9" />
            </div>

            {/* LGBTI badge */}
            {event.isLGBTI && (
              <div className="absolute z-10 bottom-3 right-3 rainbow-bg text-white text-xs font-bold px-2.5 py-1 rounded-md shadow-md">
                🏳️‍🌈 LGBTIQ+
              </div>
            )}
          </div>

          {/* Content */}
          <div className="p-4 space-y-2">
            {/* Category + sub-tags */}
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className="rounded-md px-2 py-0.5 text-xs font-semibold"
                style={{ backgroundColor: `color-mix(in srgb, ${catDef?.color ?? '#FF7A35'} 28%, #151a19)`, color: '#F5F5F2' }}
              >
                {event.category}
              </span>
              {tags.map((tag: string) => (
                <span key={tag} className="px-2 py-0.5 rounded-md text-xs font-medium bg-muted text-muted-foreground">
                  {tag}
                </span>
              ))}
            </div>

            <h3 className="font-display font-semibold text-base leading-snug line-clamp-2 group-hover:text-primary transition-colors">
              {title}
            </h3>

            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span className="flex items-center gap-1">
                <MapPin className="w-3 h-3" />
                {/* Suburb only on cards (R-19); the venue name is the fallback when no suburb is known. */}
                {suburb || tidyVenueName(event.venueName, event.venueAddress, event.city)}
              </span>
            </div>

            {clock && (
              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                <Clock className="w-3 h-3" />
                {clock}
              </div>
            )}
            {event.availabilityKind === 'possibly' && (
              <p className="text-xs text-muted-foreground">Time not listed</p>
            )}

            {/* Price + CTA */}
            <div className="flex items-center justify-between pt-2 border-t border-border/50">
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-semibold tabular-nums text-foreground">
                  {price.kind === 'unknown' ? 'See website' : [price.prefix, price.value].filter(Boolean).join(' ')}
                </span>
                {typeof event.saveCount === 'number' && event.saveCount >= SAVE_PROOF_MIN && (
                  <span className="text-xs text-muted-foreground">{event.saveCount} saves</span>
                )}
              </span>
              <span className="flex items-center gap-1 text-xs font-semibold text-primary transition-all group-hover:gap-2">
                {ctaLabel} <ExternalLink className="w-3 h-3" />
              </span>
            </div>
          </div>
        </div>
      </Link>
    </motion.div>
  )
}

/** Compact row: date, category, title, place, price. No poster. Search and other lists use this. */
export function EventCardRow({ event, listingQuery }: { event: EventData; listingQuery?: string }) {
  const catDef = CATEGORIES.find((c) => c.name === event.category)
  const price = formatPrice(event.isFree, event.price, event.priceMin, event.priceMax)
  const suburb = displaySuburb(event.suburb, event.venueAddress, event.city, event.venueName)
  const clock = boardClockLine(event)
  const dateObj = new Date(event.date)
  const when = Number.isNaN(dateObj.getTime())
    ? null
    : dateObj.toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
  const priceText = price.kind === 'unknown' ? 'See website' : [price.prefix, price.value].filter(Boolean).join(' ')
  return (
    <Link href={listingQuery ? `${eventPath(event)}?${listingQuery}` : eventPath(event)} scroll={false} className="grid min-h-11 grid-cols-[5.5rem_minmax(0,1fr)_auto] items-center gap-3 px-3 py-3 hover:bg-muted/60">
      <span className="text-xs font-medium text-muted-foreground">{when ?? 'Date TBC'}</span>
      <span className="min-w-0">
        <span className="line-clamp-2 font-semibold leading-snug">{displayTitle(event.title)}</span>
        <span className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0 rounded-md px-1.5 py-0.5 font-semibold" style={{ backgroundColor: `color-mix(in srgb, ${catDef?.color ?? '#FF7A35'} 28%, #151a19)`, color: '#F5F5F2' }}>{event.category}</span>
          <span className="truncate">{[clock, suburb || tidyVenueName(event.venueName, event.venueAddress, event.city)].filter(Boolean).join(' · ')}</span>
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end">
        <span className={cn('text-sm font-semibold tabular-nums', price.kind === 'free' ? 'text-free' : 'text-foreground')}>{priceText}</span>
      </span>
    </Link>
  )
}

function dayKey(value: string | Date | null | undefined): string | null {
  if (!value) return null
  const text = value instanceof Date ? value.toISOString() : String(value)
  return text.slice(0, 10)
}

function guideToBoard(event: EventData, listingQuery?: string): BoardEvent {
  const quiet = event.availabilityKind === 'possibly'
  return {
    id: event.id,
    title: event.title,
    description: event.description ?? null,
    date: dayKey(event.date) ?? '',
    endDate: dayKey(event.endDate),
    time: quiet ? null : event.time,
    endTime: quiet ? null : event.endTime ?? null,
    venueName: event.venueName,
    suburb: event.suburb,
    category: event.category,
    subTags: event.subTags ?? [],
    isLGBTI: event.isLGBTI,
    isFree: event.isFree,
    price: event.price,
    priceMin: event.priceMin,
    priceMax: event.priceMax,
    venueAddress: event.venueAddress,
    ticketUrl: event.ticketUrl,
    organiserUrl: event.organiserUrl,
    source: event.source,
    city: event.city ?? undefined,
    seriesKey: event.seriesKey ?? null,
    imageUrl: event.imageUrl,
    href: listingQuery ? `${eventPath(event)}?${listingQuery}` : eventPath(event),
  }
}

/** City and guide pages use the same fixed-height list row as Explore. */
export function GuideEventList({ events, listingQuery }: { events: EventData[]; listingQuery?: string }) {
  const { isSaved, toggle } = useSaved()
  return events.map((event) => (
    <MobileEventRow
      key={event.id}
      ev={guideToBoard(event, listingQuery)}
      status={{ label: event.availabilityKind === 'possibly' ? 'Time not listed' : 'Upcoming', tone: event.availabilityKind === 'possibly' ? 'tbc' : 'upcoming' }}
      saved={isSaved(event.id, event.seriesKey)}
      onToggleSave={toggle}
    />
  ))
}

/** One city-guide row. Prefer GuideEventList when rendering several, so save state is read once. */
export function GuideEventRow({ event, listingQuery }: { event: EventData; listingQuery?: string }) {
  return <GuideEventList events={[event]} listingQuery={listingQuery} />
}
