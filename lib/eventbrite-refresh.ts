/**
 * Pure sweep planning for the Eventbrite source — the continuation
 * half of lib/sources/eventbrite.ts, mirroring lib/moshtix-refresh.ts.
 *
 * The walk is deterministic: INGEST_CITIES in order, the two listings
 * (all-events, then free--events) per city, and 31-day windows from
 * Sydney today out to the horizon. It used to restart from the first
 * city on every run and die at the source time budget (~512 events),
 * so nothing past the prefix was ever re-verified — a stale listing
 * deep in the walk (the BEAUTY WAREHOUSE SALE) kept its flattened
 * span for days. The walk now persists its position in the job
 * watermark after every run and resumes there while the previous
 * sweep is still open, exactly like Moshtix: progress accumulates
 * across hourly runs until the walk completes and the sweep closes.
 *
 * Watermark packing (job 'eventbrite'): cursorAt is the walk's
 * Sydney date (UTC midnight of the date key), cursorPage is the
 * global unit index, cursorPageSize packs the position inside the
 * unit's window — (leaf start offset in days from the window start,
 * leaf span in days, next page) — and the sweep id rides in the
 * watermark's sweepId field. A finished sweep stores a zeroed
 * cursor.
 */

/** How far the date walk runs (~24 months leaves a margin without scanning years of nothing). */
export const EB_HORIZON_DAYS = 730
export const EB_WINDOW_DAYS = 31
/** The public listing's page safety cap; a packed next page never exceeds it. */
export const EB_MAX_PAGE = 60
/** Listings walked per city, in order: all-events, then free--events. */
export const EB_LISTING_COUNT = 2

function ymdUtc(ymd: string): number {
  return Date.parse(`${ymd}T00:00:00Z`)
}

function addDays(ymd: string, n: number): string {
  const d = new Date(ymdUtc(ymd))
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

function spanDays(a: string, b: string): number {
  return Math.round((ymdUtc(b) - ymdUtc(a)) / 86400000)
}

/** Window start date keys for a walk beginning on `todayKey`, in walk order. */
export function eventbriteWindowStarts(todayKey: string): string[] {
  const horizon = addDays(todayKey, EB_HORIZON_DAYS)
  const starts: string[] = []
  for (let start = todayKey; start <= horizon; start = addDays(start, EB_WINDOW_DAYS)) starts.push(start)
  return starts
}

export function eventbriteUnitCount(cityCount: number, windowCount: number): number {
  return cityCount * EB_LISTING_COUNT * windowCount
}

/** Global unit index for (city, listing, window), in walk order. */
export function encodeEventbriteUnit(cityIdx: number, listingIdx: number, windowIdx: number, windowCount: number): number {
  return (cityIdx * EB_LISTING_COUNT + listingIdx) * windowCount + windowIdx
}

export function decodeEventbriteUnit(unit: number, windowCount: number): { cityIdx: number; listingIdx: number; windowIdx: number } {
  const windowIdx = unit % windowCount
  const rest = Math.floor(unit / windowCount)
  return { cityIdx: Math.floor(rest / EB_LISTING_COUNT), listingIdx: rest % EB_LISTING_COUNT, windowIdx }
}

/**
 * A position inside the walk. `unit` is the global unit index;
 * leafStart/leafEnd/nextPage locate the walk inside that unit's
 * window: the next page to read is `nextPage` of the leaf (leafStart,
 * leafEnd). leafStart null means the unit has not been entered (or
 * the previous unit just completed). A leafStart one day past a
 * leaf's end, with leafEnd equal to it, is the completion marker for
 * that leaf.
 *
 * `parked` is provenance: the position is a FAILURE park (the walk
 * was stopped at this leaf by a failed or unreadable page), not a
 * completion marker. The two are otherwise byte-identical for a
 * single-day leaf — the completion marker for day D is the position
 * of leaf [D+1, D+1] — so the distinction has to travel with the
 * position; see packEventbriteLeaf for how it survives the watermark.
 */
export type EbPosition = {
  unit: number
  leafStart: string | null
  leafEnd: string | null
  nextPage: number
  parked?: boolean
}

export const EB_FRESH_POSITION: EbPosition = { unit: 0, leafStart: null, leafEnd: null, nextPage: 1 }

/**
 * Walk order on positions: unit first; inside a unit, a position
 * with no leaf (the unit not yet entered) precedes every leaf, then
 * leaf start, then next page. Negative when a walks before b.
 */
export function compareEbPositions(a: EbPosition, b: EbPosition): number {
  if (a.unit !== b.unit) return a.unit - b.unit
  if (a.leafStart === b.leafStart) return a.nextPage - b.nextPage
  if (a.leafStart == null) return -1
  if (b.leafStart == null) return 1
  return a.leafStart < b.leafStart ? -1 : 1
}

/**
 * The position a run persists: the earliest point at which a page
 * fetch failed, when one did — the walk may read past a gap, but the
 * saved cursor never points past unread pages, so the next run
 * resumes at the gap. Null failure → the furthest-read position.
 */
export function ebSweepEndPosition(pos: EbPosition, failedAt: EbPosition | null): EbPosition {
  return failedAt && compareEbPositions(failedAt, pos) < 0 ? failedAt : pos
}

/**
 * A sweep is finished only when the walk reached the end unstopped
 * AND no page fetch failed along the way: a run with a gap in it
 * stays open, however far it read.
 */
export function ebSweepFinished(pos: EbPosition, unitCount: number, stopped: boolean, failedAt: EbPosition | null): boolean {
  return !stopped && !failedAt && pos.unit >= unitCount
}

/**
 * The packed page value that marks a failure park. Real pages clamp to
 * EB_MAX_PAGE (60) and the field is 6 bits, so 61 is free: a position
 * parked by a failure at page 1 packs with this page instead, and
 * unpacks with `parked: true` and nextPage 1. Provenance is only
 * encoded for page-1 parks — a mid-leaf park packs its real page and
 * carries no claim about why the walk stopped there.
 */
export const EB_PARKED_PAGE = 61

/** Pack a position's in-window leaf into the watermark's page-size integer. 0 = unit not entered. */
export function packEventbriteLeaf(pos: EbPosition, windowStart: string): number {
  if (!pos.leafStart || !pos.leafEnd) return 0
  const offset = spanDays(windowStart, pos.leafStart)
  const span = spanDays(pos.leafStart, pos.leafEnd)
  const page = pos.parked && pos.nextPage <= 1 ? EB_PARKED_PAGE : Math.min(Math.max(pos.nextPage, 1), EB_MAX_PAGE)
  if (offset < 0 || offset > 31 || span < 0 || span > 31) return 0
  return (offset * 32 + span) * 64 + page
}

/** Inverse of packEventbriteLeaf; null when the packed value holds no leaf. */
export function unpackEventbriteLeaf(packed: number, windowStart: string): { leafStart: string; leafEnd: string; nextPage: number; parked?: boolean } | null {
  if (!Number.isFinite(packed) || packed <= 0) return null
  const rawPage = packed % 64
  const rest = Math.floor(packed / 64)
  const span = rest % 32
  const offset = Math.floor(rest / 32)
  const parked = rawPage === EB_PARKED_PAGE
  const page = parked ? 1 : rawPage
  if (page < 1 || page > EB_MAX_PAGE || offset > 31) return null
  const leafStart = addDays(windowStart, offset)
  return { leafStart, leafEnd: addDays(leafStart, span), nextPage: page, ...(parked ? { parked: true } : {}) }
}

export function newEventbriteSweepId(now: number = Date.now(), entropy: number = Math.floor(Math.random() * 0x1000000)): string {
  const stamp = Math.floor(now).toString(36)
  const noise = Math.floor(Math.abs(entropy)).toString(36).padStart(4, '0').slice(-4)
  return `eb${stamp}${noise}`.slice(0, 24)
}

/**
 * Whether the previous finished Eventbrite run left its sweep open —
 * moshtixPreviousSweepOpen's rule, unchanged: a chunk that reported
 * `more` is open; a chunk that already reported completion is
 * closed, even if a cursor was left behind; a budget cut with no
 * sweep mark at all is still open (the cursor is the rest of that
 * pass).
 */
export function eventbritePreviousSweepOpen(flags: { more: boolean; unmarked: boolean; partial?: boolean } | null | undefined): boolean {
  if (!flags) return false
  if (flags.more) return true
  return flags.unmarked === true && flags.partial === true
}

export type EventbriteStoredCursor = {
  unit: number
  leaf: { leafStart: string; leafEnd: string; nextPage: number; parked?: boolean } | null
  sweepId: string | null
}

/**
 * Decide where a run starts. It continues the stored position only
 * while the previous sweep is still open, the stored walk date is
 * still today's Sydney date (the whole window geometry hangs off
 * that date — a rolled date restarts the walk), the stored unit is
 * inside today's walk, and some progress was actually stored.
 * Anything else starts a fresh sweep under a fresh id.
 */
export function eventbriteSweepPlan(input: {
  todayKey: string
  storedDateKey: string | null
  stored: EventbriteStoredCursor | null
  previousOpen: boolean
  unitCount: number
  nextSweepId: string
}): { position: EbPosition; sweepId: string; continuation: boolean } {
  const stored = input.stored
  const hasProgress = !!stored && (stored.unit > 0 || stored.leaf != null)
  const continuation = !!(
    input.previousOpen &&
    stored &&
    hasProgress &&
    stored.sweepId &&
    input.storedDateKey === input.todayKey &&
    stored.unit >= 0 &&
    stored.unit < input.unitCount
  )
  if (!continuation || !stored) {
    return { position: { ...EB_FRESH_POSITION }, sweepId: input.nextSweepId, continuation: false }
  }
  return {
    position: {
      unit: stored.unit,
      leafStart: stored.leaf?.leafStart ?? null,
      leafEnd: stored.leaf?.leafEnd ?? null,
      nextPage: stored.leaf?.nextPage ?? 1,
      ...(stored.leaf?.parked ? { parked: true } : {}),
    },
    sweepId: stored.sweepId as string,
    continuation: true,
  }
}

/**
 * What the walk does when it reaches a leaf (a non-splitting window
 * node) while resuming:
 * - a leaf that ends before the resume point was fully read last
 *   run — skip it without fetching;
 * - the exact resume leaf resumes at its next unread page;
 * - anything else (a leaf containing the resume point but not equal
 *   to it, a leaf after it, or no resume in this unit) walks from
 *   page 1 — re-reading is safe, skipping would not be.
 */
export function ebLeafResume(
  position: EbPosition | null,
  unit: number,
  leafStart: string,
  leafEnd: string,
): { action: 'skip' } | { action: 'walk'; fromPage: number } {
  if (!position || position.unit !== unit || position.leafStart == null || position.leafEnd == null) {
    return { action: 'walk', fromPage: 1 }
  }
  if (leafEnd < position.leafStart) return { action: 'skip' }
  if (leafStart === position.leafStart && leafEnd === position.leafEnd) {
    return { action: 'walk', fromPage: Math.min(Math.max(position.nextPage, 1), EB_MAX_PAGE) }
  }
  return { action: 'walk', fromPage: 1 }
}
