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
