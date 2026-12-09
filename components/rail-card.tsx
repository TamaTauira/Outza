'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import { eventPath } from '@/lib/seo'
import { categoryIcon, formatPrice } from '@/lib/board'
import { CATEGORIES } from '@/lib/categories'
import { displayTitle, parentCategory } from '@/lib/display-public'
import { boardClockLine } from '@/lib/listing-window'
import { SAVE_PROOF_MIN } from '@/lib/format'
import { EventImage, eventImageSizes } from '@/components/event-image'
import type { ClientImage } from '@/lib/images/spec'
import { eventPictureFrom } from '@/lib/images/display-spec'
import { displaySuburb } from '@/lib/cities'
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
  venueAddress?: string | null
  suburb?: string | null
  /** Real SavedEvent aggregate for this event (R-49). Rendered only at or above SAVE_PROOF_MIN. */
  saveCount?: number | null
  city?: string | null
  category: string
  subTags?: string[]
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
 * Card title text. A spaced dash is a segment separator ("Service - Lake
 * Macquarie"): binding it to the word after it with a non-breaking space
 * stops the two-line clamp from leaving it dangling as the last visible
 * glyph ("…Service -…", the owner's iPhone screenshot, 2026-12-09) — the
 * separator moves into the clamped overflow together with its word.
 */
function cardTitle(raw: string): string {
  return displayTitle(raw).replace(/ ([-–—]) /g, ' $1\u00A0')
}

/**
 * The one rail card. The Tonight / This weekend rails and the featured
 * (Spotlight) rail all render through this component, so card geometry,
 * body layout, image treatment and holding-art selection cannot drift
 * apart between sections: 200px wide on the phone, 4:3 media fed by the
 * `card` holding-art slot (drawn at 4:3, so it fits the frame exactly),
 * and a body of type chip over title over clock · suburb. Titles clamp
 * to two lines at word boundaries (never a mid-word cut), and the
 * location meta is the suburb only — no street address on a card. The
 * event type sits in the body, never on the media, and every rail
 * shows it the same way.
 *
 * The featured rail passes the variant props: its tier badge in place of
 * the standard Sponsored chip, and the paid creative line under the
 * title.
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
  creative,
  className,
}: {
  ev: RailCardEvent
  /** Replaces the standard Sponsored chip when provided (the featured rail keeps its tier badge). */
  badge?: ReactNode
  /** Paid creative line under the title. Featured placements only. */
  creative?: string | null
  className?: string
}) {
  const price = formatPrice(ev.isFree, ev.price, ev.priceMin, ev.priceMax)
  const time = boardClockLine(ev) || 'time TBA'
  // Card location meta is the suburb only (R-19): the venue's street
  // address never prints on a card, and the venue name is the fallback
  // only when the listing carries no suburb.
  const place = displaySuburb(ev.suburb, ev.venueAddress, ev.city, ev.venueName) || ev.venueName
  // Real save counts only, and only at or above the proof floor (R-49).
  const showSaves = typeof ev.saveCount === 'number' && ev.saveCount >= SAVE_PROOF_MIN
  // The event type lives in the body, never on the media: the same chip
  // the board card carries in its foot, derived from the event's own
  // category (parent category, as the board grid labels it) so every
  // rail — featured, Tonight, This weekend — shows it identically.
  const typeName = parentCategory(ev.category)
  const typeColor = CATEGORIES.find((c) => c.name === typeName)?.color ?? '#FF7A35'
  const TypeIcon = categoryIcon(typeName)
  return (
    <Link href={eventPath(ev)} scroll={false} className={cn('block w-[200px] shrink-0 overflow-hidden rounded-card border border-border bg-card shadow-sm transition hover:-translate-y-0.5 hover:shadow-md lg:w-auto', className)}>
      <div className="relative aspect-[4/3] bg-card">
        <EventImage image={ev.imageAsset} picture={eventPictureFrom(ev)} src={ev.imageUrl} sourceWidth={ev.imageWidth} sourceHeight={ev.imageHeight} kind="card" fillFrame alt="" sizes={eventImageSizes('rail')} category={ev.category} subTags={ev.subTags} slot="card" />
        {badge !== undefined ? badge : ev.sponsored && <span className="vp-media-chip absolute left-2 top-2 rounded-full px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide">Sponsored</span>}
        <span className="vp-media-chip absolute bottom-2 right-2 rounded-full px-1.5 py-0.5 font-mono text-xs">{[price.prefix, price.value].filter(Boolean).join(' ')}</span>
      </div>
      <div className="p-2.5">
        {(typeName || showSaves) && (
          <div className="mb-1.5 flex items-center gap-1.5">
            {typeName && (
              <span className="vp-chip" style={{ backgroundColor: `color-mix(in srgb, ${typeColor} 28%, #151a19)`, color: '#F5F5F2' }}>
                <TypeIcon className="h-3 w-3 shrink-0" aria-hidden />
                <span>{typeName}</span>
              </span>
            )}
            {showSaves && <span className="ml-auto shrink-0 text-xs font-medium text-muted-foreground">{ev.saveCount} saves</span>}
          </div>
        )}
        <p className="line-clamp-2 text-sm font-semibold leading-snug">{cardTitle(ev.title)}</p>
        {creative && <p className="truncate text-xs text-primary">{creative}</p>}
        <p className="text-xs text-muted-foreground">{time} · {place}</p>
      </div>
    </Link>
  )
}
