import { unstable_cache } from 'next/cache'
import { PUBLIC_EVENT_TAG, PUBLIC_REVALIDATE_SECONDS } from '@/lib/http-cache'
import { prisma } from '@/lib/prisma'
import { Prisma } from '@prisma/client'
import { sydneyToday } from '@/lib/event-store'
import { activeTierMap } from '@/lib/promotions'
import { CITY_NAMES, boardCitiesFor, cityDef } from '@/lib/cities'
import { areaGroupFor, categoryStyles, knownCategories, knownSubTags, matchesAreaGroup, presentListing } from '@/lib/categories'
import { addressInOtherState, isPastEvent, namesAnotherTown } from '@/lib/seo'
import { coordsFitCity } from '@/lib/travel'
import { collapseShowings, createShowingCollapser, hiddenFromPublic, sameShowing, type PublicSession, type ShowingCollapser } from '@/lib/listing-visibility'
import { correctPin, placeFromText } from '@/lib/venue-place'
import { imageAssetSelect } from '@/lib/images/spec'
import { eventPictureSelect, sanitisePublicImage } from '@/lib/images/display-spec'
import { PUBLIC_EVENT_AND, isCancelledStatus, titleHeldBack, looksLikeStreetAddress, publicAddressMatch, publicDescriptionMatch, publicSearchWordsMatch, presentedSuburbMatches, publicSearchWords, publicSearchWordsTruncated, publicVenueMatch, redactCommunityPublic, schoolContentTreatment, stripCommunityGateFields, NOT_CANCELLED_STATUS_WHERE, escapeLikePattern } from '@/lib/community-shared'
import { priceWhere } from '@/lib/ai-search-query'
import { tagForms } from '@/lib/ai-search-rank'
import { minutesOf } from '@/lib/listing-window'
import { endedRowCount, statedPinCounts } from '@/lib/count-truth'
import { toSydneyParts } from '@/lib/event-store-parts'
import { isPaidListing } from '@/lib/quality'

export const BOARD_SELECT = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true,
  allDay: true, startsAt: true, endsAt: true,
  venueName: true, venueAddress: true, suburb: true, city: true, isOnline: true,
  // School-judgement inputs only (RED #790 H1): selected so a
  // school sited in description/organiser is judged, stripped
  // in shapeBoard before any payload.
  description: true, organiserName: true,
  category: true, subTags: true, isLGBTI: true, isFree: true,
  price: true, priceMin: true, priceMax: true, ticketUrl: true, sourceUrl: true, organiserUrl: true,
  imageUrl: true, ...eventPictureSelect, latitude: true, longitude: true, status: true, statusSource: true, source: true,
  lastVerifiedAt: true, updatedAt: true, duplicateOfId: true, seriesKey: true,
  communityKey: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, communityFlags: true,
  imageAsset: { select: imageAssetSelect },
} as const

export type BoardArgs = {
  page: number
  limit: number
  search: string
  categories: string[]
  subTags: string[]
  suburb: string
  isFree: boolean
  maxPrice?: number | null
  isLGBTI: boolean
  dateFrom: string
  dateTo: string
  timeFrom?: string
  sortBy: string
  city: string
  promoterId: string
  /** Internal scope for the app venue page; never parsed from the public board query. */
  venueId?: string
}

export function boardWhere(a: BoardArgs): Prisma.EventWhereInput {
  const where: Prisma.EventWhereInput = {
    duplicateOfId: null,
    deletedAt: null,
  }
  const actMisfile: Prisma.EventWhereInput = {
    OR: [
      { suburb: { contains: 'Austl', mode: 'insensitive' } },
      { venueName: { contains: 'Austl', mode: 'insensitive' } },
      { venueAddress: { contains: 'Austl', mode: 'insensitive' } },
      { suburb: { contains: 'Australian Capital Territory', mode: 'insensitive' } },
      { venueAddress: { contains: 'Australian Capital Territory', mode: 'insensitive' } },
    ],
  }
  if (a.city === 'Canberra') {
    where.OR = [{ city: 'Canberra' }, { AND: [{ city: 'Sydney' }, actMisfile] }]
  } else if (a.city && CITY_NAMES.includes(a.city)) {
    // A region board (Sydney, the NSW Coast) also carries its member cities'
    // events — Newcastle files under its own name but shows here.
    const members = boardCitiesFor(a.city)
    if (members.length > 1) where.OR = members.map((name) => ({ city: name }))
    else where.city = a.city
    if (a.city === 'Sydney') where.NOT = actMisfile
  }
  if (a.promoterId) where.promoterId = a.promoterId
  if (a.venueId) where.venueId = a.venueId
  const and: Prisma.EventWhereInput[] = []
  if (a.search) {
    const words = publicSearchWords(a.search)
    // Punctuation/wildcard-only search matches nothing, never
    // the whole board (RED 795 M2/M8).
    if (!words.length) and.push({ id: '__no_search_match__' })
    for (const w of words) {
      and.push({
        OR: [
          { title: { contains: escapeLikePattern(w), mode: 'insensitive' } },
          publicVenueMatch(w),
          { suburb: { contains: escapeLikePattern(w), mode: 'insensitive' } },
          publicAddressMatch(w),
          publicDescriptionMatch(w),
          // The catalogue's own tags are a match arm for the person's word,
          // the way Ask's text clause already treats them: a jazz night the
          // catalogue tags 'Jazz' matches even when its title never says
          // the word. A tag here only ever adds a row the word earns — it
          // is never a gate — so patchy tag coverage limits the gain, not
          // the result.
          { subTags: { hasSome: tagForms(w) } },
        ],
      })
    }
  }
  const styles = knownSubTags(a.subTags)
  if (!styles.length) {
    if (a.categories.length) where.category = { in: a.categories }
  } else if (!a.categories.length) {
    // Styles with no category picked: the styles alone are the filter,
    // as the one style was before styles became a multi-select.
    and.push({ subTags: { hasSome: styles } })
  } else {
    // Each picked category is narrowed by its own selected styles and
    // left whole when none of its styles are selected; the clauses OR
    // together, so an event is in when it satisfies any one of them.
    and.push({
      OR: a.categories.map((name) => {
        const own = categoryStyles(name, styles)
        return own.length ? { category: name, subTags: { hasSome: own } } : { category: name }
      }),
    })
  }
  // An area group label is a location predicate, not a suburb string. The folded-in
  // groups narrow in SQL by filed city and suburb so a full page of them can be
  // gathered; shapeBoard still applies the full predicate (pins included). The
  // home group is what is left over, so it cannot narrow and is shaped only.
  const areaGroup = a.suburb ? areaGroupFor(a.city, a.suburb) : undefined
  if (a.suburb && (!a.suburb.trim() || /[%_\\]/.test(a.suburb) || a.suburb.length > 80)) {
    // Empty/wildcard suburb ask matches nothing (RED 795 M2/M8).
    and.push({ id: '__no_suburb_match__' })
  } else if (a.suburb && !areaGroup) {
    and.push({
      OR: [
        { suburb: a.suburb },
        publicAddressMatch(a.suburb),
        publicVenueMatch(a.suburb),
      ],
    })
  } else if (areaGroup && !areaGroup.storedCities.includes(a.city)) {
    const or: Prisma.EventWhereInput[] = []
    if (areaGroup.storedCities.length) or.push({ city: { in: areaGroup.storedCities } })
    if (areaGroup.suburbs.length) or.push({ suburb: { in: areaGroup.suburbs, mode: 'insensitive' } })
    if (or.length) and.push({ OR: or })
  }
  const price = priceWhere({ isFree: a.isFree, maxPrice: a.maxPrice ?? null })
  if (price) and.push(price)
  and.push(...PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE)
  // Today's listings, plus anything still inside its own calendar span: a
  // multi-day endDate still to run, or an after-midnight finish from
  // yesterday. A future endsAt on its own no longer qualifies a row — a
  // linked donor can recompute endsAt from its own endDate, so the span is
  // what bounds this branch (isPastEvent applies the same rule in shapeBoard).
  const today = sydneyToday()
  const yesterday = new Date(today.getTime() - 86_400_000)
  and.push({
    OR: [
      { date: { gte: today }, OR: [{ endsAt: null }, { endsAt: { gt: new Date() } }] },
      {
        endsAt: { gt: new Date() },
        OR: [{ endDate: { gte: today } }, { endDate: null, date: { gte: yesterday } }],
      },
    ],
  })
  if (a.isLGBTI) where.isLGBTI = true
  if (a.dateFrom) and.push({ date: { gte: new Date(a.dateFrom) } })
  if (a.dateTo) and.push({ date: { lte: new Date(a.dateTo) } })
  if (a.timeFrom && /^\d{2}:\d{2}$/.test(a.timeFrom)) and.push({ time: { gte: a.timeFrom } })
  if (and.length) where.AND = and
  return where
}

/**
 * Public image fields for one shaped row. A redacted image (community
 * school/children rules nulled imageUrl) must not survive through a
 * derivative manifest: imageDisplay.base and imageAsset variants both
 * construct URLs of the same picture, so both null with it. A kept
 * image carries only the public manifest shape — derivative base and
 * widths a client resolves from, never pipeline status, attempts or
 * source hash. Every public board and app-door card passes through
 * here, so this is the one sanitising point.
 */
export function sanitiseBoardImage<T extends { imageUrl?: string | null; imageDisplay?: unknown; imageAsset?: unknown }>(row: T): T {
  return sanitisePublicImage(row)
}

/** Pre-collapse shaping: redact, judge, search-oracle hold.
 * Collapse is NOT applied here (RED 799 M-A) — the gather
 * carries slot state across shaping slices, so a duplicate
 * pair straddling a slice boundary collapses exactly as it
 * would in the whole set. */
export function shapeBoardRows(events: Prisma.EventGetPayload<{ select: typeof BOARD_SELECT }>[], city: string, search = '') {
  let shown = events.map((e) => {
    const opened = redactCommunityPublic(e)
    const listed = sanitiseBoardImage(presentListing(opened))
    const place = placeFromText({ venueAddress: listed.venueAddress, venueName: listed.venueName, suburb: listed.suburb, city: listed.city })
    const hidePin = (!!listed.communityKey && listed.locationVisibility !== 'PRECISE') || !!listed.isOnline
    const pin = hidePin ? { lat: null, lng: null } : correctPin(listed.latitude, listed.longitude, place, listed.city)
    // Gate + judgement-only fields do not ride the payload.
    const { organiserName: _organiserName, ...rest } = stripCommunityGateFields(listed)
    return { ...rest, suburb: place.suburb ?? listed.suburb, latitude: pin.lat, longitude: pin.lng }
  })
  if (city && CITY_NAMES.includes(city)) {
    const def = cityDef(city)
    shown = shown.filter((e) => {
      if (isPastEvent(e) || hiddenFromPublic(e) || titleHeldBack(e.title) || isCancelledStatus(e.status)) return false
      const blob = [e.venueAddress, e.venueName, e.suburb].filter(Boolean).join(' ')
      if (addressInOtherState(blob, def) || namesAnotherTown(city, e)) return false
      // A region member's event is measured against its own city, not the board's:
      // a Newcastle pin is 117km from Sydney but right at home in Newcastle.
      const home = e.city && boardCitiesFor(city).includes(e.city) ? e.city : city
      if (e.latitude != null && e.longitude != null && !coordsFitCity(e.latitude, e.longitude, home)) return false
      return true
    })
  } else {
    shown = shown.filter((e) => !isPastEvent(e) && !hiddenFromPublic(e) && !titleHeldBack(e.title) && !isCancelledStatus(e.status))
  }
  // Search-oracle hold (RED #790 H2): a word that only matched
  // a redacted title/venue/address in SQL does not return the
  // row; every search word must be in the presented fields.
  if (search) {
    const words = publicSearchWords(search)
    // Presented description (RED 793 M2): the redacted
    // description the detail page publishes is a search field;
    // it is stripped from the board payload right after.
    shown = words.length ? shown.filter((e) => publicSearchWordsMatch(e, words)) : []
  }
  shown = shown.map(({ description: _description, ...rest }) => rest) as typeof shown
  return shown
}

type ShapedBoardRow = ReturnType<typeof shapeBoardRows>[number]

/**
 * Post-collapse filters, applied to collapsed rows exactly as
 * whole-set shaping always applied them (winner's category,
 * merged price): category, suburb oracle hold, free/price.
 * The gather finalises through this, so page-mode needed
 * counts post-filter rows and a price disagreement blanked
 * by collapse is judged on the merged fields, never on one
 * copy (RED 799 M-A).
 */
export function filterCollapsedBoardRows(rows: ShapedBoardRow[], city: string, categories: string[], suburb: string, isFree = false, maxPrice: number | null = null): ShapedBoardRow[] {
  let shown = rows
  if (categories.length) shown = shown.filter((e) => categories.includes(e.category))
  if (suburb) {
    const group = areaGroupFor(city, suburb)
    if (group) {
      shown = shown.filter((e) => matchesAreaGroup(e, city, group))
    } else {
      // Suburb-filter oracle hold (RED 791 H-B): the SQL gather
      // arms match raw venue/address text, so the presented row
      // must carry the asked suburb itself — and a suburb value
      // that is really a school/street string holds every row,
      // however the raw fields matched it in SQL.
      const oracleShape = schoolContentTreatment({ venueName: suburb }) || looksLikeStreetAddress(suburb) || !suburb.trim()
      shown = oracleShape ? [] : shown.filter((e) => presentedSuburbMatches(e, suburb))
    }
  }
  // Free means stated free (RED 800 L-d): a slot whose copies
  // disagree on price resolves to unknown (isFree false,
  // price null) and must not pass the free filter on
  // not-paid alone.
  if (isFree) shown = shown.filter((e) => e.isFree && !isPaidListing(e))
  if (maxPrice != null) {
    shown = shown.filter((e) => {
      if (e.isFree) return !isPaidListing(e)
      return typeof e.priceMin === 'number' && e.priceMin <= maxPrice
    })
  }
  return shown
}

/** Whole-set shaping: shape, collapse, filter. The gather
 * path produces the identical sequence incrementally OVER
 * THE GATHERED ROWS (RED 800 L-d: page mode stops early, so
 * a duplicate copy beyond the gathered chunks never merges
 * into its slot — see gatherBoardRows). */
export function shapeBoard(events: Prisma.EventGetPayload<{ select: typeof BOARD_SELECT }>[], city: string, categories: string[], suburb: string, isFree = false, maxPrice: number | null = null, search = '') {
  return filterCollapsedBoardRows(collapseShowings(shapeBoardRows(events, city, search)), city, categories, suburb, isFree, maxPrice)
}

type ShapedRow = ReturnType<typeof shapeBoard>[number]

/** A shaped row as the gather dedupe sees it: an id plus the session fields sameShowing reads. */
type ShowingRow = PublicSession & { id: string; date: Date }

/**
 * Accumulates the shaped rows of one board query through ONE
 * showing collapser (RED 799 M-A): slot state — winner,
 * profile, every copy's price statement — carries across
 * shaping slices and scan chunks, so collapse semantics are
 * identical to whole-set collapse OVER THE GATHERED ROWS
 * however the slices fall (RED 800 L-d: not whole-set
 * identity beyond the gathered chunks in page mode). A repeated id is one listing, dropped before
 * the collapser (the same row re-read across a chunk edge is
 * not a second price statement).
 */
export interface BoardGather<T extends ShowingRow> {
  readonly rows: T[]
  ids: Set<string>
  collapser: ShowingCollapser<T>
}

export function newBoardGather<T extends ShowingRow>(): BoardGather<T> {
  const collapser = createShowingCollapser<T>()
  return {
    ids: new Set(),
    collapser,
    get rows() { return collapser.rows() },
  }
}

/** Adds one shaped row to the gather. Returns false when it copies a kept row. */
export function gatherShapedRow<T extends ShowingRow>(gather: BoardGather<T>, row: T): boolean {
  if (gather.ids.has(row.id)) return false
  gather.ids.add(row.id)
  return gather.collapser.add(row)
}

// How a board query scans its matching set. The board itself (EventList
// and the server seed) always asks for a bounded date span, and its total
// must be exact — the count line, totalPages and "Show N more" all print
// it — so a bounded query always gathers the full shaped sequence. A
// query with no date bound can match the whole future catalogue (the
// homepage search suggestions ask for a search word with no dates at
// all), and gathering all of it to serve a six-row page is a ~400x
// row-volume regression on a shared 25-connection database. So an
// unbounded query only gathers exactly when the raw matching set is
// small; above the threshold it gathers just the requested page plus
// one lookahead row, and its total is then a lower bound, flagged as
// such (totalExact: false) rather than passed off as an exact count.
// No surface that prints the total as an exact number uses an unbounded
// query: EventList and the seed are always date-bounded, and the search
// page prints the total only when totalExact says it is one (otherwise
// it states how many rows it is showing — see searchCountLine).
export const BOARD_EXACT_RAW_THRESHOLD = 2000
export const BOARD_SCAN_TAKE = 300
// Safety valves, not silent truncations: if a scan ever reaches one,
// the pass stops, logs, and flags the result (scanTruncated) so the
// total is never presented as exact when it is partial.
export const BOARD_SCAN_MAX_RAW = 60_000
const PAGE_SCAN_MAX_RAW = 4_000

export interface BoardScanPlan {
  mode: 'exact' | 'page'
  /** Shaped rows the gather needs before it may stop (page mode only). */
  needed: number
  /** skip + limit: the last row index the requested page slices. */
  pageEnd: number
  maxRaw: number
  take: number
}

export function boardScanPlan(a: BoardArgs, rawCount: number | null): BoardScanPlan {
  const skip = (a.page - 1) * a.limit
  if ((a.dateFrom && a.dateTo) || (rawCount != null && rawCount <= BOARD_EXACT_RAW_THRESHOLD)) {
    // Exact mode walks the whole set: one wide chunk avoids
    // repeating the expensive search where per 300-row chunk
    // (RED 797 M-b: live-music exact gather timed out at 60s).
    const take = Math.max(BOARD_EXACT_RAW_THRESHOLD, a.limit)
    return { mode: 'exact', needed: Number.POSITIVE_INFINITY, pageEnd: skip + a.limit, maxRaw: BOARD_SCAN_MAX_RAW, take }
  }
  const take = Math.max(BOARD_SCAN_TAKE, a.limit)
  return { mode: 'page', needed: skip + a.limit + 1, pageEnd: skip + a.limit, maxRaw: PAGE_SCAN_MAX_RAW, take }
}

export interface BoardGatherOutcome<T> {
  rows: T[]
  scanned: number
  /** The raw scan ran to the end of the matching set. */
  exhausted: boolean
  /** A safety cap stopped the scan early; the total is partial. */
  scanTruncated: boolean
  /** rows.length is the exact shaped count of the whole matching set. */
  totalExact: boolean
  hasMore: boolean
}

/**
 * Walks the matching set in chunks, shaping and collapsing as
 * it goes. Exact mode walks to the end; page mode stops once
 * the requested page (plus one lookahead row, so hasMore is
 * known) is gathered. `finalise` applies the post-collapse
 * filters; page-mode needed counts finalised rows, so a slot
 * whose merged price/category filters it out never fills the
 * page on paper (RED 799 M-A).
 *
 * Page-mode duplicate boundary (RED 800 L-d, declared): the
 * gathered sequence is identical to whole-set shaping over
 * the gathered rows only. A duplicate copy in a chunk page
 * mode never fetched does not merge into its page slot, so
 * the slot's winner/merged price — and a free/price filter
 * verdict on it — can differ from whole-set shaping (402-row
 * construction: free copy first, paid copy last, page-mode
 * free filter includes the slot whole-set excludes). Two
 * mitigants, neither a guarantee: (1) duplicate-aware
 * lookahead shapes candidate copies from the unshaped
 * remainder of the already-fetched chunk (same day + title/
 * venue token overlap) and merges those that collapse into
 * a gathered slot, at no extra query; (2) the scan order
 * (date, time, title, id) clusters same-showing copies —
 * same day, start within 45 minutes, similar title — so a
 * copy beyond the fetched chunk needs hundreds of intervening
 * same-day rows in that time/title window, or the title-sort
 * equivalent. Exact mode gathers the whole set and has no
 * such boundary. totalExact:false already flags page mode.
 *
 * Deep pages (RED 799 L5, declared): page N re-gathers from
 * the start of the matching set — there is no cursor into a
 * shaped sequence whose order depends on collapse — so a
 * cold deep page costs roughly N pages of shaping plus the
 * SQL offset scan (measured pre-fix: comedy page 7 cold
 * 10.23s). The adaptive slice below bounds the overshoot and
 * the finalise recomputation; it does not change the
 * re-gather shape. Cached pages (60s feed cache) do not pay
 * it twice.
 */
export async function gatherBoardRows<T extends ShowingRow>(
  fetchChunk: (skip: number, take: number) => Promise<unknown[]>,
  shape: (rows: never[]) => T[],
  plan: BoardScanPlan,
  finalise: (rows: T[]) => T[] = (rows) => rows,
): Promise<BoardGatherOutcome<T>> {
  const gather = newBoardGather<T>()
  let scanned = 0
  let exhausted = false
  let scanTruncated = false
  const finalisedCount = () => finalise(gather.rows).length
  for (;;) {
    if (scanned >= plan.maxRaw) {
      scanTruncated = true
      console.error(`[board-feed] scan cap reached (${plan.maxRaw} raw rows, mode ${plan.mode}); total is partial`)
      break
    }
    const take = Math.min(plan.take, plan.maxRaw - scanned)
    const events = await fetchChunk(scanned, take)
    scanned += events.length
    // Page-mode shaping slice (RED 798 M5): shaping is the JS
    // half of common-word search latency (redaction + school
    // judgement over every fetched description). Shape in
    // slices and stop once the page plus lookahead is filled;
    // the unshaped remainder is not counted — total stays the
    // gathered lower bound with totalExact:false, exactly as
    // declared. Exact mode shapes everything, as before.
    // Collapse slot state carries across slices (RED 799 M-A),
    // so the slice size cannot change collapse semantics.
    // Adaptive slice (RED 799 L5): a deep page shapes in
    // larger slices (bounded overshoot past needed) instead
    // of re-finalising every 50 rows.
    const SHAPE_SLICE = plan.mode === 'page'
      ? Math.max(50, Math.min(300, plan.needed))
      : 50
    // Cheap-remainder exactness (RED 799 L5): when this chunk
    // ends the matching set (short chunk) and the unshaped
    // remainder is one cheap slice, shape it and keep the
    // total exact instead of forfeiting exactness for a
    // handful of rows (raw 80, limit 48 was inexact).
    const CHEAP_REMAINDER = 250
    let shapedAll = true
    for (let at = 0; at < events.length; at += SHAPE_SLICE) {
      for (const row of shape(events.slice(at, at + SHAPE_SLICE) as never[])) gatherShapedRow(gather, row)
      if (plan.mode === 'page' && finalisedCount() >= plan.needed) {
        const remainder = events.length - (at + SHAPE_SLICE)
        if (remainder > 0 && remainder <= CHEAP_REMAINDER && events.length < take) {
          for (const row of shape(events.slice(at + SHAPE_SLICE) as never[])) gatherShapedRow(gather, row)
          shapedAll = true
        } else {
          shapedAll = at + SHAPE_SLICE >= events.length
          // Duplicate-aware lookahead (RED 800 L-d): shape
          // only remainder rows that could copy a gathered
          // slot (same day, title/venue token overlap) and
          // merge those that do collapse into one. No extra
          // query, and distinct remainder rows stay unshaped,
          // so page-mode latency and the lower-bound total
          // are unchanged. Copies in unfetched chunks remain
          // the declared boundary above.
          if (remainder > 0) {
            // Candidate gate (RED 801 L3): a candidate shares
            // a >=5-letter title token AND venue token with a
            // gathered slot on the same day, OR its whole
            // normalised title equals a slot's and a >=3-letter
            // venue token overlaps — short-token showings
            // ("Gig Live" at "The Pub" / "Enmore Theatre")
            // carry no >=5-letter title token and were missed
            // inside the fetched chunk. Exact-title equality
            // is rare, so generic words still never shape the
            // whole remainder, and sameShowing below guards
            // every merge (city/day/time/venue/title) exactly
            // as whole-set collapse does.
            const tokens = (v: string | null | undefined, min: number) => new Set((v ?? '').toLowerCase()
              .split(/[^a-z0-9]+/).filter((w) => w.length >= min))
            const norm = (v?: string | null) => (v ?? '').toLowerCase()
              .replace(/[^a-z0-9]+/g, ' ').trim()
            const slots = gather.rows.map((r) => ({
              day: r.date.toISOString().slice(0, 10),
              title: tokens(r.title, 5), venue: tokens(r.venueName, 5),
              titleExact: norm(r.title), venueShort: tokens(r.venueName, 3),
            }))
            const candidates = events.slice(at + SHAPE_SLICE).filter((raw) => {
              const row = raw as { date?: Date | string; title?: string; venueName?: string }
              const day = row.date instanceof Date ? row.date.toISOString().slice(0, 10)
                : typeof row.date === 'string' ? row.date.slice(0, 10) : ''
              if (!day) return false
              const title = tokens(row.title, 5)
              const venue = tokens(row.venueName, 5)
              const venueShort = tokens(row.venueName, 3)
              const titleExact = norm(row.title)
              return slots.some((slot) => slot.day === day
                && (([...title].some((w) => slot.title.has(w))
                    && [...venue].some((w) => slot.venue.has(w)))
                  || (titleExact !== '' && titleExact === slot.titleExact
                    && [...venueShort].some((w) => slot.venueShort.has(w)))))
            })
            for (const row of shape(candidates as never[])) {
              if (gather.rows.some((slot) => sameShowing(slot, row))) gatherShapedRow(gather, row)
            }
          }
        }
        break
      }
    }
    // Exhausted means the whole matching set was shaped: a
    // slice-stopped chunk leaves unshaped rows behind, so the
    // total is a lower bound however short the chunk was.
    if (events.length < take && shapedAll) { exhausted = true; break }
    if (!shapedAll) break
    if (plan.mode === 'page' && finalisedCount() >= plan.needed) break
  }
  const rows = finalise(gather.rows)
  return {
    rows,
    scanned,
    exhausted,
    scanTruncated,
    totalExact: exhausted && !scanTruncated,
    // Bounded hasMore (RED 800 L-e, superseding RED 799 L5):
    // hasMore claims only a next page this gather can serve
    // (rows past the page end). scanTruncated alone no longer
    // claims one — at the cap every deeper page re-gathers
    // the same capped scan and slices empty, so totalPages
    // grew by one forever (400 identical rows, cap 300,
    // collapsed 1, hasMore true on every page). The partial
    // total stays honest via totalExact:false + scanTruncated
    // riding beside it; the events route also stops claiming
    // a further page past an empty page.
    hasMore: rows.length > plan.pageEnd,
  }
}

/**
 * How many of the gathered rows are already over, by the same status
 * rule the list renders with (liveStatus on the row's board day: the
 * span's single day, or the row's own date on a spanning board). The
 * board's stated count excludes the ended rows while they are
 * hidden, so the number is a property of the full set — never of the
 * pages loaded so far (E2E-17). It is computed when the feed is, so it
 * shares the feed's cache freshness, exactly like the total itself.
 *
 * The counting itself is lib/count-truth's endedRowCount (audit v3
 * B02b): one implementation of the ended-row rule for every surface,
 * so the feed's number and the clients' stated totals cannot drift.
 */
export function boardEndedCount(
  rows: readonly { date: Date | string; time?: string | null; endTime?: string | null; allDay?: boolean | null; startsAt?: Date | string | null; endsAt?: Date | string | null; endDate?: Date | string | null; city?: string | null; status?: string | null }[],
  span: { dateFrom: string; dateTo: string },
  today: string,
  nowMinutes: number,
): number {
  return endedRowCount(rows, span, today, nowMinutes)
}

export interface BoardMapCounts {
  /** Counted rows carrying a pin (post-shaping latitude/longitude). */
  pinned: number
  /** The board's stated total for the scope: the whole set less the ended rows. */
  total: number
  /** Counted rows with no pin — total - pinned, by construction. */
  unpinned: number
}

/**
 * The map chip's three numbers for one board query (audit v2 H8): how
 * many of the board's events are on the map, the board's total for the
 * same scope, and how many have no location. All three come from the
 * same full gathered set the feed's total comes from — never from the
 * page of rows a surface happens to hold, and never from the map's
 * current frame — so the chip's total is the board's stated total for
 * the span scope the map fetches: the number the board's unwindowed
 * headline states. (The list's windowed headlines — 'now', 'evening' —
 * are subsets of that span by design and state less; the map holds
 * the whole span, so the span is the scope its chip states.)
 *
 * The counted set is the board's stated set: the whole shaped set less
 * the ended rows, judged by the identical per-row rule boardEndedCount
 * applies (liveStatus on the row's board day), so the total equals the
 * shaped set's length less boardEndedCount over the same rows, by
 * construction. A row's pin is its post-shaping coordinates:
 * shapeBoard has already nulled the pins of online listings, of
 * community listings without a precise location, and of pins that
 * failed correction — a null coordinate here is exactly "this event
 * has no map location", the same truth the markers draw from.
 *
 * The counting itself is lib/count-truth's statedPinCounts on its
 * default (ended-hidden) basis (audit v3 B02b): one implementation
 * for the chip, the List headline and /search, so they cannot drift.
 * The feed also computes the ended-shown basis (mapCountsWithEnded,
 * below) so the chip can follow the board's "Show ended" toggle.
 */
export function boardMapCounts(
  rows: readonly { date: Date | string; time?: string | null; endTime?: string | null; allDay?: boolean | null; startsAt?: Date | string | null; endsAt?: Date | string | null; endDate?: Date | string | null; city?: string | null; status?: string | null; latitude?: number | null; longitude?: number | null }[],
  span: { dateFrom: string; dateTo: string },
  today: string,
  nowMinutes: number,
): BoardMapCounts {
  return statedPinCounts(rows, span, today, nowMinutes)
}

async function queryBoard(raw: string) {
  const a = JSON.parse(raw) as BoardArgs
  const where = boardWhere(a)
  // The id tiebreak keeps chunk boundaries stable: without a unique final
  // key, rows tied on date/time/title can swap chunks between the queries
  // of one gather and be counted twice or skipped.
  const orderBy = a.sortBy === 'date'
    ? [{ date: 'asc' as const }, { time: { sort: 'asc' as const, nulls: 'last' as const } }, { title: 'asc' as const }, { id: 'asc' as const }]
    : [{ title: 'asc' as const }, { id: 'asc' as const }]
  const skip = (a.page - 1) * a.limit
  // Only an unbounded query pays for a raw count, and only to choose its
  // scan plan; a bounded board query gathers exactly either way.
  // Unbounded SEARCH skips the raw count (RED 797 M-b): the
  // count is a second full ILIKE scan and live-music search
  // timed out at 60s+; page mode gathers the requested page
  // with totalExact:false stated honestly.
  const rawCount = (a.dateFrom && a.dateTo) || a.search ? null : await prisma.event.count({ where })
  const plan = boardScanPlan(a, rawCount)
  const outcome = await gatherBoardRows<ShapedRow>(
    (chunkSkip, chunkTake) => prisma.event.findMany({ where, orderBy, skip: chunkSkip, take: chunkTake, select: BOARD_SELECT }),
    (events) => shapeBoardRows(events, a.city, a.search),
    plan,
    (rows) => filterCollapsedBoardRows(rows, a.city, a.categories, a.suburb, a.isFree, a.maxPrice ?? null),
  )
  const shown = outcome.rows.slice(skip, skip + a.limit)
  const tiers = await activeTierMap(shown.map((e) => e.id))
  const nowParts = toSydneyParts(new Date())
  const nowMinutes = minutesOf(nowParts.time) ?? 0
  const endedTotal = boardEndedCount(outcome.rows, a, nowParts.date, nowMinutes)
  // The map chip's counts, from the same full gathered set — only when
  // the scan gathered the whole set. In page mode the rows are a
  // partial gather, and a partial count presented as the scope's total
  // would be the dishonesty H8 exists to remove, so the counts are
  // withheld (null) and the map degrades its chip to a held-pins-only
  // claim rather than borrow numbers it cannot certify.
  const mapCounts = outcome.totalExact ? boardMapCounts(outcome.rows, a, nowParts.date, nowMinutes) : null
  // The same chip counts on the ended-shown basis (audit v3 B02b):
  // when the board's "Show ended" toggle is on, the List's stated
  // total includes the ended rows, so the chip must state this set
  // instead — computed here, from the same gathered set, by the same
  // shared implementation (lib/count-truth's statedPinCounts), and
  // withheld under exactly the same totalExact condition.
  const mapCountsWithEnded = outcome.totalExact ? statedPinCounts(outcome.rows, a, nowParts.date, nowMinutes, false) : null
  return {
    events: shown.map((e) => ({
      ...e,
      date: e.date.toISOString(),
      endDate: e.endDate?.toISOString() ?? null,
      startsAt: e.startsAt?.toISOString() ?? null,
      endsAt: e.endsAt?.toISOString() ?? null,
      lastVerifiedAt: e.lastVerifiedAt?.toISOString() ?? null,
      updatedAt: e.updatedAt.toISOString(),
      promoTier: tiers[e.id] ?? null,
      friendsGoing: [] as string[],
      going: false,
    })),
    // The exact shaped count when the scan ran to the end of the set.
    // In page mode (or past a safety cap) this is the number of rows
    // gathered so far — a lower bound, and totalExact says so.
    total: outcome.rows.length,
    // Search-cap signal (RED 797 Low): a >12-word search is
    // narrowed to the cap; the response says so honestly.
    searchWordsTruncated: publicSearchWordsTruncated(a.search),
    totalExact: outcome.totalExact,
    scanTruncated: outcome.scanTruncated,
    hasMore: outcome.hasMore,
    endedTotal,
    // Honesty flag (RED 798 M5): endedTotal over a partial
    // page-mode gather is a lower bound, exactly like total;
    // mapCounts are withheld in that mode, and this flag is
    // the ended count's equivalent signal. API field only.
    endedTotalExact: outcome.totalExact,
    mapCounts,
    mapCountsWithEnded,
  }
}

const cachedBoard = unstable_cache(queryBoard, ['board-events-v34'], { revalidate: PUBLIC_REVALIDATE_SECONDS, tags: [PUBLIC_EVENT_TAG] })

export type BoardFeed = Awaited<ReturnType<typeof queryBoard>>

/** Public board page. Cached for a minute; the caller adds the signed-in visitor's flags. */
export function getBoardFeed(args: BoardArgs): Promise<BoardFeed> {
  return cachedBoard(JSON.stringify(args))
}

export function boardArgsFromSearch(sp: URLSearchParams): BoardArgs {
  const page = parseInt(sp.get('page') ?? '1')
  const limit = parseInt(sp.get('limit') ?? '20')
  const categories = knownCategories([...(sp.get('category') ? [sp.get('category')!] : []), ...(sp.get('categories') ?? '').split(',')])
  return {
    page: Number.isFinite(page) && page > 0 ? page : 1,
    limit: Math.min(300, Math.max(1, Number.isFinite(limit) ? limit : 20)),
    search: (sp.get('search') ?? '').slice(0, 120),
    categories,
    subTags: knownSubTags([...(sp.get('subTags') ?? '').split(','), ...(sp.get('subTag') ? [sp.get('subTag')!] : [])]).sort(),
    suburb: sp.get('suburb') ?? '',
    isFree: sp.get('isFree') === 'true',
    isLGBTI: sp.get('isLGBTI') === 'true',
    dateFrom: sp.get('dateFrom') ?? '',
    dateTo: sp.get('dateTo') ?? '',
    timeFrom: sp.get('timeFrom') ?? '',
    sortBy: sp.get('sortBy') ?? 'date',
    city: sp.get('city') ?? '',
    promoterId: sp.get('promoterId') ?? '',
  }
}
