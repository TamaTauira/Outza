'use client'

import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

type Choice<T extends string> = { key: T; text: string; Icon?: LucideIcon }

/**
 * THE segmented control (audit v3 H7): one component, one selected
 * treatment for every List/Board/Map-style toggle on the site — a muted
 * track, the selected segment flat brand orange with near-black ink
 * (the Discover variant, the pressed Chip's colours, R-55). Callers must
 * not restyle the track or the selected segment: the white-pill variant
 * Saved once carried (a pale track override) is deleted, and no
 * per-surface variant may be reintroduced — ViewToggle and every other
 * toggle render through here.
 */
export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  label,
  compact = false,
  iconOnly = false,
  className,
}: {
  value: T
  onChange: (next: T) => void
  options: Choice<T>[]
  label: string
  /** Shorter buttons so the control can sit beside a heading on a phone. */
  compact?: boolean
  /** Icons only, labels carried by aria-label — the browse sticky row's form (audit v3 H2), where Search and Filters share the row. */
  iconOnly?: boolean
  className?: string
}) {
  return (
    <div role="tablist" aria-label={label} className={cn('inline-flex max-w-full shrink-0 rounded-full bg-muted', compact || iconOnly ? 'p-0.5' : 'p-1', className)}>
      {options.map(({ key, text, Icon }) => {
        const on = value === key
        return (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={on}
            aria-label={text}
            onClick={() => onChange(key)}
            className={cn(
              'inline-flex min-w-0 items-center justify-center rounded-full font-semibold transition-colors',
              iconOnly
                ? 'h-11 px-2'
                : compact
                  ? 'h-11 gap-1 px-2 text-xs sm:gap-1.5 sm:px-4 sm:text-sm'
                  : 'h-11 gap-1.5 px-3 text-sm sm:px-4',
              on ? 'bg-primary text-on-primary shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {Icon ? <Icon className="h-4 w-4 shrink-0" aria-hidden /> : null}
            {iconOnly ? null : <span className="truncate">{text}</span>}
          </button>
        )
      })}
    </div>
  )
}
