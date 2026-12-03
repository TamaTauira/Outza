'use client'

import { LayoutList, Map as MapIcon, type LucideIcon } from 'lucide-react'
import { SegmentedControl } from '@/components/ui/segmented-control'

type Choice<T extends string> = { key: T; text: string; Icon: LucideIcon }

/**
 * Shared two-way view control. Callers that pass `options` can offer
 * List and Board instead of List and Map. This is a thin adapter over
 * the one SegmentedControl (audit v3 H7): the toggle family — Discover's
 * Board/List/Map, Itinerary's Timeline/Map, Saved's List/Board/Map —
 * shares the single component and its one selected treatment, so no
 * surface can grow its own variant again.
 */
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
    <SegmentedControl
      value={value}
      onChange={onChange}
      label={label}
      options={items}
      compact={compact}
      iconOnly={iconOnly}
      className={className}
    />
  )
}
