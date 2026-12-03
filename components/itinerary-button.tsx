'use client'

import { notifyAddedToItinerary, notifyRemovedFromItinerary } from '@/lib/notify'
import { CalendarCheckIcon, CalendarPlusIcon } from '@/components/calendar-plus-icon'
import { EventActionButton } from '@/components/event-action-button'
import { useItinerary, eventToItem } from '@/lib/itinerary'
import { navItem } from '@/lib/nav'
import { COPY } from '@/lib/copy'
import { cn } from '@/lib/utils'

type Ev = Parameters<typeof eventToItem>[0]

const ADD_LABEL = COPY.addToItinerary
const ADDED_LABEL = COPY.onItinerary
const STACK_LABEL = navItem('itinerary').label

/** Add to the itinerary. `compact` and `lineup` are icon-only. `stack` matches Save, Plan and Share.
 * `bare` is the glyph alone on a true 44px target — no border, no
 * background, the pre-B8 row dress the list rows and board cards wear
 * (owner, 2026-12-03); the added state is the calendar-check glyph in
 * brand orange, the same signal the other variants give. */
export function ItineraryButton({ event, compact = false, lineup = false, outline = false, stack = false, bare = false, bar = false, surface, className }: { event: Ev; compact?: boolean; lineup?: boolean; outline?: boolean; stack?: boolean; bare?: boolean; bar?: boolean; surface?: string; className?: string }) {
  const { has, add, remove } = useItinerary()
  const inIt = has(event.id)
  const onClick = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (inIt) {
      remove(event.id)
      notifyRemovedFromItinerary()
    } else {
      add(eventToItem(event), surface)
      notifyAddedToItinerary()
    }
  }
  const iconLabel = inIt ? ADDED_LABEL : ADD_LABEL
  const Icon = inIt ? CalendarCheckIcon : CalendarPlusIcon

  if (stack) {
    return (
      <EventActionButton
        icon={Icon}
        label={STACK_LABEL}
        ariaLabel={iconLabel}
        pressed={inIt}
        onClick={onClick}
        className={className}
      />
    )
  }

  if (bar) {
    // H4 (Ruthless Audit v3): labelled button for the event page's sticky
    // action bar, matching the bar's labelled Save.
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={inIt}
        aria-label={iconLabel}
        className={cn(
          'flex h-11 min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border px-2 text-xs font-semibold transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          inIt ? 'border-primary bg-primary/10 text-primary' : 'border-border text-foreground hover:bg-muted',
          className,
        )}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
        {iconLabel}
      </button>
    )
  }

  if (bare) {
    return (
      <button
        type="button"
        onClick={onClick}
        aria-pressed={inIt}
        aria-label={iconLabel}
        title={iconLabel}
        className={cn(
          'relative grid h-11 w-11 shrink-0 place-items-center rounded-full transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          inIt ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
          className,
        )}
      >
        <Icon className="h-5 w-5" aria-hidden />
      </button>
    )
  }

  if (lineup || compact) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cn(
          lineup
            ? 'relative z-20 p-1.5 rounded-md'
            : 'w-9 h-9 rounded-full flex items-center justify-center shadow-md transition-colors',
          inIt
            ? lineup ? 'text-primary' : 'bg-primary text-primary-foreground'
            : lineup ? 'text-muted-foreground hover:text-foreground' : 'bg-white/95 dark:bg-card/95 text-foreground hover:bg-primary hover:text-primary-foreground',
          className,
        )}
        aria-label={iconLabel}
        aria-pressed={inIt}
        title={iconLabel}
      >
        <Icon className={lineup ? 'w-4 h-4' : compact && !lineup ? 'w-5 h-5' : 'w-4 h-4'} aria-hidden />
      </button>
    )
  }

  const label = inIt ? ADDED_LABEL : ADD_LABEL
  if (outline) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cn(
          'flex h-11 w-full items-center justify-center gap-1 whitespace-nowrap rounded-xl border px-1.5 text-xs font-semibold sm:px-2 sm:text-xs',
          inIt ? 'border-primary bg-primary/10 text-primary' : 'border-border bg-transparent text-foreground hover:bg-muted',
          className,
        )}
        aria-pressed={inIt}
      >
        <Icon className="h-4 w-4 shrink-0" aria-hidden />
        {label}
      </button>
    )
  }
  return (
    <button type="button" onClick={onClick}
      className={cn('flex items-center justify-center gap-2 w-full py-3 rounded-lg font-semibold transition-colors', inIt ? 'bg-primary/15 text-primary' : 'bg-foreground text-background hover:opacity-90', className)}>
      <Icon className="w-5 h-5" aria-hidden />{label}
    </button>
  )
}
