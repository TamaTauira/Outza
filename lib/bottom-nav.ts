/**
 * Where the bottom navigation replaces the top destination links.
 *
 * Phones (up to 767px wide) and a horizontal dual-screen span use the 7-tab bar.
 * Tablets and desktop keep the header links, so the bar is not stretched across an iPad.
 * The same width is repeated in components/bottom-nav.css — keep them together.
 */

export type BottomNavInput = {
  width: number
  height: number
  pointerCoarse: boolean
  /** Two side-by-side viewport segments, or the legacy single-fold-vertical span. */
  horizontalSegments: number
}

export const BOTTOM_NAV_MAX_WIDTH = 767

/**
 * The marketing surfaces that wear the consumer bottom nav (via the
 * marketing header) without belonging to any consumer section:
 * /promoters, /pricing and /local-ads. No tab is current on these
 * routes — /local-ads in particular is not VibePeep Local (/local),
 * and neither sales page is Explore. Matched on the first path
 * segment so sub-paths behave the same and '/local-ads' can never
 * be read as '/local'.
 */
export function isMarketingPath(pathname: string | null): boolean {
  if (!pathname) return false
  const head = pathname.split('/').filter(Boolean)[0]
  return head === 'promoters' || head === 'pricing' || head === 'local-ads'
}

/**
 * Whether the bar should leave the screen. `null` means keep the current state.
 * Locked (focused field or an open sheet) always shows it, as do the top of the
 * page and the last screenful.
 */
export function navShouldHide(input: {
  scrollY: number
  delta: number
  viewportH: number
  scrollH: number
  locked: boolean
}): boolean | null {
  if (input.locked) return false
  if (input.scrollH <= input.viewportH + 24) return false
  if (input.scrollY <= 8) return false
  if (input.scrollY + input.viewportH >= input.scrollH - 48) return false
  if (input.delta > 6) return true
  if (input.delta < -6) return false
  return null
}

/** Pop the Saved count only after the bar is live and the count actually grows. */
export function shouldPopSaved(prev: number | null, next: number, ready: boolean): boolean {
  if (!ready || prev == null) return false
  return next > prev
}

/**
 * Pixels at the bottom of the layout viewport that the browser's own chrome
 * paints over, leaving a fixed bottom bar's lowest rows unreachable. Chrome
 * on iOS expands its bottom toolbar across the page instead of shrinking the
 * viewport the way Safari does, and the bar's label row sat behind it: the
 * labels showed while scrolling (toolbar collapsed) and vanished at rest.
 * The visual viewport is the part of the layout viewport actually shown, so
 * whatever it does not cover at the bottom is covered by chrome. The strip
 * is measured from the layout viewport's bottom edge, so it already spans
 * the home-indicator zone — the CSS takes the larger of this and the safe
 * area, never the sum. Pinch zoom also shrinks the visual viewport, but in
 * layout units: that gap is page beyond the zoom window, not chrome, so a
 * non-1 scale zeroes the inset. A likely keyboard (text-entry focus) zeroes
 * it too — the bar's locked state handles the keyboard — and any gap is
 * capped, so a keyboard-sized reading can never lift the bar by itself.
 */
export function obscuredBottomInset(input: {
  innerHeight: number
  vvHeight: number | null
  vvOffsetTop: number
  vvScale: number | null
  keyboardLikely: boolean
}): number {
  if (input.keyboardLikely) return 0
  if (input.vvHeight == null || !(input.vvHeight > 0)) return 0
  if (input.vvScale == null || !Number.isFinite(input.vvScale) || Math.abs(input.vvScale - 1) > 0.01) return 0
  const raw = input.innerHeight - input.vvHeight - input.vvOffsetTop
  if (!Number.isFinite(raw) || raw <= 0) return 0
  return Math.min(Math.round(raw), 160)
}

const NON_TEXT_INPUT_TYPES = new Set(['checkbox', 'radio', 'range', 'file', 'button', 'submit', 'reset', 'color', 'hidden', 'image'])

/**
 * Whether an element is a text-entry field — the kind that opens the
 * software keyboard. Buttons, checkboxes, ranges and focus resting on a
 * sheet do not count: they open no keyboard, so the bottom inset must keep
 * tracking while they hold focus. Pure descriptor in, boolean out, so the
 * rule is testable without a DOM.
 */
export function isTextEntryField(el: { tag: string; type?: string; isContentEditable: boolean } | null): boolean {
  if (!el) return false
  if (el.isContentEditable) return true
  if (el.tag === 'TEXTAREA' || el.tag === 'SELECT') return true
  if (el.tag === 'INPUT') return !NON_TEXT_INPUT_TYPES.has((el.type ?? 'text').toLowerCase())
  return false
}

export function wantsBottomNav(input: BottomNavInput): boolean {
  if (input.horizontalSegments >= 2) return true
  return input.width <= BOTTOM_NAV_MAX_WIDTH
}

/**
 * Pixels the mascot must stay above. `navOffset` is the rendered bottom bar
 * (including the safe area). On a vertical fold the bar lives on the other
 * screen, so the figure only needs a small margin inside its own segment.
 * The speech bubble is painted above the figure, so clearing the figure
 * clears the bubble too.
 */
export function roamBottomChrome(opts: {
  mobile: boolean
  map: boolean
  navOffset: number
  segmentLimited: boolean
}): number {
  if (opts.segmentLimited) return opts.map ? 160 : 36
  const base = opts.map ? (opts.mobile ? 176 : 36) : opts.mobile ? 96 : 20
  const air = opts.navOffset > 0 ? 16 : 0
  return base + opts.navOffset + air
}

/**
 * C1 (Ruthless Audit v3, owner-approved 2026-12-04): the bottom nav's
 * label geometry, as pure numbers so the fit is testable without a DOM.
 * The CSS in components/bottom-nav.css implements exactly these values:
 * the Ask orb is 52px across, centred in a fixed 54px Ask column
 * (x-centre ±27px, so the orb's bounding box never leaves its column),
 * and Itinerary holds a fixed 64px column while the other five tabs
 * share what remains. At 390px and 375px that leaves the orb and the
 * Itinerary label with zero horizontal overlap.
 */
export const ASK_ORB_PX = 52
export const ASK_COLUMN_PX = 54
export const ITINERARY_COLUMN_PX = 64
export const NAV_TAB_COUNT = 7

export type NavBox = { left: number; right: number; top: number; bottom: number }

/** Widths of the seven nav columns at a given viewport width, left to right. */
export function navColumnWidths(viewportWidth: number): number[] {
  const other = (viewportWidth - ASK_COLUMN_PX - ITINERARY_COLUMN_PX) / (NAV_TAB_COUNT - 2)
  return [other, other, other, ASK_COLUMN_PX, ITINERARY_COLUMN_PX, other, other]
}

/** Horizontal overlap in px between two boxes; 0 when they merely touch or clear. */
export function horizontalOverlapPx(a: { left: number; right: number }, b: { left: number; right: number }): number {
  return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
}

/** Overlap in px between two boxes on both axes; 0 when either axis clears. */
export function boxOverlapPx(a: NavBox, b: NavBox): number {
  const vertical = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  if (vertical <= 0) return 0
  return horizontalOverlapPx(a, b)
}

/**
 * The Ask orb's box versus the Itinerary label's box (the label taken at
 * its full column width — the widest it can ever paint), laid out from
 * the column widths above. The orb is vertically raised, but the boxes
 * are compared on the horizontal axis the audit measured: the returned
 * overlap must be 0 at the asserted phone widths.
 */
export function askOrbItineraryOverlapPx(viewportWidth: number): number {
  const widths = navColumnWidths(viewportWidth)
  const askLeft = widths[0] + widths[1] + widths[2]
  const orbLeft = askLeft + (ASK_COLUMN_PX - ASK_ORB_PX) / 2
  const orb = { left: orbLeft, right: orbLeft + ASK_ORB_PX }
  const itinerary = { left: askLeft + ASK_COLUMN_PX, right: askLeft + ASK_COLUMN_PX + ITINERARY_COLUMN_PX }
  return horizontalOverlapPx(orb, itinerary)
}
