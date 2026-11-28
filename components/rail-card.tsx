'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { eventPath } from '@/lib/seo'
import { formatPrice } from '@/lib/board'
import { boardClockLine } from '@/lib/listing-window'
import { EventImage, eventImageSizes } from '@/components/event-image'
import type { ClientImage } from '@/lib/images/spec'
import { eventPictureFrom } from '@/lib/images/display-spec'
import { cn } from '@/lib/utils'

export type RailCardEvent = {
  id: string
  title: string
  date: string
  time: string | null
  endTime?: string | null
  endDate?: string | null
  status?: string | null
  venueName: string
  city?: string | null
  category: string
  isFree: boolean
  price: string | null
  priceMin?: number | null
  priceMax?: number | null
  imageUrl?: string | null
  imageAsset?: ClientImage | null
  imageWidth?: number | null
  imageHeight?: number | null
  imageColor?: string | null
  imageBlur?: string | null
  imageDisplay?: unknown
  sponsored?: boolean
}

/**
 * The one rail card. The Tonight / This weekend rails and the featured
 * (Spotlight) rail all render through this component, so card geometry,
 * body layout, image treatment and holding-art selection cannot drift
 * apart between sections: 200px wide on the phone, 4:3 media fed by the
 * `card` holding-art slot (drawn at 4:3, so it fits the frame exactly),
 * and a two-line body of title over clock · venue.
 *
 * The featured rail passes the variant props: its tier badge in place of
 * the standard Sponsored chip, the category chip the featured card has
 * always carried, and the paid creative line under the title.
 *
 * The root link is `block` by its own classes, never by call-site layout:
 * the standard rails place the card as a flex/grid item (which blockifies
 * it for free), but the featured rail wraps it in a plain positioning div
 * for the save button — there an inline <a> picks up line-box leading
 * above and below its block children, which made every featured card
 * ~45px taller than the standard card (252px vs 207px live).
 */
export function RailCard({
  ev,
  badge,
  categoryLabel,
  creative,
  className,
}: {
  ev: RailCardEvent
  /** Replaces the standard Sponsored chip when provided (the featured rail keeps its tier badge). */
  badge?: ReactNode
  /** Category chip on the media, bottom-left. Only the featured rail shows one. */
  categoryLabel?: string
  /** Paid creative line under the title. Featured placements only. */
  creative?: string | null
  className?: string
}) {
  const price = formatPrice(ev.isFree, ev.price, ev.priceMin, ev.priceMax)
  const time = boardClockLine(ev) || 'time TBA'
  return (
    <Link href={eventPath(ev)} scroll={false} className={cn('block w-[200px] shrink-0 overflow-hidden rounded-card border border-border bg-card shadow-sm transition hover:-translate-y-0.5 hover:shadow-md lg:w-auto', className)}>
      <div className="relative aspect-[4/3] bg-card">
        <EventImage image={ev.imageAsset} picture={eventPictureFrom(ev)} src={ev.imageUrl} sourceWidth={ev.imageWidth} sourceHeight={ev.imageHeight} kind="card" alt="" sizes={eventImageSizes('rail')} category={ev.category} slot="card" />
        {badge !== undefined ? badge : ev.sponsored && <span className="vp-media-chip absolute left-2 top-2 rounded-full px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide">Sponsored</span>}
        {categoryLabel && <span className="vp-media-chip absolute bottom-2 left-2 z-10 rounded-full px-2 py-0.5 text-xs font-semibold">{categoryLabel}</span>}
        <span className="vp-media-chip absolute bottom-2 right-2 rounded-full px-1.5 py-0.5 font-mono text-xs">{[price.prefix, price.value].filter(Boolean).join(' ')}</span>
      </div>
      <div className="p-2.5">
        <p className="truncate text-sm font-semibold">{ev.title}</p>
        {creative && <p className="truncate text-xs text-primary">{creative}</p>}
        <p className="truncate text-xs text-muted-foreground">{time} · {ev.venueName}</p>
      </div>
    </Link>
  )
}
