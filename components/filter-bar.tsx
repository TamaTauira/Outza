import type { ReactNode } from 'react'
import { SearchField } from '@/components/ui/search-field'
import { cn } from '@/lib/utils'

/**
 * The When control is one segmented bar in the Board/List/Map toggle's
 * language: a muted pill track with 2px padding and 44px segments in the
 * toggle's type. Every pill, chip and segmented control on the site
 * shares one selected treatment (R-55): brand orange with near-black
 * ink, the pressed-chip colours — the When bar, the view toggle, the
 * category chips and the shared Chip all read selected the same way.
 * On narrow screens the segments share the track width — the date
 * segment takes a wider share, with a floor at its own content size so
 * its calendar icon and label never clip or squeeze on long labels
 * ("Wed, 31 Dec") — and on wide screens they size to their content,
 * like the toggle itself.
 */
function whenSegmentClass(pressed: boolean, wide: boolean, content = false) {
  return cn(
    'inline-flex h-11 items-center justify-center gap-1 whitespace-nowrap rounded-full px-1 text-xs font-semibold transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2',
    'sm:gap-1.5 sm:px-4 sm:text-sm',
    content
      ? 'shrink-0'
      : wide
        ? 'min-w-max flex-[1.45_1_0%] lg:flex-none [&>svg]:shrink-0'
        : 'min-w-0 flex-1 lg:flex-none',
    pressed ? 'bg-primary text-on-primary shadow-sm' : 'text-muted-foreground hover:text-foreground',
  )
}

/** Class for the date-picker trigger, which renders as the bar's last segment. */
export function filterChipClass(pressed: boolean) {
  return whenSegmentClass(pressed, true)
}

/**
 * Class for a segment of a SegmentBar, in the When bar's language — but
 * sized to its content rather than flexed to an equal share of the track.
 * A SegmentBar is only as wide as its segments, so the When bar's sharing
 * sizing would squeeze the longer label ("Reset Filters") into the
 * shorter segment's width and push its text onto the track's edge.
 */
export function filterSegmentClass(pressed: boolean) {
  return whenSegmentClass(pressed, false, true)
}

/**
 * One segmented bar in the When bar's language — the same muted pill
 * track, padding and segment type — for a control that is not the When
 * bar itself (the filter rail's Filters / Reset Filters bar). Sharing
 * the track markup and the segment class keeps every segmented control
 * on the board in the one treatment instead of per-surface copies. The
 * bar carries the same shrink-0 protection as the chips it sits beside,
 * so a scrolling rail scrolls past it instead of compressing it.
 */
export function SegmentBar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center gap-1 rounded-full bg-muted p-0.5" role="group" aria-label={label}>
      {children}
    </div>
  )
}

export function FilterBar({
  dates,
  picker,
  searchId,
  searchValue,
  onSearch,
  onClear,
  searchPlaceholder,
  searchLabel,
  searchList,
  searchExtra,
  children,
}: {
  dates: { key: string; label: string; pressed: boolean; onClick: () => void }[]
  picker?: ReactNode
  searchId: string
  searchValue: string
  onSearch: (value: string) => void
  onClear: () => void
  searchPlaceholder: string
  searchLabel: string
  searchList?: string
  searchExtra?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="px-3 sm:px-4">
      <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
        <div className="flex items-center gap-1 rounded-full bg-muted p-0.5 lg:shrink-0" role="group" aria-label="When">
          {dates.map((chip) => (
            <button key={chip.key} type="button" aria-pressed={chip.pressed} onClick={chip.onClick} className={whenSegmentClass(chip.pressed, false)}>
              <span className="truncate">{chip.label}</span>
            </button>
          ))}
          {picker}
        </div>
        <div className="min-w-0 flex-1">
          <SearchField
            id={searchId}
            soft
            value={searchValue}
            onChange={onSearch}
            onClear={onClear}
            placeholder={searchPlaceholder}
            label={searchLabel}
            list={searchList}
          />
          {searchExtra}
        </div>
      </div>
      {children ? (
        <div className="vp-filter-cats mt-2 flex items-center gap-2 overflow-x-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0">
          {children}
        </div>
      ) : null}
    </div>
  )
}
