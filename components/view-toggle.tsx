'use client'

import { LayoutList, Map as MapIcon, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

type Choice<T extends string> = { key: T; text: string; Icon: LucideIcon }

/** Shared two-way view control. Callers that pass `options` can offer List and Board instead of List and Map. */
export function ViewToggle<T extends string = 'list' | 'map'>({
  value,
  onChange,
  listLabel = 'List',
  mapLabel = 'Map',
  label = 'List or map',
  compact = false,
  iconOnly = false,
  options,
  className,
}: {
  value: T
  onChange: (next: T) => void
  listLabel?: string
  mapLabel?: string
  label?: string
  /** Shorter buttons so the control can sit beside a heading on a phone. */
  compact?: boolean
  /** Icons only, labels carried by aria-label — the browse sticky row's form (audit v3 H2), where Search and Filters share the row. */
  iconOnly?: boolean
  options?: Choice<T>[]
  className?: string
}) {
  const items: Choice<T>[] = options ?? [
    { key: 'list' as T, text: listLabel, Icon: LayoutList },
    { key: 'map' as T, text: mapLabel, Icon: MapIcon },
  ]
  return (
    <div role="tablist" aria-label={label} className={cn('inline-flex max-w-full shrink-0 rounded-full bg-muted', compact ? 'p-0.5' : 'p-1', className)}>
      {items.map(({ key, text, Icon }) => {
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
                ? 'h-11 px-2.5'
                : compact
                  ? 'h-11 gap-1 px-2 text-xs sm:gap-1.5 sm:px-4 sm:text-sm'
                  : 'h-11 gap-1.5 px-3 text-sm sm:px-4',
              on ? 'bg-primary text-on-primary shadow-sm' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            {iconOnly ? null : <span className="truncate">{text}</span>}
          </button>
        )
      })}
    </div>
  )
}
