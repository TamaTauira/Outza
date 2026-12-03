'use client'

import { Bookmark } from 'lucide-react'
import { EventActionButton } from '@/components/event-action-button'
import { cn } from '@/lib/utils'

/** Bookmark everywhere. The stack variant shows the word under the glyph;
 * the bare variant is the glyph alone on a true 44px target — no border,
 * no background, the pre-B8 row dress (owner call, 2026-12-03: the word
 * came off the list-row Save, where "Saved" truncated to "Sa…" inside
 * the row's narrow actions column, and the outlined tile the icon-only
 * Save wore for a day came off again the same day). The word survives
 * only as the accessible name, and the saved state reads from the
 * glyph alone: a filled bookmark in brand orange. */
export function SaveButton({
  saved,
  onClick,
  label,
  tone = 'surface',
  variant = 'icon',
  className,
}: {
  saved: boolean
  onClick: () => void
  /** Accessible name. The stack variant shows Save or Saved as the visible word. */
  label?: string
  tone?: 'surface' | 'media'
  variant?: 'icon' | 'stack' | 'bare' | 'bar'
  className?: string
}) {
  const name = label ?? (saved ? 'Saved' : 'Save')
  if (variant === 'bare') {
    return (
      <button
        type="button"
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onClick()
        }}
        aria-pressed={saved}
        aria-label={name}
        title={name}
        className={cn(
          'relative grid h-11 w-11 shrink-0 place-items-center rounded-full transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          saved ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
          className,
        )}
      >
        <Bookmark className={cn('h-5 w-5', saved && 'fill-current')} aria-hidden />
      </button>
    )
  }
  if (variant === 'bar') {
    // H4 (Ruthless Audit v3): the event page's sticky action bar carries
    // LABELLED buttons — Save is never a bare glyph there.
    return (
      <button
        type="button"
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onClick()
        }}
        aria-pressed={saved}
        aria-label={name}
        className={cn(
          'flex h-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border px-3 text-sm font-semibold transition-colors',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
          saved ? 'border-primary bg-primary/10 text-primary' : 'border-border text-foreground hover:bg-muted',
          className,
        )}
      >
        <Bookmark className={cn('h-4 w-4 shrink-0', saved && 'fill-current')} aria-hidden />
        {name}
      </button>
    )
  }
  if (variant === 'stack') {
    return (
      <EventActionButton
        icon={Bookmark}
        label={saved ? 'Saved' : 'Save'}
        ariaLabel={name}
        pressed={saved}
        iconClassName={saved ? 'fill-current' : undefined}
        onClick={(event) => {
          event.preventDefault()
          event.stopPropagation()
          onClick()
        }}
        className={className}
      />
    )
  }
  return (
    <button
      type="button"
      onClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onClick()
      }}
      aria-pressed={saved}
      aria-label={name}
      className={cn(
        'grid h-11 w-11 shrink-0 place-items-center rounded-full',
        tone === 'media' ? 'bg-black/55 text-white' : 'bg-muted text-foreground',
        className,
      )}
    >
      <Bookmark className={cn('h-4 w-4', saved && 'fill-current text-brand-pink')} aria-hidden />
    </button>
  )
}
