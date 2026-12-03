import type { ReactNode } from 'react'
import { SearchField } from '@/components/ui/search-field'
import { writeSharedSearch } from '@/lib/shared-search'
import { cn } from '@/lib/utils'

/**
 * Segmented-bar language shared by the browse controls: a muted pill
 * track with 2px padding and 44px segments. Every pill, chip and
 * segmented control on the site shares one selected treatment (R-55):
 * brand orange with near-black ink, the pressed-chip colours — the
 * view toggle, the category chips and the shared Chip all read
 * selected the same way. On narrow screens the segments share the
 * track width — the date segment takes a wider share, with a floor at
 * its own content size so its calendar icon and label never clip or
 * squeeze on long labels ("Wed, 31 Dec") — and on wide screens they
 * size to their content, like the toggle itself.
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

/** Class for the date-picker trigger, which renders as a segment. */
export function filterChipClass(pressed: boolean) {
  return whenSegmentClass(pressed, true)
}

/**
 * Class for a segment of a SegmentBar, in the segmented language —
 * sized to its content rather than flexed to an equal share of the
 * track. A SegmentBar is only as wide as its segments, so the sharing
 * sizing would squeeze the longer label ("Reset Filters") into the
 * shorter segment's width and push its text onto the track's edge.
 */
export function filterSegmentClass(pressed: boolean) {
  return whenSegmentClass(pressed, false, true)
}

/**
 * One segmented bar in the shared language — the same muted pill
 * track, padding and segment type — for a control that is not a When
 * bar (the Saved toggle family). Sharing the track markup and the
 * segment class keeps every segmented control in the one treatment
 * instead of per-surface copies.
 */
export function SegmentBar({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center gap-1 rounded-full bg-muted p-0.5" role="group" aria-label={label}>
      {children}
    </div>
  )
}

/**
 * The browse control chrome, collapsed to ONE sticky row (audit v3
 * H2): [Search] [Filters, with its active-count badge] [Board/List/Map
 * icon toggle]. The row is 64px tall — the 48px view toggle (44px
 * segments in a 2px-padded track; the search field and the Filters
 * button are 44px) plus 8px of padding above and below — and it pins
 * under the site header while the panel scrolls. The Day/Night/
 * Weekend/date segmented bar that used to sit above the search field
 * is gone: the one "when?" model now lives in the filter panel's When
 * section (Day / Night / Weekend / Pick a date + From/To). The
 * category/type rail still renders below the row (the `children`),
 * outside the sticky element, and the count line still follows it —
 * the collapse removes chrome rows, not the rail or the count.
 * Discover and Local both render this component with their own
 * search/filters/view controls slotted in, so the row can never
 * drift between the two surfaces.
 *
 * Phone-width field geometry (fix round, from the pre-live rig): the
 * shared SearchBar form is built to wrap — its input carries a
 * 144px minimum and basis, and under 380px the bar switches to an
 * auto height with vertical padding. In this row's ~150px slot that
 * wrapped the input out of the pill entirely (the placeholder
 * painted over the rail below) and would have broken the 64px row
 * height at 375px. The SearchField className above therefore pins
 * the form to one line at the 44px control height and lets the
 * input shrink below its floor (min-w-0 on the input itself), so
 * the icon and the text stay inside the pill, vertically centred,
 * and the field clips its own text when space is short.
 */
export function FilterBar({
  searchId,
  searchValue,
  onSearch,
  onClear,
  searchPlaceholder,
  searchLabel,
  searchList,
  searchExtra,
  filtersControl,
  viewControl,
  children,
}: {
  searchId: string
  searchValue: string
  onSearch: (value: string) => void
  onClear: () => void
  searchPlaceholder: string
  searchLabel: string
  searchList?: string
  searchExtra?: ReactNode
  /** The Filters button (with active-count badge) that opens the filter panel. */
  filtersControl: ReactNode
  /** The Board/List/Map toggle for this surface. */
  viewControl: ReactNode
  children?: ReactNode
}) {
  return (
    <>
      <div className="sticky top-[var(--vp-header-offset)] z-30 bg-card px-3 py-2 sm:px-4">
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <SearchField
              id={searchId}
              soft
              className="flex-nowrap max-[380px]:h-11 max-[380px]:py-0 [&_input]:min-w-0"
              value={searchValue}
              onChange={(value) => { writeSharedSearch(value); onSearch(value) }}
              onClear={() => { writeSharedSearch(''); onClear() }}
              placeholder={searchPlaceholder}
              label={searchLabel}
              list={searchList}
            />
            {searchExtra}
          </div>
          {filtersControl}
          {viewControl}
        </div>
      </div>
      {children ? (
        <div className="px-3 sm:px-4">
          <div className="vp-filter-cats flex items-center gap-2 overflow-x-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [&>*]:shrink-0">
            {children}
          </div>
        </div>
      ) : null}
    </>
  )
}
