import { AsyncLocalStorage } from 'node:async_hooks'
import { unstable_cache } from 'next/cache'
import { cache } from 'react'
import { PUBLIC_EVENT_TAG, SUBURB_EVENT_TAG } from '@/lib/http-cache'
import { moderationBustAt, payloadUsableAfterBust } from '@/lib/public-cache'
import { sourceOverBudget } from '@/lib/source-budget'
import { zonedWallTime } from '@/lib/zoned-time'
import type { Prisma } from '@prisma/client'
import { isDbSaturation, withServerStatementTimeout } from '@/lib/db-guard'
import { CITIES, boardCitiesFor, cityDef, suburbIsVenueName, type CityDef } from '@/lib/cities'
import { BOARD_SCAN_MAX_RAW, BOARD_SCAN_TAKE } from '@/lib/board-feed'
import { imageAssetSelect, variantUrl, type VariantManifest } from '@/lib/images/spec'
import { eventPictureSelect, sanitisePublicImage } from '@/lib/images/display-spec'
import { placeholderAbsolute } from '@/lib/placeholders'
import { presentListing } from '@/lib/categories'
import { stripTrackingParams } from '@/lib/listing-link'
import { evaluateSeasons, type SeasonDecision } from '@/lib/seasons'
import { addDaysKey, addressInOtherState, cityToday, eventPath, isLandingSuburb, isTonightSlot, namesAnotherTown, slugify, tzOffset, weekendRange, TOPICS, type GuideFact, type TopicDef, type TopicKey, type WhenKey } from '@/lib/seo'
import { resolveEventEnded, type EventOccurrenceLike } from '@/lib/event-ended'
import { ACTIVITY_TOPICS, evaluateGuides, matchesCommunity, matchesGarage, matchesMarketTitle, matchesPopup, matchesTopic, matchesWarehouse, suburbDirectory, whenRange, type GuideDecision, type InvRow } from '@/lib/local-seo'
import { addDaysStr, localDupKey, localPath, occurrences, recurrenceLabel, todayIn } from '@/lib/local-shared'
import { localSchoolTreatment, stripLocalSchoolFields } from '@/lib/local-feed'
import { COMMUNITY_REDACTION_SELECT, HELD_BACK_TITLE_NOT, isSchoolTreatmentRow, PUBLIC_EVENT_AND, titleHeldBack, redactCommunityPublic, stripCommunityGateFields, NOT_CANCELLED_STATUS_WHERE, escapeLikePattern } from '@/lib/community-shared'
import { safeHttpUrl } from '@/lib/safe-url'
import { listingBucket, minutesNow, orderedWindow } from '@/lib/listing-window'
import { collapseShowings, hiddenFromPublic } from '@/lib/listing-visibility'

const day = (key: string) => new Date(`${key}T00:00:00.000Z`)

const landingSelect = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true, endsAt: true, allDay: true, venueName: true, venueAddress: true, suburb: true,
  category: true, subTags: true, isLGBTI: true, isFree: true, price: true, priceMin: true, priceMax: true, imageUrl: true, ticketUrl: true, sourceUrl: true, status: true,
  latitude: true, longitude: true, organiserName: true, organiserUrl: true, city: true,
  source: true, description: true, sources: true, lastVerifiedAt: true, statusSource: true, duplicateOfId: true, seriesKey: true,
  ...COMMUNITY_REDACTION_SELECT,
  ...eventPictureSelect,
  imageAsset: { select: imageAssetSelect },
} satisfies Prisma.EventSelect

export type LandingEvent = Prisma.EventGetPayload<{ select: typeof landingSelect }>

/**
 * The landing gather's scan select: landingSelect without the two
 * payloads a whole-set read cannot afford on the shared database —
 * the sources JSON and the imageAsset relation (a second, batched
 * manifest read over the whole set). Neither feeds the shape core,
 * the topic post-filter or the total (shaping reads scalars plus
 * description; the post-filter reads title/subTags), so a scan row
 * shapes, filters and counts exactly as the full row does. The
 * displayed slice is re-read with the full landingSelect by id
 * (at most `take` rows) before it is returned, so what renders —
 * sources and image variants included — is unchanged.
 *
 * Three more fields are omitted, each proven unread by every consumer
 * of a scan row (the shaping core and its drops/collapse, the topic
 * post-filter and slice presentation via presentListing, the tonight
 * window, the totals and title set computed from the shaped rows, and
 * the card/JSON-LD readers of the re-read fallback slice):
 * lastVerifiedAt and statusSource are read by none of them, and
 * duplicateOfId's only reader in the pipeline (listingBucket, tonight
 * window) tests it for truthiness while this gather's where already
 * pins it to null, so an absent field answers identically. Every
 * other field stays, description included: presentListing refines
 * from it, collapseShowings scores from its length, and the
 * live-music post-filter matches on it — all three run over scan rows.
 */
const landingScanSelect = (() => {
  const { sources: _sources, imageAsset: _imageAsset, lastVerifiedAt: _lastVerifiedAt, statusSource: _statusSource, duplicateOfId: _duplicateOfId, ...rest } = landingSelect
  return rest
})()

/**
 * The totals-only gather's scan select (a take of 1 — topicTotal,
 * whose caller never reads events): suburbCountSelect's scalar set,
 * which the suburb totals shape from, plus the fields the topic
 * post-filter and the tonight window read (category/subTags/isFree/
 * isLGBTI, status/duplicateOfId). Everything landingScanSelect adds
 * beyond this is display payload (prices, image fields, organiser,
 * coordinates, series and verification stamps) that no shaping,
 * filtering, window or counting step reads, and a totals gather's
 * rows are never rendered — the slice it notionally returns is
 * discarded by its only caller. Dropping the payload cuts the
 * per-row hydration the counts walk pays over ~35k rows on a cold
 * generation (guide-latency fault, phase 4) without changing any
 * total, title set or count the gather computes.
 */
const totalsScanSelect = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true, endsAt: true, allDay: true,
  venueName: true, venueAddress: true, suburb: true, city: true, ticketUrl: true, source: true, description: true,
  category: true, subTags: true, isFree: true, isLGBTI: true, status: true, duplicateOfId: true,
  ...COMMUNITY_REDACTION_SELECT,
} satisfies Prisma.EventSelect

export const normTitle = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
const ci = (s: string) => ({ title: { contains: escapeLikePattern(s), mode: 'insensitive' as const } })
const POST_FILTER = new Set<TopicKey>(['markets', 'pop-up-sales', 'warehouse-sales', 'garage-sales', 'community-events', 'live-music'])

/** Title-pattern topics need an in-code filter after the DB query, so their totals come from the filtered rows. */
const TOPIC_FILTER: Partial<Record<TopicKey, (e: { title: string; subTags: string[] }) => boolean>> = {
  markets: (e) => matchesMarketTitle(e.title, e.subTags),
  'pop-up-sales': (e) => matchesPopup(e.title),
  'warehouse-sales': (e) => matchesWarehouse(e.title),
  'garage-sales': (e) => matchesGarage(e.title),
  'community-events': (e) => matchesCommunity(e.title),
}

/**
 * Chunked scan of a full matching set, capped the way the board caps its
 * exact gathers (BOARD_SCAN_TAKE / BOARD_SCAN_MAX_RAW from board-feed).
 * A guide total is printed as an exact number, so the scan walks to the
 * end of the set; if the safety cap ever stops it early the caller is
 * told (truncated) instead of the partial count passing as exact.
 *
 * A caller with an overall deadline passes `deadlineAt`: the scan then
 * also stops — with the same truncated signal, so the caller degrades
 * the same way — once the deadline has passed, instead of issuing
 * another chunk. The deadline gates ISSUING a chunk, never a chunk in
 * flight: a chunk already running keeps its own statement race, so the
 * scan can overrun its deadline by at most one statement budget.
 *
 * Retained as the reference walk: landingEvents, its last production
 * caller, now reads its set in one statement (scanTotalsInOneStatement),
 * the way the totals fill does — under saturation a walk must win
 * every chunk's race, where one statement needs one win.
 */
export async function scanInChunks<T>(fetchChunk: (skip: number, take: number) => Promise<T[]>, deadlineAt?: number): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = []
  for (let skip = 0; ; skip += BOARD_SCAN_TAKE) {
    if (skip >= BOARD_SCAN_MAX_RAW) {
      console.error(`[seo] guide scan cap reached (${BOARD_SCAN_MAX_RAW} raw rows); the count is partial`)
      return { rows, truncated: true }
    }
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) {
      console.error(`[seo] guide scan stopped at its deadline (${rows.length} raw rows); the count is partial`)
      return { rows, truncated: true }
    }
    const take = Math.min(BOARD_SCAN_TAKE, BOARD_SCAN_MAX_RAW - skip)
    const chunk = await fetchChunk(skip, take)
    rows.push(...chunk)
    if (chunk.length < take) return { rows, truncated: false }
  }
}

/** A position in the totals scan's order: (date, time, id), the scan's sort. */
export interface TotalsScanCursor { date: Date; time: string | null; id: string }

/**
 * The rows of the totals scan that sort strictly after `cursor` under
 * the scan's order — date asc, time asc, id asc — as a where fragment.
 * Postgres sorts NULL times last in an ascending sort, so the rows
 * after a timed row on its date include that date's untimed rows,
 * while the rows after an untimed row are only its date's later ids.
 * The id is the primary key, so the order is total: no two rows share
 * a cursor position, and the fragment names exactly the suffix of the
 * ordered set — the same rows a skip past the cursor would reach.
 */
export function totalsScanCursorWhere(cursor: TotalsScanCursor): Prisma.EventWhereInput {
  const { date, time, id } = cursor
  if (time === null) {
    return {
      OR: [
        { date: { gt: date } },
        { date, time: null, id: { gt: id } },
      ],
    }
  }
  return {
    OR: [
      { date: { gt: date } },
      { date, time: { gt: time } },
      { date, time: null },
      { date, time, id: { gt: id } },
    ],
  }
}

/**
 * The totals scan's chunked walk, keyset-paginated where scanInChunks
 * offsets. The totals set is the one guide set that runs to dozens of
 * chunks (Sydney with Newcastle is ~37), and an offset chunk re-filters
 * and re-sorts the whole remaining set before discarding its skipped
 * prefix, so under database saturation every chunk costs like the
 * first and the walk must win dozens of consecutive statement races:
 * Sydney's totals read failed that way in consecutive warm cycles on
 * 2026-11-29, each time ~41s into the warm — long past one chunk's
 * 25s race, so the walk was dying partway, not on its first chunk. A
 * keyset chunk's where instead excludes every row at or before the
 * cursor, so the set each chunk must filter and sort shrinks as the
 * walk advances, instead of the walk holding its hardest cost to the
 * last chunk. The order and the row set are scanInChunks' exactly,
 * and so is the cap contract: the same board take, the same raw-row
 * cap, the same truncated flag — a capped walk is partial and the
 * caller is told.
 *
 * Retained as the reference implementation, not the fill's fetch: the
 * totals fill now reads its set in one statement
 * (scanTotalsInOneStatement, below), and the equivalence test pins
 * the two to the same rows and the same totals. Nothing switches
 * back to it automatically; it remains available if a city's set
 * ever outgrows one statement and the fill is deliberately returned
 * to a walk.
 */
export async function scanTotalsInChunks<T extends TotalsScanCursor>(fetchChunk: (after: TotalsScanCursor | null, take: number) => Promise<T[]>): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = []
  let after: TotalsScanCursor | null = null
  for (;;) {
    if (rows.length >= BOARD_SCAN_MAX_RAW) {
      console.error(`[seo] guide scan cap reached (${BOARD_SCAN_MAX_RAW} raw rows); the count is partial`)
      return { rows, truncated: true }
    }
    const take = Math.min(BOARD_SCAN_TAKE, BOARD_SCAN_MAX_RAW - rows.length)
    const chunk = await fetchChunk(after, take)
    rows.push(...chunk)
    if (chunk.length < take) return { rows, truncated: false }
    const last = chunk[chunk.length - 1]
    after = { date: last.date, time: last.time, id: last.id }
  }
}

/**
 * The totals scan's whole set in ONE statement, where
 * scanTotalsInChunks walks it in board-sized chunks. The walk's
 * per-chunk cost was never the fill's problem — a chunk's plan is a
 * few milliseconds in a quiet window (the 2026-11-29 console
 * EXPLAIN), an index for its order changed nothing, and offset and
 * keyset paging failed identically — what the fill could not survive
 * is the number of chunks: inside the post-burst saturation window
 * every chunk queues behind SQL the fleet has raced out on and
 * abandoned, so a ~37-chunk walk needs ~37 consecutive wins of its
 * statement race, and one loss discards the whole fill (five
 * consecutive Sydney warm failures on 2026-11-29, each ~40s in, a
 * few chunks along). One statement needs one win. The fetch is the
 * walk's exactly — same where, same select, same (date, time, id)
 * order, which the showing collapse is sensitive to — so the shaped
 * totals are the same numbers, computed from the same rows in the
 * same order; only the number of statements changes (Sydney: ~37
 * to 1, plus the local read as before). The cap contract is the
 * walk's too: the fetch asks for one row past the board cap, and a
 * return at or over the cap means the set reached it — the walk
 * flags that truncated, the exactly-at-cap set included — so a
 * capped fill is partial and the caller is told, never counted.
 * queryCitySuburbs reads its set through this same one-statement
 * fetch: the suburbs set carries the same select and the same order,
 * so it inherits the same equivalence and the same cap contract.
 */
export async function scanTotalsInOneStatement<T>(fetchAll: (take: number) => Promise<T[]>): Promise<{ rows: T[]; truncated: boolean }> {
  const rows = await fetchAll(BOARD_SCAN_MAX_RAW + 1)
  if (rows.length >= BOARD_SCAN_MAX_RAW) {
    console.error(`[seo] guide scan cap reached (${BOARD_SCAN_MAX_RAW} raw rows); the count is partial`)
    return { rows: rows.slice(0, BOARD_SCAN_MAX_RAW), truncated: true }
  }
  return { rows, truncated: false }
}

/**
 * The minimum row shape the guide drops and the showing collapse read.
 * Both guide selects (the landing select and the suburb-count select)
 * satisfy it.
 */
export type LandingShapeRow = {
  title?: string | null
  venueName?: string | null
  venueAddress?: string | null
  suburb?: string | null
  city?: string | null
  date: Date | string
  endDate?: Date | string | null
  time?: string | null
  endTime?: string | null
  endsAt?: Date | string | null
  allDay?: boolean | null
  startsAt?: Date | string | null
  occurrences?: EventOccurrenceLike[] | null
  ticketUrl?: string | null
  source?: string | null
  description?: string | null
  imageUrl?: string | null
  communityKey?: string | null
  locationVisibility?: string | null
  childrenInImage?: boolean | null
  imageKidSafe?: boolean | null
  communityFlags?: string[] | null
  latitude?: number | null
  longitude?: number | null
}

/**
 * The filter + collapse core every guide surface shapes by, in the
 * guide's own order: drop mis-filed, other-town, past and hidden rows,
 * then collapse duplicate showings (keeping the best-scored copy, as
 * collapseShowings does). shapeLandingEvents presents these rows for a
 * guide list; suburbCountsFromRows counts them per suburb. One core, so
 * a count can never be built on drops the list does not make.
 */
export function shapeLandingRows<T extends LandingShapeRow>(rows: T[], city: CityDef): T[] {
  // Community redaction at the shaping core, before any drop, count,
  // collapse score or render reads the row: a school/suburb-only
  // listing's street address, pin and children picture never reach
  // the RSC payload or JSON-LD, and the gate fields that judged the
  // redaction are stripped from what leaves. Private-gathering
  // titles are held back here as on the board.
  const opened = rows.map((e) => stripCommunityGateFields(redactCommunityPublic(e)) as T)
  return collapseShowings(opened.filter((e) => !addressInOtherState(e.venueAddress, city) && !namesAnotherTown(city.name, e) && !resolveEventEnded(e, e.occurrences) && !hiddenFromPublic(e) && !titleHeldBack(e.title ?? '')))
}

/**
 * The guide list's own shaping: the shared core, then present. A guide
 * page's total counts exactly the rows this produces for its where.
 */
export function shapeLandingEvents(rows: LandingEvent[], city: CityDef): LandingEvent[] {
  return shapeLandingRows(rows, city).map((e) => presentListing(e))
}

/**
 * The result every degraded guide read returns — DB saturation, or a
 * gather stopped at the raw-row cap: no events and no total. Every
 * guide surface prints `total` as an exact number whenever it is
 * positive (the GuideLanding headline and mobile count lines, "Showing
 * the next N of TOTAL", the topic page's meta description, the FAQ
 * facts, JSON-LD numberOfItems), and none of them suppress a number on
 * `degraded` alone — the flag only drives the robots decision. So a
 * partial shaped count must never reach those surfaces as `total`:
 * zeroing it here, at the data level, is the one treatment that keeps
 * every surface honest with no rendering or copy change, and it is
 * exactly what the saturation path already renders through all of them.
 */
export function degradedLandingResult(from: string, to: string | null) {
  return { events: [] as LandingEvent[], total: 0, from, to, titles: new Set<string>(), degraded: true, rereadNulled: false }
}

/**
 * How long a render-path fill that failed on database saturation
 * suppresses further fill attempts for the same read. The statement
 * races the fills run are Promise races, not cancellations: a chunk
 * that loses its race keeps running in the database, and since the
 * 2026-11-29 role cap (#367) it can hold one of the ~25 backends for
 * up to 30s. A render that immediately re-walks adds the next trail
 * of abandoned statements on top of the ones still draining — the
 * self-sustaining saturation the local-import freeze diagnosis
 * documents — so after a saturation failure the read serves its
 * last-good answer (the memo, or the degraded result where a read
 * keeps none) for one full orphan lifetime instead of re-walking.
 * 30s is that lifetime: the role statement_timeout cap. A success
 * clears the cooldown early — the database answered, so there is
 * nothing left to drain behind.
 */
export const FILL_SATURATION_COOLDOWN_MS = 30_000

const fillCooldownUntil = new Map<string, number>()

/** Whether reads under `key` are inside their post-saturation cooldown at `now`. An expired entry is dropped, so the map holds only live cooldowns. */
export function fillCoolingDown(key: string, now: number): boolean {
  const until = fillCooldownUntil.get(key)
  if (until === undefined) return false
  if (now >= until) {
    fillCooldownUntil.delete(key)
    return false
  }
  return true
}

/** Start (or restart) the cooldown for `key`: a fill under it failed on database saturation at `now`. */
export function noteFillSaturation(key: string, now: number): void {
  fillCooldownUntil.set(key, now + FILL_SATURATION_COOLDOWN_MS)
}

/** A fill under `key` succeeded: the database answered, so its cooldown is over. */
export function clearFillCooldown(key: string): void {
  fillCooldownUntil.delete(key)
}

/**
 * How long a warm-only read that found no usable value at all —
 * no memo, no warmed entry inside its age bound, or a degraded
 * warm fill — suppresses further attempts in this process. The
 * topic-total and guide-model fills refuse outside the totals
 * warm, so a render attempt is already cheap (a cache lookup and
 * a refusal, no statement); what the negative cache removes is
 * the repetition: without it every guide render in a cold
 * process re-walks the today entry plus both fallback-day
 * entries for every city count and the model, and every render
 * after a degraded warm fill re-asks a question the database
 * just failed to answer. Five minutes sits inside the reads'
 * own ten-minute memo freshness, so a warm fill landing in the
 * shared cache mid-window is picked up no later than a memo
 * hit would have allowed anyway. The warm itself is never
 * gated by a negative entry: it is the designated filler, and
 * a successful fill clears the entry for its own process.
 */
export const NEGATIVE_FILL_COOLDOWN_MS = 5 * 60_000

/** Whether reads under `key` are inside their negative-cache window at `now`. */
export function negativeFillCoolingDown(key: string, now: number): boolean {
  return fillCoolingDown(`negative|${key}`, now)
}

/** Start (or restart) the negative-cache window for `key`: no usable value was found at `now`. */
export function noteNegativeFill(key: string, now: number): void {
  fillCooldownUntil.set(`negative|${key}`, now + NEGATIVE_FILL_COOLDOWN_MS)
}

/** A usable value was found under `key`: its negative-cache window is over. */
export function clearNegativeFill(key: string): void {
  fillCooldownUntil.delete(`negative|${key}`)
}

/**
 * The city-wide form of the cooldown above. Saturation is a database
 * condition, not a read condition: a totals fill that watches the
 * database saturate has observed the same fact a suburbs fill or a
 * landing gather starting a second later would run into, so every
 * render-path fill for a city checks the city's own mark before
 * starting, and every saturation failure sets it — the finalize
 * warm's failures included (a warm failing on saturation is the
 * strongest such signal there is; the warm itself is never gated by
 * the mark, only renders are). A success does NOT clear the city
 * mark: one read answering proves nothing about the statements
 * another read abandoned, and the mark is short — it simply
 * expires. This is what breaks the pattern the 2026-11-29 21:29
 * cycle showed — a /sydney/events render starting a second full
 * Sydney scan while the warm's own scan was failing, and the next
 * render doing it again: within a process, the first observed
 * failure now suppresses every fill for the city for the window,
 * before any of them starts, not just after its own race is lost.
 * The mark is per-process, like the cooldown itself: a render in
 * another instance that has observed nothing can still start one
 * bounded fill (one statement at the render budget, under the role
 * cap) — that boundary is stated in PR #370's body.
 */
export function noteCitySaturation(cityName: string, now: number): void {
  fillCooldownUntil.set(`city|${cityName}`, now + FILL_SATURATION_COOLDOWN_MS)
}

/** Whether any fill for this city has observed database saturation within the cooldown window. */
export function cityCoolingDown(cityName: string, now: number): boolean {
  return fillCoolingDown(`city|${cityName}`, now)
}

/**
 * The overall budget for one landingEvents gather. The gather reads
 * its whole set in ONE statement (scanTotalsInOneStatement), and
 * this budget is that statement's race: a healthy read of the
 * largest set (Sydney with Newcastle) costs well under a second, so
 * the budget only binds when the statement queues behind saturation
 * — one loss, and the gather degrades instead of holding the
 * render. The chunked walk this replaced needed a win in every one
 * of its ~37 statement races (the totals fill's 2026-11-29 lesson),
 * and every chunk it abandoned stayed on the shared database,
 * queueing the next gather behind it.
 */
export const LANDING_EVENTS_DEADLINE_MS = 3_000

/**
 * The overall budget for one landingData read in a render — the
 * cache lookup, any fallback-day lookups, and (for the variants
 * the warm does not fill: suburb, combo and season pages) the
 * bounded gather plus its local arm. The city/topic pages the
 * warm fills never gather in a render at all (their fill
 * refuses, see cachedLandingData), so this budget is what a
 * cold guide render can wait on its list: the read races it and
 * serves the last-good or degraded form past it, instead of
 * the 30s a saturated gather used to hold the page for — the
 * pre-live probes of 1 Jan 2027 still timed /sydney/events and
 * /sydney/live-music out at 90s with every other family
 * warm-only, because this read alone could stack a 24s gather,
 * an 8s slice re-read and an 8s local arm behind a resolve
 * that itself sat outside any deadline. The warm is exempt:
 * its fills run at the warm statement budget, bounded by the
 * warm's own per-city wall.
 */
export const LANDING_RENDER_DEADLINE_MS = 3_500

/**
 * The budget for resolving a guide page's suburb/model reads
 * before its list read starts. Resolve sits ahead of the page
 * deadline, so without its own bound a saturated cache lookup
 * there held the whole render before any deadline was set.
 * Past it the page renders with the reads it has: a topic page
 * needs neither read to resolve, and the no-model / no-suburbs
 * forms are the ones those reads already degrade to.
 */
export const PAGE_RESOLVE_DEADLINE_MS = 1_500

/**
 * The one deadline a guide page threads through resolve,
 * metadata and its reads: the resolve budget plus the landing
 * render budget, minted once per request (React-cached on the
 * route params) so the phases cannot each spend a full budget
 * in sequence. The real bound on a guide render's reads is
 * this 5s from the first phase that mints it; statements
 * already in flight keep their own capped races, and the
 * landing read additionally caps itself at
 * LANDING_RENDER_DEADLINE_MS inside it.
 */
export const GUIDE_PAGE_DEADLINE_MS = PAGE_RESOLVE_DEADLINE_MS + LANDING_RENDER_DEADLINE_MS

const renderDeadline = new AsyncLocalStorage<number>()

/** The render deadline in force in this context, as an epoch-ms instant, or null when no caller set one. */
export function renderDeadlineAt(): number | null {
  return renderDeadline.getStore() ?? null
}

/**
 * Run `fn` under a render deadline `budgetMs` from now. A deadline
 * already in force stays in force when it is the earlier one: a
 * nested read never extends the budget an outer read set. The
 * deadline gates STARTING work — a read that finds it already spent
 * serves its fallback instead of issuing another raced statement —
 * it does not cancel a statement already in flight, which keeps its
 * own race (see withStatementTimeout).
 */
export function runWithRenderDeadline<T>(budgetMs: number, fn: () => Promise<T>): Promise<T> {
  const outer = renderDeadline.getStore()
  const at = Date.now() + budgetMs
  return renderDeadline.run(outer === undefined ? at : Math.min(outer, at), fn)
}

/**
 * Run `fn` under an absolute render deadline (epoch ms) shared
 * by a whole page — resolve, metadata and the page reads thread
 * ONE deadline (lib/combo-page, app/[city]/[topic]/page.tsx)
 * instead of each phase minting its own budget in sequence, so
 * the page's real bound is the one instant, stated where it is
 * minted. An earlier deadline already in force stays in force.
 */
export function runWithRenderDeadlineAt<T>(deadlineAt: number, fn: () => Promise<T>): Promise<T> {
  const outer = renderDeadline.getStore()
  return renderDeadline.run(outer === undefined ? deadlineAt : Math.min(outer, deadlineAt), fn)
}

/** Milliseconds left of the render deadline in force, or null when none is set. */
export function renderDeadlineRemainingMs(): number | null {
  const at = renderDeadlineAt()
  return at === null ? null : at - Date.now()
}

/**
 * The moderation-bust epoch, read inside the render deadline:
 * past it (or if the epoch lookup itself cannot answer in
 * time) the answer is Infinity — fail closed, every pre-bust
 * payload refused and the guide degrades — rather than serving
 * a held listing because its bust could not be read. The epoch
 * fill is a trivial cache entry (lib/public-cache), so the
 * bound binds only under the saturation the deadline exists
 * for. The warm is exempt: it computes post-bust values, and
 * its own serves are age/bust-judged where they are counted.
 */
export async function moderationBustAtWithinDeadline(): Promise<number> {
  if (inTotalsWarmContext()) return moderationBustAt().catch(() => 0)
  const remaining = renderDeadlineRemainingMs()
  const budget = remaining === null ? 500 : Math.min(500, remaining)
  if (budget <= 0) return Number.POSITIVE_INFINITY
  return withReadDeadline(moderationBustAt().catch(() => Number.POSITIVE_INFINITY), budget, () => Number.POSITIVE_INFINITY)
}

const localArmCutShort = new AsyncLocalStorage<{ cut: boolean }>()

/**
 * Mark, in the enclosing tracked read, that the local arm was cut
 * short — skipped past the render deadline, or its read saturated.
 * Both outcomes are silent in landingLocal's return value ([] reads
 * exactly like a genuinely empty arm), so the gather composition
 * learns about them here instead of inferring them from deadlines
 * or shared saturation marks after the fact — an inference that
 * cannot tell a skipped arm from one that merely finished late,
 * and that other reads' saturation would poison. A no-op outside
 * a tracked read.
 */
export function markLocalArmCutShort(): void {
  const store = localArmCutShort.getStore()
  if (store) store.cut = true
}

/** Whether the local arm was marked cut short in this tracked read. */
export function localArmWasCutShort(): boolean {
  return localArmCutShort.getStore()?.cut ?? false
}

/** Run `fn` with a fresh local-arm tracking context (landingData wraps its cached read in one). */
export function runWithLocalArmTracking<T>(fn: () => Promise<T>): Promise<T> {
  return localArmCutShort.run({ cut: false }, fn)
}

/** Upcoming, non-duplicate, non-cancelled events for a landing page. */
export async function landingEvents(city: CityDef, opts: { topic?: TopicKey; suburb?: string; when?: WhenKey; range?: { from: string; to: string } }, take = 60) {
  const today = cityToday(city)
  let from = today
  let to: string | null = null
  // Region boards read their member cities too: Sydney's guide carries Newcastle-filed events.
  const where: Prisma.EventWhereInput = { city: { in: boardCitiesFor(city.name) }, duplicateOfId: null, AND: [...PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE] }
  if (opts.range) {
    from = opts.range.from
    to = opts.range.to
  } else if (opts.when) ({ from, to } = whenRange(city, opts.when))
  switch (opts.topic) {
    case 'tonight': if (!opts.when) to = today; break
    case 'this-weekend': if (!opts.when) ({ from, to } = weekendRange(city)); break
    case 'free-events': where.isFree = true; break
    case 'live-music': where.category = 'Music'; break
    case 'family': where.category = 'Family'; break
    case 'lgbtiq': where.isLGBTI = true; break
    case 'festivals': where.OR = [{ subTags: { has: 'Festival' } }, ci('festival')]; break
    case 'markets':
      where.category = { not: 'Business' }
      where.OR = [{ subTags: { hasSome: ['Markets', 'Market'] } }, ci('market')]
      break
    case 'pop-up-sales': where.OR = [ci('pop-up'), ci('popup'), ci('pop up')]; break
    case 'warehouse-sales': where.OR = [ci('warehouse'), ci('sample sale'), ci('clearance'), ci('stock sale'), ci('factory sale')]; break
    case 'garage-sales': where.OR = [ci('garage sale'), ci('yard sale'), ci('moving sale'), ci('boot sale')]; break
    case 'community-events': where.OR = [ci('fete'), ci('fundraiser'), ci('swap'), ci('boot sale'), ci('school fair'), ci('street party')]; break
  }
  if (opts.suburb) where.suburb = { equals: opts.suburb, mode: 'insensitive' }
  where.date = to ? { gte: day(from), lte: day(to) } : { gte: day(from), lte: day(addDaysKey(today, 120)) }

  const post = !!(opts.topic && POST_FILTER.has(opts.topic))
  const tonight = opts.when === 'tonight' || (!opts.when && opts.topic === 'tonight')
  // A city whose landing gather just failed on database saturation
  // serves the degraded result for the cooldown instead of re-walking
  // into the statements the failed gather abandoned (see
  // FILL_SATURATION_COOLDOWN_MS). Saturation is a database condition,
  // not a topic condition, so the cooldown is the city's, not the
  // topic's. A success does NOT clear this key: gathers of very
  // different sizes (one topic-day vs the whole guide) share it, so a
  // cheap gather succeeding proves nothing about the one that failed
  // — the fixed window is short and simply expires. (The suburb
  // reads' keys name one exact fill each, so their successes do
  // clear; see citySuburbs.)
  const cooldownKey = `landing|${city.name}`
  // The totals warm is exempt from the cooldown gate, as it is
  // for the suburb reads: inside the warm this gather is the
  // topic-total fill, the designated filler renders now refuse
  // to run themselves, and the warm's own earlier phases are
  // what set the city mark — gating the fill on it would let a
  // saturated suburb scan suppress every topic total behind it.
  // The warm's failures still set the marks below, so renders
  // keep serving their fail-safes while the warm works.
  const warm = inTotalsWarmContext()
  if (!warm && (fillCoolingDown(cooldownKey, Date.now()) || cityCoolingDown(city.name, Date.now()))) return degradedLandingResult(from, to)
  // The gather's overall deadline: its own budget, or the render
  // deadline an enclosing landingData set, whichever comes first. It
  // is the single statement's race budget below: a deadline already
  // spent issues nothing and degrades, exactly as the capped read
  // does — a partial set is never shaped into a printed total.
  // Inside the warm the budget is the warm's statement budget
  // (totalsScanStatementTimeoutMs: 25s there, 8s on renders, so
  // the max only ever widens the warm) and no render deadline
  // applies: the warm's per-city budget is the bound there.
  const deadlineAt = warm
    ? Date.now() + Math.max(LANDING_EVENTS_DEADLINE_MS, totalsScanStatementTimeoutMs())
    : Math.min(Date.now() + LANDING_EVENTS_DEADLINE_MS, renderDeadlineAt() ?? Number.POSITIVE_INFINITY)
  try {
    // The total is the shaped count of the whole matching set — never a
    // raw count({ where }) and never the fetched slice. The page prints
    // it as the number of listings for the topic ("Showing the next N of
    // TOTAL", "N upcoming listings for this page"), so the full set is
    // read in one statement and shaped by the list's own rules — the
    // totals fill's fetch, with the same where and (date, time, id)
    // order and the lighter scan select above, so the shaped result
    // is the old walk's exactly; only the number of statements
    // changes (Sydney: ~37
    // chunk races to one). One statement needs one win of its race;
    // the walk needed every chunk's, and each chunk it abandoned
    // stayed on the shared database, queueing the next render behind
    // it — the cold guide renders that ran past 30s on 2026-11-30
    // while the hourly Sydney check timed out at 10s.
    // The statement's race is the remaining deadline. In the
    // warm it is floored at the 8s a single chunk of the walk
    // always got, so a fill issued late in its budget still
    // gets one fair statement. In a render the race is capped
    // at the deadline itself: the old 8s floor let one gather
    // hold a page past its whole render budget, which is the
    // wait the hard page deadline exists to remove. A render
    // gather that loses the capped race degrades and starts
    // the saturation cooldown, exactly as a saturated one does.
    if (Date.now() >= deadlineAt) return degradedLandingResult(from, to)
    // Generation timing (guide-latency fault, phase 4): the statement,
    // the shaping and the slice re-read are timed separately and a
    // slow gather is logged at the return below, so a slow generation's
    // cost is attributed from production logs instead of inferred. The
    // timers are plain Date.now reads; nothing here changes behaviour.
    const gatherStartedAt = Date.now()
    // A totals-only caller (take of 1, the re-read gate's own
    // contract below) scans with the totals select: its rows are
    // counted and titled, never rendered, so the display payload
    // the scan select carries is pure hydration cost there.
    const totalsOnly = take <= 1
    const { rows, truncated } = await scanTotalsInOneStatement((take) =>
      withServerStatementTimeout(warm ? Math.max(8_000, deadlineAt - Date.now()) : Math.max(250, Math.min(8_000, deadlineAt - Date.now())), (tx) => tx.event.findMany({ where, select: totalsOnly ? totalsScanSelect : landingScanSelect, orderBy: [{ date: 'asc' }, { time: 'asc' }, { id: 'asc' }], take })))
    const gatherFetchMs = Date.now() - gatherStartedAt
    // A capped gather holds only part of the set. Its shaped count is
    // partial, so the read degrades exactly as a saturated one does
    // (degradedLandingResult) instead of printing the partial number
    // as the guide's total.
    if (truncated) return degradedLandingResult(from, to)
    const shapeStartedAt = Date.now()
    // Present only where presentation is read. presentListing refines
    // every row's category/subTags/suburb/venue with regex passes over
    // its title and description; over a whole city set that is the
    // gather's dominant CPU (phase-4 timings: a cold Sydney generation
    // spent ~24s in this gather and ~35s in the nine-city counts walk,
    // most of it this refinement applied to rows that are then only
    // counted). The shaped count, the title set and the slice's ids
    // are computed from fields presentListing never touches — it adds,
    // drops and reorders no rows and leaves title, date and time
    // alone — so the full set is shaped by the shared core only, and
    // presentation happens at its two real readers: the topic
    // post-filter, which matches on refined subTags (post-filter
    // topics keep the full present, exactly as before), and the
    // displayed slice below. The tonight window reads only
    // temporal/status fields, so it runs identically on core rows.
    let clean = post && opts.topic ? shapeLandingEvents(rows, city) : shapeLandingRows(rows, city)
    if (post && opts.topic) clean = clean.filter((e) => matchesTopic(e, opts.topic!))
    if (tonight) {
      const tonightWindow = { window: 'tonight' as const, day: today, nowMinutes: minutesNow(city.name), dropEnded: true }
      clean = orderedWindow(clean, tonightWindow).map((e) => ({
        ...e,
        availabilityKind: listingBucket(e, tonightWindow) === 'possibly' ? 'possibly' as const : undefined,
      }))
    }
    const gatherShapeMs = Date.now() - shapeStartedAt
    const total = clean.length
    // The slice is presented here (at most `take` rows): the re-read
    // below re-presents its full rows the same way, and the nulled
    // fallback must carry the same presented rows it always has.
    // presentListing is idempotent, so a post-filter topic's slice —
    // already presented above — is unchanged by this second pass.
    const slice = clean.slice(0, take).map((e) => presentListing(e) as LandingEvent)
    // Re-read the displayed slice with the full landingSelect (the
    // sources and image-manifest payloads the scan select omits) and
    // present those rows: presentation reads only fields both
    // selects carry, so a re-presented full row is the row the
    // one-select gather would have produced, tonight annotation
    // carried over. A saturated re-read keeps the scan rows with the
    // two payloads nulled rather than degrading a gather that
    // already won — a row without an image asset renders from
    // imageUrl, as asset-less rows already do.
    const nulled = (e: LandingEvent) => ({ ...e, sources: null, imageAsset: null, availabilityKind: (e as { availabilityKind?: 'possibly' }).availabilityKind } as LandingEvent)
    let events: LandingEvent[] = slice.map(nulled)
    // Whether the returned rows are the nulled fallback rather than
    // the re-read's full rows: the re-read was skipped (deadline
    // spent, or a totals-sized take the re-read gate excludes),
    // saturated, or missed a row. A caller that caches (the
    // landing data cache) must not store the fallback as if it were
    // the complete gather — see gatherLandingData's partial flag.
    let rereadNulled = slice.length > 0
    let gatherRereadMs = 0
    // The re-read is gated like every other statement in the gather:
    // not for a totals-only caller (take of 1 — topicTotal never
    // reads events), and not once the gather's deadline is spent.
    if (slice.length && take > 1 && Date.now() < deadlineAt && (warm || deadlineAt - Date.now() > 250)) {
      try {
        const rereadStartedAt = Date.now()
        const full = await withServerStatementTimeout(warm ? 8_000 : Math.max(250, Math.min(8_000, deadlineAt - Date.now())), (tx) => tx.event.findMany({ where: { id: { in: slice.map((e) => e.id) } }, select: landingSelect }))
        const byId = new Map(full.map((r) => [r.id, r]))
        let missing = false
        events = slice.map((e) => {
          const f = byId.get(e.id)
          if (!f) { missing = true; return nulled(e) }
          return { ...presentListing(redactCommunityPublic(f)), availabilityKind: (e as { availabilityKind?: 'possibly' }).availabilityKind } as LandingEvent
        })
        if (!missing) rereadNulled = false
        gatherRereadMs = Date.now() - rereadStartedAt
      } catch (err) {
        if (!isDbSaturation(err)) throw err
        // Saturation is a database condition, not a read condition:
        // a saturated re-read sets the same marks as a saturated
        // scan (see the city-cooldown contract above) — it only
        // spares the result, which the scan already won.
        noteFillSaturation(cooldownKey, Date.now())
        noteCitySaturation(city.name, Date.now())
        console.error('landing slice re-read skipped, database saturated', city.name, err instanceof Error ? err.message : err)
        events = slice.map(nulled)
      }
    }
    const titlesStartedAt = Date.now()
    const titles = new Set(clean.map((e) => normTitle(e.title)))
    // Kept past the phase-4 fix as a slow-gather diagnostic only:
    // a gather under the threshold is a healthy read and stays silent.
    const gatherTotalMs = Date.now() - gatherStartedAt
    if (gatherTotalMs >= 250) console.info('[guide-gather]', JSON.stringify({ city: city.name, topic: opts.topic ?? null, suburb: opts.suburb ?? null, take, rows: rows.length, total, fetchMs: gatherFetchMs, shapeMs: gatherShapeMs, rereadMs: gatherRereadMs, titlesMs: Date.now() - titlesStartedAt, totalMs: gatherTotalMs }))
    // Public shaping at the slice boundary (guides + city/topic RSC
    // payloads): manifests rebuilt public, and every picture-derived
    // field nulled when the image is absent — the raw asset/display
    // (status, attempts, hash, blur) never reaches a client payload.
    // No second redaction here: the slice was redacted in
    // shapeLandingRows (gate fields stripped, so a precise
    // community listing would read as suburb-only and lose its
    // street/pin to a double pass), and re-read rows are redacted
    // at construction above. Sanitise + strip only.
    return { events: events.map((e) => stripCommunityGateFields(sanitisePublicImage(e))), total, from, to, titles, degraded: truncated, rereadNulled }
  } catch (err) {
    if (!isDbSaturation(err)) throw err
    noteFillSaturation(cooldownKey, Date.now())
    noteCitySaturation(city.name, Date.now())
    console.error('landing events skipped, database saturated', city.name, err instanceof Error ? err.message : err)
    return degradedLandingResult(from, to)
  }
}

export type LandingLocal = {
  id: string; title: string; category: string; description: string; suburb: string; address: string; startTime: string; endTime: string
  priceNote: string | null; date: string; schedule: string; recurring: boolean; organiserName: string
}

const localSelect = {
  id: true, title: true, category: true, description: true, suburb: true, address: true, startDate: true, endDate: true, startTime: true, endTime: true, recurrence: true, recurUntil: true, priceNote: true, organiserName: true,
} satisfies Prisma.LocalListingSelect

export type LocalRow = Prisma.LocalListingGetPayload<{ select: typeof localSelect }>

/**
 * landingLocal's row pipeline, pure: each listing's next occurrence in
 * [from, to], soonest first, one row per listing (same title, suburb and
 * start time is the same listing shown once). landingLocal queries and
 * delegates here, and the suburb guide totals count through here too,
 * so a local listing is one listing on every surface that counts it.
 */
export function presentLocalListings(rows: LocalRow[], cityName: string, from: string, to: string): LandingLocal[] {
  return rows
    .filter((l) => !titleHeldBack(l.title))
    .filter((l) => !namesAnotherTown(cityName, { suburb: l.suburb, venueAddress: l.address }))
    .map((l) => ({ l, next: occurrences(l, from, to)[0] }))
    .filter((x) => x.next)
    .map(({ l, next }) => {
      // SEO locals carry the same school treatment as the feed
      // (RED #788 H2): suburb only, street stripped from copy,
      // organiser withheld.
      const school = localSchoolTreatment({ title: l.title, description: l.description, venueName: l.organiserName, address: l.address })
      const stripped = school ? stripLocalSchoolFields(l) : l
      return { id: l.id, title: l.title, category: l.category, description: stripped.description ?? '', suburb: l.suburb, address: school ? l.suburb : l.address, startTime: l.startTime, endTime: l.endTime, priceNote: l.priceNote, organiserName: stripped.organiserName ?? '', date: next!, schedule: recurrenceLabel(l), recurring: l.recurrence !== 'NONE' }
    })
    .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime))
    .filter((x, i, all) => all.findIndex((y) => localDupKey({ ...y, city: cityName }) === localDupKey({ ...x, city: cityName }) && y.startTime === x.startTime) === i)
}

/** Approved VibePeep Local listings for a topic page: one row per listing (its next date), within 60 days. */
export async function landingLocal(city: CityDef, topic: TopicDef | null, opts: { suburb?: string; from?: string; to?: string; ownOnly?: boolean } = {}): Promise<LandingLocal[]> {
  if (!topic?.local && opts.suburb == null && !opts.from) return []
  const today = todayIn(city.tz)
  const from = opts.from ?? today
  const to = opts.to ?? addDaysStr(today, 60)
  // The local arm is additive — a page without it is the arm's own
  // saturation answer — so past the render deadline it is skipped
  // rather than starting another raced read.
  const deadline = renderDeadlineAt()
  if (deadline !== null && Date.now() >= deadline) { markLocalArmCutShort(); return [] }
  // The statement budget is the context's: the warm's 25s inside
  // the totals warm, where this arm is part of the topic-total
  // fill and a render-sized race would truncate totals the warm
  // had the wall to compute whole. In a render it is capped at
  // what is left of the render deadline, so the arm cannot hold
  // the page past the hard deadline the list read races.
  const statementBudgetMs = deadline !== null
    ? Math.max(250, Math.min(totalsScanStatementTimeoutMs(), deadline - Date.now()))
    : totalsScanStatementTimeoutMs()
  const rows = await withServerStatementTimeout(statementBudgetMs, (tx) => tx.localListing.findMany({
    where: { city: { in: boardCitiesFor(city.name) }, status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() }, ...HELD_BACK_TITLE_NOT, ...(opts.ownOnly ? { sourceName: null } : {}), ...(topic?.local ? { category: topic.local } : {}), ...(opts.suburb ? { suburb: { equals: opts.suburb, mode: 'insensitive' } } : {}) },
    select: localSelect,
    // One past the page's 400: a return over the cap proves the
    // arm was truncated, so the gather is partial and must not
    // be stored as complete (markLocalArmCutShort below) — at
    // exactly 400 the arm is whole and stores as before.
    take: 401,
  })).catch((err) => {
    if (!isDbSaturation(err)) throw err
    console.error('landing local skipped, database saturated', city.name, err instanceof Error ? err.message : err)
    // The truncation is silent in the return value, so mark it in
    // the read's tracking context (see markLocalArmCutShort): a
    // gather this arm was cut out of must not be stored as complete.
    markLocalArmCutShort()
    return []
  })
  if (rows.length > 400) {
    console.error('[seo] landing local arm truncated at 400 rows', city.name)
    markLocalArmCutShort()
    rows.length = 400
  }
  const filter = topic && topic.key !== 'markets' ? TOPIC_FILTER[topic.key] : undefined
  const needsFilter = topic?.key === 'pop-up-sales'
  const kept = rows.filter((l) => !needsFilter || !filter || filter({ title: `${l.title} ${l.description}`, subTags: [] }))
  return presentLocalListings(kept, city.name, from, to)
}

export type LandingData = { events: LandingEvent[]; local: LandingLocal[]; total: number; from: string; to: string | null; degraded?: boolean }

export type GuideListMode = 'list' | 'empty' | 'omitted'

/**
 * What a guide page's list section may claim, decided in one place so the
 * section can never contradict the headline the same render prints:
 * 'list' when there is anything to show; 'empty' only for a successful
 * read that genuinely found nothing (no listings and a zero total);
 * 'omitted' when the read failed — a degraded result carries no listings,
 * but a failed load is not an empty city, so the section is left out of
 * that render rather than dressed in the empty state. A positive total
 * with no listings is not a successful empty either: the two figures
 * would contradict each other, so the section is omitted until a render
 * agrees with itself.
 */
export function guideListMode(input: { events: number; local: number; total: number; degraded?: boolean }): GuideListMode {
  if (input.events > 0 || input.local > 0) return 'list'
  if (input.degraded || input.total > 0) return 'omitted'
  return 'empty'
}

/**
 * Race a read against a hard budget: past `budgetMs` the caller
 * gets `fallback()` instead of waiting, however long the read
 * itself runs. The read is not cancelled — a cache fill behind
 * it may still land for the next render, and a statement behind
 * it keeps its own race — but the page never waits on it. A
 * late rejection is absorbed by the race's own handlers, so an
 * abandoned read can never surface as an unhandled rejection.
 * This is the bound the render deadline alone could not give:
 * the deadline gates STARTING work, so a single awaited lookup
 * or gather issued inside it could still hold the render for
 * its whole statement budget, and the reads beside the gather
 * (resolve, metadata, counts, model) had no bound at all.
 */
export async function withReadDeadline<T>(read: Promise<T>, budgetMs: number, fallback: () => T): Promise<T> {
  if (budgetMs <= 0) {
    read.catch(() => {})
    return fallback()
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback()), budgetMs)
  })
  try {
    return await Promise.race([read, timeout])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Whether a landing read may serve a fallback day's entry: only
 * the undated reads, whose window is "from today" on any day
 * the entry was computed. Tonight and this-weekend are dated
 * windows — yesterday's tonight is a different night, and last
 * weekend's list is not this weekend's — and a when/range read
 * names its window explicitly, so a fallback day's entry is a
 * different window's list. Those reads degrade instead, the
 * form their surfaces already render (no list section, no
 * printed total, noindex).
 */
export function landingFallbackEligible(topicKey: string | null, when?: WhenKey, range?: { from: string; to: string }): boolean {
  return !when && !range && topicKey !== 'tonight' && topicKey !== 'this-weekend'
}

/**
 * The last good landing data this process served, age-judged at
 * the cadence bound — or null, and the caller serves the
 * degraded form rather than a list a missed burst left behind.
 * A dated read's memo serves only on the city day it was
 * computed: yesterday's tonight list is never tonight's.
 */
export function landingMemoValue(
  memo: { at: number; day: string; data: LandingData } | undefined,
  now: number,
  dated: boolean,
  today: string,
): LandingData | null {
  if (!memo) return null
  if (dated && memo.day !== today) return null
  if (now - memo.at > SUBURB_TOTALS_MEMO_MAX_AGE_MS) return null
  return memo.data
}

/**
 * The degraded landing form: no listings, no printed total,
 * degraded set — exactly what a saturated gather renders
 * through every guide surface today (the list section is
 * omitted, the headline prints no count, metadata noindexes).
 * The window is the read's own, computed without the database,
 * so facts and ranges built from it stay the page's.
 */
export function degradedLandingData(city: CityDef, topic: TopicDef | null, when?: WhenKey, range?: { from: string; to: string }): LandingData {
  const today = cityToday(city)
  let from = today
  let to: string | null = null
  if (range) ({ from, to } = range)
  else if (when) ({ from, to } = whenRange(city, when))
  else if (topic?.key === 'tonight') to = today
  else if (topic?.key === 'this-weekend') ({ from, to } = weekendRange(city))
  return { events: [], local: [], total: 0, from, to, degraded: true }
}

/**
 * A landing serve judged at serve time, not compute time: rows
 * already past — a fallback day's yesterday listings, and today
 * rows whose end time has passed (resolveEventEnded, the same
 * determination the gather's shaping core drops by) — never
 * list, however fresh the computation was when stored. This is
 * what keeps an age-valid (≤50h) fallback-day serve indexable:
 * it is a successful computation serving its still-upcoming
 * rows, so `degraded` stays exactly as computed (only a
 * genuinely failed read sets it) and metadata may index it.
 * The printed total is suppressed (0, the dropped form every
 * surface already suppresses) whenever filtering dropped a
 * row: the stored total counted the dropped rows and any
 * past rows beyond the displayed slice, so it no longer
 * agrees with the list and must not print as exact. With no
 * drops the data returns untouched, total included.
 */
export function presentLandingData(data: LandingData, city: CityDef, nowMs: number = Date.now()): LandingData {
  const now = new Date(nowMs)
  const today = cityToday(city, now)
  const nowMin = minutesNow(city.name, now)
  const events = data.events.filter((e) => !resolveEventEnded(e, undefined, now))
  const local = data.local.filter((l) => {
    if (l.date < today) return false
    if (l.date > today) return true
    const end = /^\d{2}:\d{2}/.test(l.endTime ?? '') ? Number(l.endTime.slice(0, 2)) * 60 + Number(l.endTime.slice(3, 5)) : null
    const start = /^\d{2}:\d{2}/.test(l.startTime ?? '') ? Number(l.startTime.slice(0, 2)) * 60 + Number(l.startTime.slice(3, 5)) : null
    // An overnight finish (end at or before start) is tomorrow's
    // clock, not today's: only a same-day finish drops the row.
    return end === null || (start !== null && end <= start) || nowMin < end
  })
  if (events.length === data.events.length && local.length === data.local.length) return data
  return {
    ...data,
    events,
    local,
    total: 0,
    from: data.from < today ? today : data.from,
  }
}

/**
 * Whether a guide page may index, decided in one place so
 * metadata and tests share it: a degraded read never indexes;
 * a usable model decides by its own decision; without a model
 * the printed total must clear the index floor. An age-valid
 * fallback-day serve is not degraded (presentLandingData), so
 * it indexes on the same terms as a fresh computation.
 */
export function guideIndexable(input: { degraded?: boolean; modelOk: boolean; selfIndex?: boolean; total: number; minIndex: number }): boolean {
  if (input.degraded) return false
  return input.modelOk ? !!input.selfIndex : input.total >= input.minIndex
}

/**
 * Two-at-a-time worker walk shared by the warm fills and the
 * render count/model walks: before starting each next item the
 * walk checks `shouldStop` — the warm's source budget
 * (sourceOverBudget: an abandoned warm worker must not keep
 * starting gathers after its budget race was lost) or the
 * render deadline — and leaves the rest unstarted. Returns
 * how many items were started.
 */
export async function runBoundedWorkers<T>(
  items: readonly T[],
  shouldStop: () => boolean,
  work: (item: T) => Promise<void>,
  concurrency = 2,
): Promise<number> {
  const pending = [...items]
  let started = 0
  const workers = Array.from({ length: Math.min(concurrency, pending.length) }, async () => {
    for (;;) {
      if (shouldStop()) return
      const item = pending.shift()
      if (item === undefined) return
      started++
      await work(item)
    }
  })
  await Promise.all(workers)
  return started
}

/** The warm worker stop check: the source budget that abandoned this worker. */
export function warmWorkerShouldStop(): boolean {
  return sourceOverBudget()
}

/** The render walk stop check: the page deadline, or a warm budget when nested in one. */
export function renderWalkShouldStop(): boolean {
  if (sourceOverBudget()) return true
  const remaining = renderDeadlineRemainingMs()
  return remaining !== null && remaining <= 0
}

const landingMemo = new Map<string, { at: number; day: string; data: LandingData }>()

/**
 * Memoise a landing result, bounded: variant keys (suburb,
 * combo, season) are unbounded in principle, and each entry
 * holds a displayed slice, so the memo keeps the most recent
 * entries and drops the oldest past the cap instead of
 * growing with every distinct guide a process serves.
 */
function memoiseLanding(key: string, entry: { at: number; day: string; data: LandingData }): void {
  landingMemo.delete(key)
  landingMemo.set(key, entry)
  while (landingMemo.size > 200) {
    const oldest = landingMemo.keys().next().value
    if (oldest === undefined) break
    landingMemo.delete(oldest)
  }
}

/**
 * Per-city cap on concurrent variant fills in this process
 * (suburb/combo/season and the dated tonight/this-weekend
 * topics, whose fills still run in a render): each fill is a
 * bounded gather, but unbounded distinct variants of one city
 * arriving together would stack gathers on the shared pool
 * exactly as the warm-only families did. Past the cap a render
 * serves its last-good/degraded form without gathering; the
 * negative cache is deliberately not started, so the next
 * render after a slot frees can fill. The warm is exempt (its
 * own two-at-a-time walk is the bound there).
 */
export const VARIANT_FILL_PER_CITY_CAP = 2
const variantFillsInFlight = new Map<string, number>()

export function acquireVariantFill(cityName: string): boolean {
  const active = variantFillsInFlight.get(cityName) ?? 0
  if (active >= VARIANT_FILL_PER_CITY_CAP) return false
  variantFillsInFlight.set(cityName, active + 1)
  return true
}

export function releaseVariantFill(cityName: string): void {
  const active = (variantFillsInFlight.get(cityName) ?? 1) - 1
  if (active <= 0) variantFillsInFlight.delete(cityName)
  else variantFillsInFlight.set(cityName, active)
}

/**
 * Everything a city/topic page shows: board events plus matching
 * VibePeep Local listings, as the shaped result the warm (or,
 * for the variants below, a bounded render fill) computed —
 * the shaping cost over a whole city set is paid where the
 * fill runs, never per render: a render revives the stored
 * slice and total only.
 *
 * The city/topic reads (a topic, no suburb, no when/range, the
 * default take) are warm-only fills, the topic totals' pattern:
 * the totals warm's landing phase is the only filler, a render
 * that finds today's entry missing or aged past the cadence
 * bound serves its last-good forms — this process's memo, then
 * warmed fallback-day entries for the undated topics — or the
 * degraded form, and a no-answer starts the negative-cache
 * window so renders stop re-walking the fallback lookups. The
 * remaining variants (suburb, combo when, season range, and
 * the dated tonight/this-weekend topics) are
 * too many for the warm to fill, so their fill still runs in a
 * render — but bounded: the whole read races
 * LANDING_RENDER_DEADLINE_MS, its statements are capped at
 * what is left of that deadline, a degraded fill serves the
 * same last-good forms, and the negative cache stops every
 * request retrying a saturated variant at full price. Either
 * way a cold guide render completes inside the deadline,
 * degraded if necessary, instead of waiting on the gather.
 */
export interface LandingRead {
  data: LandingData
  /** When the served computation ran (legacy: its day-key start in the city zone), or null for a degraded/no-answer serve. */
  computedAt: number | null
  /** Computed at or after the caller's `since` — a fresh computation, not an existing entry or last-good serve. */
  fresh: boolean
  /** A stored, age-valid, post-moderation-bust computation backs this serve. */
  covered: boolean
}

async function landingDataRead(city: CityDef, topic: TopicDef | null, suburb?: string, take = 60, when?: WhenKey, range?: { from: string; to: string }, since: number = Date.now()): Promise<LandingRead> {
  const today = cityToday(city)
  // Warm-only coverage is the undated city/topic reads. The
  // dated topics (tonight, this-weekend) are deliberately NOT
  // covered: their window rolls within the day/weekend, the
  // 48-hour warm cannot refill them hourly, and a warm-only
  // tonight list computed on the burst morning would list
  // ended events all evening with no fallback day to serve.
  // Excluding them is the smaller, safer fix than an hourly
  // warm filler the cadence does not run: they take the
  // variants' bounded render fill on the hourly public-tagged
  // entry (deadline-raced, statement-capped, negative-cached,
  // per-city concurrency-capped), and presentLandingData
  // drops ended rows at serve time between hourly refills.
  const covered = !!topic && topic.key !== 'tonight' && topic.key !== 'this-weekend' && !suburb && !when && !range && take === 60
  const cached = covered ? cachedLandingData : cachedLandingVariant
  const args = [city.name, topic?.key ?? null, suburb ?? null, take, when ?? null, range?.from ?? null, range?.to ?? null] as const
  const key = `landing|${args.join('|')}`
  const dated = !landingFallbackEligible(topic?.key ?? null, when, range)
  if (inTotalsWarmContext()) {
    // The designated filler: no deadline race, no negative
    // gate. A degraded fill serves its degraded form to the
    // warm's own caller (never the memo — the warm's coverage
    // count must not read a last-good serve as a fresh fill),
    // and starts the negative window for renders sharing the
    // process. A stored entry the warm merely re-reads is
    // age- and moderation-bust-judged before it counts as
    // covered, and only a computation at/after `since` counts
    // as fresh: coverage reporting distinguishes the two.
    return runWithLocalArmTracking(async (): Promise<LandingRead> => {
      const bustAt = await moderationBustAt().catch(() => 0)
      try {
        const filled = await cached(...args, today)
        const computedAt = payloadComputedAt(filled.computedAt, today, city.tz)
        const usable = !filled.degraded
          && cadencePayloadUsable(filled.computedAt, Date.now(), today, city.tz)
          && payloadUsableAfterBust(computedAt, bustAt)
        if (!usable) {
          return { data: degradedLandingData(city, topic, when, range), computedAt, fresh: false, covered: false }
        }
        const data = reviveLandingData(filled)
        memoiseLanding(key, { at: computedAt, day: today, data })
        clearNegativeFill(key)
        return { data, computedAt, fresh: computedAt >= since, covered: true }
      } catch (err) {
        if (!(err instanceof DegradedLandingData)) throw err
        if (err.data.degraded) {
          noteNegativeFill(key, Date.now())
          return { data: err.data, computedAt: null, fresh: false, covered: false }
        }
        // Complete but unstored (oversize past trimming): a
        // fresh computation the cache does not hold, so it is
        // served and memoised but never counted as covered.
        memoiseLanding(key, { at: Date.now(), day: today, data: err.data })
        clearNegativeFill(key)
        return { data: err.data, computedAt: Date.now(), fresh: true, covered: false }
      }
    })
  }
  return runWithRenderDeadline(LANDING_RENDER_DEADLINE_MS, () => runWithLocalArmTracking(async (): Promise<LandingRead> => {
    const deadline = renderDeadlineAt() ?? Date.now() + LANDING_RENDER_DEADLINE_MS
    const remaining = () => deadline - Date.now()
    const bustAt = await moderationBustAtWithinDeadline()
    const memoServe = (): LandingData | null => {
      const hit = landingMemo.get(key)
      if (!hit || !payloadUsableAfterBust(hit.at, bustAt)) return null
      const memo = landingMemoValue(hit, Date.now(), dated, today)
      return memo ? presentLandingData(memo, city) : null
    }
    const hit = landingMemo.get(key)
    if (hit && Date.now() - hit.at < 10 * 60_000 && (!dated || hit.day === today) && payloadUsableAfterBust(hit.at, bustAt)) {
      return { data: presentLandingData(hit.data, city), computedAt: hit.at, fresh: false, covered: true }
    }
    // Past the deadline, or inside the negative-cache window a
    // previous no-answer started, serve the memo-or-degraded
    // form without even the cache lookups.
    if (remaining() <= 0 || negativeFillCoolingDown(key, Date.now())) {
      const memo = memoServe()
      return { data: memo ?? degradedLandingData(city, topic, when, range), computedAt: memo ? hit?.at ?? null : null, fresh: false, covered: !!memo }
    }
    // Serve a payload still usable at the cadence bound and
    // after any moderation bust, memoising it stamped with its
    // computation time (a legacy payload at its day key's start
    // in the city zone — never at read time, which would
    // restamp its age on every render). Fallback-day and
    // today serves alike pass presentLandingData: past and
    // ended rows drop, the total suppresses if they disagree,
    // and `degraded` stays as computed, so an age-valid
    // last-good serve indexes.
    const serve = (payload: SerializedLandingData, dayKey: string): LandingData | null => {
      const computedAt = payloadComputedAt(payload.computedAt, dayKey, city.tz)
      if (!cadencePayloadUsable(payload.computedAt, Date.now(), dayKey, city.tz)) return null
      if (!payloadUsableAfterBust(computedAt, bustAt)) return null
      const data = presentLandingData({ ...reviveLandingData(payload), degraded: payload.degraded }, city)
      memoiseLanding(key, { at: computedAt, day: dayKey, data })
      return data
    }
    // The last-good forms, or null when this process and the
    // warmed fallback entries hold nothing usable. A no-answer
    // starts the negative window (unless the caller is the
    // variant-cap refusal, which must not back off a fill that
    // never ran).
    const fallback = async (noteNegative = true): Promise<LandingData | null> => {
      const memo = memoServe()
      if (memo) {
        if (noteNegative) noteNegativeFill(key, Date.now())
        return memo
      }
      if (!dated) {
        for (const dayKey of suburbFallbackDayKeys(today)) {
          if (remaining() <= 0) break
          const payload = await withReadDeadline<SerializedLandingData | null>(
            cached(...args, dayKey).catch(() => null),
            remaining(),
            () => null,
          )
          if (payload) {
            const served = serve(payload, dayKey)
            if (served) {
              if (noteNegative) noteNegativeFill(key, Date.now())
              return served
            }
          }
        }
      }
      if (noteNegative) noteNegativeFill(key, Date.now())
      return null
    }
    // Variant fills still gather in a render: cap them per
    // city in this process, serving last-good past the cap.
    const capped = !covered && !acquireVariantFill(city.name)
    if (capped) {
      // Memo only: fallback-day variant lookups can themselves
      // fill, which is exactly what the cap is refusing.
      const memo = memoServe()
      return { data: memo ?? degradedLandingData(city, topic, when, range), computedAt: null, fresh: false, covered: !!memo }
    }
    try {
      const filled = await withReadDeadline<SerializedLandingData | null>(
        cached(...args, today),
        remaining(),
        () => null,
      )
      // The read outran the hard deadline: serve last-good or
      // degraded now. The fill behind it is not cancelled and
      // may still land in the cache for a later render.
      if (!filled) {
        const memo = await fallback()
        return { data: memo ?? degradedLandingData(city, topic, when, range), computedAt: null, fresh: false, covered: !!memo }
      }
      const served = serve(filled, today)
      if (served) {
        clearNegativeFill(key)
        const computedAt = payloadComputedAt(filled.computedAt, today, city.tz)
        return { data: served, computedAt, fresh: computedAt >= since, covered: true }
      }
      // The stored computation is past the cadence bound (a
      // missed burst) or predates a moderation bust: no
      // answer, exactly as a missing entry.
      const memo = await fallback()
      return { data: memo ?? degradedLandingData(city, topic, when, range), computedAt: null, fresh: false, covered: !!memo }
    } catch (err) {
      if (err instanceof RenderFillRefusedError) {
        // Not the warm: today's entry was missing or stale and
        // the fill refused to gather from a render. Serve the
        // last-good forms, or the degraded form.
        const memo = await fallback()
        return { data: memo ?? degradedLandingData(city, topic, when, range), computedAt: null, fresh: false, covered: !!memo }
      }
      if (!(err instanceof DegradedLandingData)) throw err
      if (!err.data.degraded) {
        // Oversize but complete: served to this caller and
        // memoised, never stored — the next render in this
        // process reads the memo instead of re-gathering.
        const data = presentLandingData(err.data, city)
        memoiseLanding(key, { at: Date.now(), day: today, data })
        clearNegativeFill(key)
        return { data, computedAt: Date.now(), fresh: true, covered: false }
      }
      // A degraded variant fill: last-good where it exists,
      // else the degraded form itself. Never memoised or
      // stored as good; the fallback's negative entry keeps
      // renders from retrying at full price.
      const memo = await fallback()
      return { data: memo ?? err.data, computedAt: null, fresh: false, covered: !!memo }
    } finally {
      if (!covered) releaseVariantFill(city.name)
    }
  }))
}

export const landingData = cache(async function landingData(city: CityDef, topic: TopicDef | null, suburb?: string, take = 60, when?: WhenKey, range?: { from: string; to: string }): Promise<LandingData> {
  return (await landingDataRead(city, topic, suburb, take, when, range)).data
})

export interface WarmLandingCoverage {
  /** Topics whose stored computation ran at/after the warm phase started. */
  fresh: number
  /** Topics backed by a stored, age-valid, post-bust computation (fresh or already stored). */
  covered: number
  total: number
  /** Topic keys with no covered computation after this warm. */
  failed: string[]
}

/**
 * Fill one city's landing data for every topic, two topics at
 * a time — topicTotals' shape, for the same reason: each fill
 * is a full-city gather, and firing every topic at once puts
 * a dozen scans per city on the shared pool beside the other
 * warm city. Each worker checks the source budget before
 * starting its next topic, so a worker abandoned at its
 * budget does not keep starting gathers. Coverage is reported
 * per topic (fresh / covered / failed keys), never as a bare
 * >0. Only the totals warm calls this, inside its context.
 */
export async function warmLandingData(city: CityDef, since: number = Date.now()): Promise<WarmLandingCoverage> {
  const coverage: WarmLandingCoverage = { fresh: 0, covered: 0, total: TOPICS.length, failed: [] }
  const started = new Set<string>()
  await runBoundedWorkers(TOPICS, warmWorkerShouldStop, async (t) => {
    started.add(t.key)
    const read = await landingDataRead(city, t, undefined, 60, undefined, undefined, since)
    if (read.fresh && read.covered) coverage.fresh++
    if (read.covered) coverage.covered++
    else coverage.failed.push(t.key)
  })
  if (coverage.covered + coverage.failed.length < coverage.total) {
    // The budget stopped the walk: unstarted topics are
    // uncovered by this warm and report as failed coverage.
    for (const t of TOPICS) if (!started.has(t.key)) coverage.failed.push(t.key)
  }
  return coverage
}

/**
 * LandingData as the data cache stores it: a LandingEvent's four
 * Date fields as ISO strings. unstable_cache JSON-serializes its
 * fill's return, so a fill that handed back the gather's real Dates
 * would serve every cache hit strings where consumers call
 * .toISOString() (guide-landing, eventJsonLd). The fill therefore
 * returns this serialized payload and landingData revives real
 * Dates on every return, fill and hit alike, so no caller can ever
 * observe the stored form. LandingLocal is all strings already and
 * the imageAsset select carries no Dates, so the four event fields
 * are the whole conversion.
 */
export type SerializedLandingEvent = Omit<LandingEvent, 'date' | 'endDate' | 'endsAt' | 'lastVerifiedAt'> & {
  date: string
  endDate: string | null
  endsAt: string | null
  lastVerifiedAt: string | null
}

export type SerializedLandingData = {
  events: SerializedLandingEvent[]
  local: LandingLocal[]
  total: number
  from: string
  to: string | null
  degraded: boolean
  /**
   * When the gather computed this payload — the topic-total
   * payload's field, for the same reason: the cache serves its
   * last successful fill while revalidations refuse or fail in
   * the background, so without it a stale list is
   * indistinguishable from a fresh one and could serve past
   * the cadence bound through a missed burst. Optional only
   * for entries stored before it existed, bounded by their
   * city-day key exactly as the topic-total legacy entries
   * are; the landing-data-v19 key does not bump, so no
   * city/topic list cold-misses at deploy with no render able
   * to refill it.
   */
  computedAt?: number
}

/** Next.js refuses to store an unstable_cache value over 2MB, silently:
 * an oversize landing payload would make the page a permanent cache
 * miss with no signal. The guard keeps headroom under that limit and
 * makes the miss deliberate and logged instead of silent (see
 * cachedLandingData). */
export const LANDING_CACHE_BYTES = 1_500_000

export function serializeLandingData(data: LandingData, computedAt: number = Date.now()): SerializedLandingData {
  return {
    events: data.events.map((e) => ({
      ...e,
      date: e.date.toISOString(),
      endDate: e.endDate?.toISOString() ?? null,
      endsAt: e.endsAt?.toISOString() ?? null,
      lastVerifiedAt: e.lastVerifiedAt?.toISOString() ?? null,
    })),
    local: data.local,
    total: data.total,
    from: data.from,
    to: data.to,
    degraded: data.degraded ?? false,
    computedAt,
  }
}

/**
 * The serialized payload trimmed to fit the cache guard: an
 * oversize slice halves (events and local alike, soonest
 * first kept) until it stores, instead of the page becoming a
 * permanent cache miss no render may refill. The total is the
 * gather's exact total and stays; only the displayed slice
 * shortens, which every surface already renders as "showing
 * the next N of TOTAL". Returns null only when even an empty
 * slice cannot fit, which the caller treats as the old
 * oversize carry-out.
 */
export function trimLandingPayloadForCache(payload: SerializedLandingData, maxBytes: number = LANDING_CACHE_BYTES): SerializedLandingData | null {
  let trimmed = payload
  while (JSON.stringify(trimmed).length > maxBytes) {
    if (!trimmed.events.length && !trimmed.local.length) return null
    trimmed = {
      ...trimmed,
      events: trimmed.events.slice(0, Math.floor(trimmed.events.length / 2)),
      local: trimmed.local.slice(0, Math.floor(trimmed.local.length / 2)),
    }
  }
  return trimmed
}

export function reviveLandingData(payload: SerializedLandingData): LandingData {
  return {
    events: payload.events.map((e) => ({
      ...e,
      date: new Date(e.date),
      endDate: e.endDate ? new Date(e.endDate) : null,
      endsAt: e.endsAt ? new Date(e.endsAt) : null,
      lastVerifiedAt: e.lastVerifiedAt ? new Date(e.lastVerifiedAt) : null,
    })),
    local: payload.local,
    total: payload.total,
    from: payload.from,
    to: payload.to,
    degraded: payload.degraded,
  }
}

/** One real gather of a landing page's data: the landingEvents
 * gather plus the page's local arm, composed exactly as landingData
 * has always composed it. landingData reads it through
 * cachedLandingData; nothing else calls it.
 *
 * The result carries a `partial` flag beside the data: the gather
 * completed, but a deadline or saturation cut one of its arms short
 * in a way the result itself does not flag — the local arm skipped
 * past the render deadline (or saturated) and so contributed
 * nothing (it reports that itself, via markLocalArmCutShort), or
 * the slice re-read fell back to the nulled scan rows.
 * The computing caller is served the data exactly as the uncached
 * gather always served it; `partial` exists so the data cache can
 * refuse to STORE such a result as if it were a complete gather
 * (a transient single-render degradation must not become an
 * hour-long cached one). */
async function gatherLandingData(city: CityDef, topic: TopicDef | null, suburb?: string, take = 60, when?: WhenKey, range?: { from: string; to: string }): Promise<{ data: LandingData; partial: boolean }> {
  const ev = await landingEvents(city, { topic: topic?.key, suburb, when, range }, take)
  const datedTopic = !when && (topic?.key === 'tonight' || topic?.key === 'this-weekend')
  const activity = !!topic && topic.key !== 'events' && topic.key !== 'tonight' && topic.key !== 'this-weekend'
  let raw: LandingLocal[] = []
  let localArmRan = false
  if (range && !topic?.local) {
    localArmRan = true
    raw = await landingLocal(city, topic, { from: range.from, to: range.to, ...(suburb ? { suburb } : {}) })
  } else if (topic?.local) {
    localArmRan = true
    raw = await landingLocal(city, topic, {
      ...(suburb ? { suburb } : {}),
      ...(when ? { from: ev.from, to: ev.to ?? ev.from } : {}),
    })
  } else if (!activity && (when || datedTopic)) {
    localArmRan = true
    raw = await landingLocal(city, null, { from: ev.from, to: ev.to ?? ev.from, ownOnly: true, ...(suburb ? { suburb } : {}) })
  } else if (!topic && !when && suburb) {
    // Organiser-submitted sales and gatherings that never arrived via a ticket feed.
    localArmRan = true
    raw = await landingLocal(city, null, { suburb, ownOnly: true, from: ev.from, to: addDaysKey(ev.from, 60) })
  }
  // Imported community listings mirror board events; never show the same thing twice.
  // Tonight uses the same 5pm start rule as the board events above it.
  const night = when === 'tonight' || (!when && topic?.key === 'tonight')
  const local = raw.filter((l) => !ev.titles.has(normTitle(l.title)) && (!night || isTonightSlot(l.startTime, l.endTime)))
  // The printed total is the events total plus this page's local
  // arm — but only when the events gather verified it. A degraded
  // gather (saturation, the raw-row cap, a spent deadline, the
  // saturation cooldown) carries no trustworthy events count, so
  // the combined total is unverified: the page still renders —
  // with the listings it holds, local ones included — but prints
  // no total at all, rather than presenting the local arm's count
  // alone as the page's total (owner, 2026-12-02: render the
  // page, drop the total when unverified). Zero is the dropped
  // form every total surface already suppresses on.
  const data: LandingData = { events: ev.events, from: ev.from, to: ev.to, local, total: ev.degraded ? 0 : ev.total + local.length, degraded: ev.degraded }
  // The local arm reports its own truncations in the read's
  // tracking context (markLocalArmCutShort): an arm that ran to
  // completion — however late — leaves the flag clear, and no other
  // read's saturation can set it, so a complete gather is never
  // refused the cache and a truncated one is never stored.
  const localArmPartial = localArmRan && localArmWasCutShort()
  return { data, partial: ev.rereadNulled || localArmPartial }
}

/** When listings were last refreshed from sources (for visible "updated" lines and dateModified). */
export const lastRefreshAt = cache(async function lastRefreshAt(): Promise<Date | null> {
  // Beside the gather on every guide page, so it shares the
  // page's hard deadline: past it the read is skipped, and
  // inside it the statement race is capped at what is left —
  // an 8s race here held renders the gather had already
  // answered. The refreshed line is additive; null is its
  // existing absent form.
  const deadline = renderDeadlineAt()
  if (deadline !== null && Date.now() >= deadline) return null
  const budgetMs = deadline !== null ? Math.max(250, Math.min(8_000, deadline - Date.now())) : 8_000
  const r = await withServerStatementTimeout(budgetMs, (tx) => tx.refreshLog.findFirst({ where: { status: 'completed' }, orderBy: { startedAt: 'desc' }, select: { endedAt: true, startedAt: true } })).catch(() => null)
  return r ? r.endedAt ?? r.startedAt : null
})

type SuburbCount = { name: string; slug: string; count: number }

const suburbCountSelect = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true, endsAt: true, allDay: true,
  venueName: true, venueAddress: true, suburb: true, city: true, ticketUrl: true, source: true, description: true, organiserName: true,
  ...COMMUNITY_REDACTION_SELECT,
} satisfies Prisma.EventSelect

export type SuburbCountRow = Prisma.EventGetPayload<{ select: typeof suburbCountSelect }>

/**
 * Per-suburb counts from shaped rows: the shared shaping core
 * (shapeLandingRows — the same drops and showing collapse the suburb
 * page's own list applies via landingEvents with a suburb), so a
 * suburb's count is the number of listings its page can show — not the
 * number of stored rows carrying the suburb string.
 * Rows group by suburb slug, the way the page resolves its suburb.
 */
export function suburbCountsFromRows(rows: SuburbCountRow[], city: CityDef, min: number): SuburbCount[] {
  const shaped = shapeLandingRows(rows, city)
  const counts = new Map<string, { name: string; count: number }>()
  for (const r of shaped) {
    if (!isLandingSuburb(r.suburb, city)) continue
    const slug = slugify(r.suburb!)
    const cur = counts.get(slug)
    counts.set(slug, { name: cur?.name ?? r.suburb!, count: (cur?.count ?? 0) + 1 })
  }
  return [...counts].filter(([, v]) => v.count >= min).sort((a, b) => b[1].count - a[1].count).map(([slug, v]) => ({ name: v.name, slug, count: v.count }))
}

/**
 * A suburb scan stopped at the raw-row cap. The partial counts are not
 * authoritative, so they must neither be written to the suburbs cache
 * nor served as this call's answer: throwing out of the cached
 * function leaves the stored counts alone (the same reliance
 * cachedGuideModel places on throwing under saturation), and
 * citySuburbs fails safe to the last good counts this process served,
 * or none.
 */
export class SuburbScanTruncatedError extends Error {
  constructor(cityName: string) {
    super(`suburb scan for ${cityName} stopped at the raw-row cap; partial counts discarded`)
    this.name = 'SuburbScanTruncatedError'
  }
}

/**
 * A warm-only fill was invoked outside the totals warm. The warm
 * is the only filler of the suburb lists/totals, the topic
 * totals (the city counts read through them), the guide model
 * and the city/topic landing data: a render that finds an entry stale or missing must
 * serve the warmed value's last-good form, never start the scan
 * itself — through the 2026-11-29 burst, render-triggered
 * revalidations of the suburb caches were the load that kept
 * the shared database saturated while the warm's own scan
 * queued behind them, and on 1 Jan 2027 one cold guide render
 * firing every topic total, the nine city counts and the guide
 * model beside its own list — each a full-city scan, degraded
 * fills storing nothing so the next render paid full price
 * again — was the self-sustaining saturation behind the guide
 * timeouts. Throwing out of the cached function leaves the
 * stored entry alone (the same reliance the truncated scan
 * places on throwing), and the render wrappers catch this error
 * specifically and serve their fail-safe: the last good value
 * this process holds, a warmed fallback-day entry, or the
 * degraded form when they hold none. The message carries no
 * saturation signal, so isDbSaturation never mistakes a refusal
 * for a database failure and no saturation cooldown starts
 * from one (the wrappers' negative cache is a separate,
 * deliberate backoff — see NEGATIVE_FILL_COOLDOWN_MS).
 */
export class RenderFillRefusedError extends Error {
  constructor(cityName: string, family = 'suburb scan') {
    super(`${family} for ${cityName} refused: fills run only inside the totals warm`)
    this.name = 'RenderFillRefusedError'
  }
}

/**
 * The suburbs fill's fetch: the whole set in ONE statement, where
 * this read used to walk it in offset chunks (scanInChunks). The
 * walk was the render path's remaining multi-statement gather after
 * the totals fill moved to one statement in #366: every chunk raced
 * at 8s, a lost race abandoned its statement into the shared pool
 * (bounded only by the 30s role cap since #367), and one loss
 * discarded the whole fill — at 20:39 on 2026-11-29 an ordinary
 * /melbourne/events render hit the saturation error with no cron
 * chunk running, two chunked render fills racing on a cold cache
 * being load enough. One statement needs one win, and the shaping
 * (suburbCountsFromRows over the shared core) is untouched, so the
 * counts are the walk's counts computed from the same rows in the
 * same order. The where, the select and the (date, time, id) order
 * are the walk's exactly, and so is the cap contract: a set that
 * reaches the raw-row cap is partial, throws, and its counts are
 * discarded (SuburbScanTruncatedError), never served.
 */
async function queryCitySuburbs(city: CityDef, today: string, min: number): Promise<SuburbCount[]> {
  // The warm is the only filler (see RenderFillRefusedError): a
  // render that reaches this fill — a stale or missing cache
  // entry — is refused before any statement is issued. The one
  // statement therefore only ever runs in the warm, and takes the
  // threaded budget like the totals fill's (25s there; the 8s
  // default behind totalsScanStatementTimeoutMs is unreachable
  // now that renders are refused above it).
  if (!inTotalsWarmContext()) throw new RenderFillRefusedError(city.name)
  // Shared with the totals fill (suburbScanRows): whichever phase
  // runs first pays the one statement, the other groups its rows.
  const { rows, truncated } = await suburbScanRows(city, today)
  if (truncated) throw new SuburbScanTruncatedError(city.name)
  return suburbCountsFromRows(rows, city, min)
}

/**
 * How long a warmed entry stays fresh in the data cache. This
 * shared one-hour window covers the reads renders still refill:
 * the landing variants the warm does not fill (suburb, combo
 * and season pages, one bounded gather each) and the tonight topic total's entry, whose
 * fill is warm-only like every topic total but whose window
 * stays hourly so a stale tonight entry is marked for the
 * warm's next refill rather than posing as fresh all cadence.
 * The warm-only families carry their own longer windows below.
 */
export const WARMED_READ_REVALIDATE_SECONDS = 3600

/**
 * The suburb lists/totals window under the 48-hour ingest
 * cadence (lib/refresh-cadence): these two families are warm-only
 * fills, so their entries must outlive the off day or the counts
 * vanish from guide pages. 50 hours is the cadence plus grace,
 * matching SUBURB_TOTALS_MEMO_MAX_AGE_MS — the same bound every
 * warm-only family's payload age is judged by.
 */
export const SUBURB_READ_REVALIDATE_SECONDS = 50 * 3600

/**
 * The topic-total and guide-model window under the 48-hour ingest
 * cadence. These two families were on the shared one-hour warmed
 * window while the totals warm refilled them hourly; the warm is
 * 48-hourly now, so an hourly expiry handed the refill to
 * whichever render arrived first — the nine-city counts walk and
 * the full-city model fill, in the request path, at any
 * concurrency. That refill stampede is the saturation fault of
 * 1 Jan 2027 (2,614 guide-page 300s timeouts in ~10 hours), and
 * the 50-hour window alone did not end it: a missing entry (a
 * new city day, a tag bust with no stored value) still filled
 * in the render, and a degraded fill stored nothing, so every
 * render retried at full price. Both fills now refuse outside
 * the warm (RenderFillRefusedError) and their wrappers serve
 * last-good forms age-judged at this same bound; the window's
 * job is to keep the warmed entry the value renders read
 * between bursts. Both entries are keyed by the city's today,
 * so the window cannot serve yesterday's entry as today's —
 * the wrappers ask for fallback days explicitly, and judge
 * what they get by computation time. Within the day a topic
 * total can lag ended-today state; the page's own total
 * (landing data) is computed by the same warm. The city/topic
 * landing data rides this window and the suburb tag with the
 * other warm-only families: on the public tag and the hourly
 * window, any off-day invalidation or expiry handed the
 * page's own full-city gather back to whichever render
 * arrived first — the remaining request-path arm behind the
 * 1 Jan 2027 guide timeouts once the totals, counts and
 * model were warm-only. Its payload carries computedAt and
 * renders age-judge it at this bound, serving fallback-day
 * entries (undated topics) or the degraded form past it.
 * Revert with the cadence (lib/refresh-cadence).
 */
export const CADENCE_READ_REVALIDATE_SECONDS = 50 * 3600

/**
 * What the suburbs data cache holds: the list and the time it
 * was computed — the totals payload's shape, for the same
 * reason. Without computedAt a stale fill whose background
 * revalidations keep failing is indistinguishable from a fresh
 * read, and the memo stamped at render time could keep an
 * unbounded-age list printing as current through a missed
 * burst. The key carries v14 because the payload shape changed
 * and the family moved to its own tag (SUBURB_EVENT_TAG): old
 * array-shaped, public-tagged fills must never be read again.
 */
export interface SuburbListPayload { rows: SuburbCount[]; computedAt: number }

const cachedSuburbs = unstable_cache(
  async (cityName: string, today: string, min: number): Promise<SuburbListPayload> => {
    const city = CITIES.find((c) => c.name === cityName)
    if (!city) return { rows: [], computedAt: Date.now() }
    const rows = await queryCitySuburbs(city, today, min)
    return { rows, computedAt: Date.now() }
  },
  ['city-suburbs-v17'],
  { revalidate: SUBURB_READ_REVALIDATE_SECONDS, tags: [SUBURB_EVENT_TAG] },
)

const totalsCache = new Map<string, { at: number; n: number; day: string }>()

/** A degraded gather's total, carried out of the data-cache fill as
 * an error: the number is still served to the caller that computed
 * it, but a fill that throws stores nothing, so a degraded number
 * is never the one the shared cache holds (see topicTotal). */
class DegradedTopicTotal extends Error {
  constructor(readonly total: number, readonly local: number) {
    super('degraded topic total')
  }
}

/** One real gather of a topic total: the landingEvents total plus
 * the page's own local arm, exactly as topicTotal has always
 * computed it. */
async function gatherTopicTotal(city: CityDef, topic: TopicDef): Promise<{ total: number; local: number; degraded: boolean; partial: boolean }> {
  const ev = await landingEvents(city, { topic: topic.key }, 1)
  // The local arm counts what the topic page itself lists: landingLocal's
  // next-occurrence, deduped rows, minus any whose title a board event
  // already covers — the same construction landingData totals with, not a
  // raw count of approved listings in the category.
  let partial = false
  let local = 0
  if (topic.local) {
    local = (await landingLocal(city, topic)).filter((l) => !ev.titles.has(normTitle(l.title))).length
    // The arm's truncations are silent in its return value, so the
    // gather reads the arm's own report from the tracking context:
    // a partial total is served to its computing caller but never
    // stored (see cachedTopicTotal).
    partial = localArmWasCutShort()
  }
  return { total: ev.total, local, degraded: ev.degraded, partial }
}

/** A degraded or partial gather's result, carried out of the
 * data-cache fill as an error: the result is still served to the
 * caller that computed it, but a fill that throws stores nothing,
 * so a degraded (or deadline/saturation-truncated) result is never
 * the one the shared cache holds (see DegradedTopicTotal). */
class DegradedLandingData extends Error {
  constructor(readonly data: LandingData) {
    super('degraded landing data')
  }
}

/**
 * The landing gather in the shared data cache, on the warmed-read
 * pattern the totals use: the fill takes primitives only and
 * re-resolves the city and topic inside, and the key carries the
 * city's today — the gather's windows are date-windowed (tonight
 * most sharply, via minutesNow), so yesterday's entry must not be
 * the one a render just past midnight is served as today's;
 * fallback days are asked for explicitly by the wrapper. A
 * degraded or partial gather throws out of the fill, so it is
 * never the value the cache stores.
 *
 * Two entries share the one fill. The city/topic entry
 * (landing-data-v19, the key renders already hold entries
 * under — it does not bump, or every city/topic list would
 * cold-miss at deploy with no render able to refill it) is
 * warm-only: its fill refuses outside the totals warm before
 * any statement, and it rides the cadence window and the
 * suburb tag the warm invalidates immediately before
 * refilling, so no off-day invalidation can mark it stale
 * with no render able to refill. The variant entry (suburb,
 * combo and season pages — too many for the warm to fill)
 * keeps the hourly window and the public tag, and its fill
 * runs in a render under the wrapper's hard deadline.
 */
async function fillLandingData(covered: boolean, cityName: string, topicKey: string | null, suburb: string | null, take: number, when: WhenKey | null, rangeFrom: string | null, rangeTo: string | null, today: string): Promise<SerializedLandingData> {
  // The warm is the only filler of the city/topic entry (see
  // RenderFillRefusedError): a render that reaches this fill —
  // a stale or missing cache entry — is refused before any
  // statement is issued, and serves its last-good forms.
  if (covered && !inTotalsWarmContext()) throw new RenderFillRefusedError(cityName, 'landing data fill')
  const city = CITIES.find((c) => c.name === cityName)
  if (!city) return { events: [], local: [], total: 0, from: rangeFrom ?? today, to: rangeTo, degraded: false, computedAt: Date.now() }
  const topic = topicKey ? TOPICS.find((t) => t.key === topicKey) ?? null : null
  const gathered = await gatherLandingData(city, topic, suburb ?? undefined, take, when ?? undefined, rangeFrom !== null && rangeTo !== null ? { from: rangeFrom, to: rangeTo } : undefined)
  if (gathered.data.degraded || gathered.partial) throw new DegradedLandingData(gathered.data)
  const serialized = serializeLandingData(gathered.data, Date.now())
  const bytes = JSON.stringify(serialized).length
  if (bytes > LANDING_CACHE_BYTES) {
    const trimmed = trimLandingPayloadForCache(serialized)
    if (trimmed) {
      console.warn('[seo] landing payload trimmed to the cache size guard', { city: cityName, topic: topicKey, take, bytes, eventsKept: trimmed.events.length, localKept: trimmed.local.length })
      return trimmed
    }
    // The data is complete but cannot store even trimmed — it
    // rides the carry-out error (serve the computing caller,
    // store nothing), and the warm's coverage counts it
    // uncovered rather than warmed.
    console.warn('[seo] landing payload over the cache size guard; served uncached', { city: cityName, topic: topicKey, take, bytes })
    throw new DegradedLandingData(gathered.data)
  }
  return serialized
}

const cachedLandingData = unstable_cache(
  async (cityName: string, topicKey: string | null, suburb: string | null, take: number, when: WhenKey | null, rangeFrom: string | null, rangeTo: string | null, today: string): Promise<SerializedLandingData> =>
    fillLandingData(true, cityName, topicKey, suburb, take, when, rangeFrom, rangeTo, today),
  ['landing-data-v19'],
  { revalidate: CADENCE_READ_REVALIDATE_SECONDS, tags: [SUBURB_EVENT_TAG] },
)

const cachedLandingVariant = unstable_cache(
  async (cityName: string, topicKey: string | null, suburb: string | null, take: number, when: WhenKey | null, rangeFrom: string | null, rangeTo: string | null, today: string): Promise<SerializedLandingData> =>
    fillLandingData(false, cityName, topicKey, suburb, take, when, rangeFrom, rangeTo, today),
  ['landing-variant-v1'],
  { revalidate: WARMED_READ_REVALIDATE_SECONDS, tags: [PUBLIC_EVENT_TAG] },
)

/**
 * What the topic-total data cache holds: the shaped events
 * total, the page's local arm, and the time they were computed
 * — the suburb payloads' shape, for the same reason. Without
 * computedAt a stale fill whose background revalidations keep
 * refusing (renders cannot refill this family any more) is
 * indistinguishable from a fresh read, and an unbounded-age
 * count could print as current through a missed burst.
 * computedAt is optional only for entries stored before it
 * existed: those sit under a city-day key a fill computed that
 * day, so the day key itself bounds their age, and the warm's
 * next fill replaces them with the stamped shape. The cache
 * keys do not bump for the added field — bumping would cold-miss
 * every city × topic at deploy with no render able to refill,
 * vanishing the counts until the next burst for a field the
 * old entries can be read safely without.
 */
export interface TopicTotalPayload { total: number; local: number; computedAt?: number }

/**
 * A legacy payload's computation instant, bounded by its
 * day-key start in the city timezone: the entry was computed
 * under that city-day key sometime that day, so the day's
 * start is the oldest it can be — the conservative stamp for
 * age judgement and memoising. Stamping a legacy read at read
 * time (the old topic-total/model serve) restamped its age on
 * every render, so the 50-hour bound could never fire while
 * the site had traffic.
 */
export function payloadComputedAt(computedAt: number | undefined, dayKey: string, tz: string): number {
  return computedAt ?? zonedWallTime(dayKey, '00:00', tz).getTime()
}

/**
 * Whether a warm-only payload may still serve at `now`: inside
 * the 50-hour cadence bound (SUBURB_TOTALS_MEMO_MAX_AGE_MS) by
 * computation time — a legacy payload by its day-key start in
 * the city timezone (payloadComputedAt), so a legacy entry
 * under an old day key drops at the bound instead of serving
 * unbounded until the warm happens to replace it.
 */
export function cadencePayloadUsable(computedAt: number | undefined, now: number, dayKey: string, tz: string): boolean {
  return now - payloadComputedAt(computedAt, dayKey, tz) <= SUBURB_TOTALS_MEMO_MAX_AGE_MS
}

/**
 * The first fallback-day candidate still usable at `now` — the
 * topic-total/guide-model form of pickSuburbFallback, whose
 * payloads always carry computedAt. Candidates carry their
 * day key so a legacy payload is age-judged by that day's
 * start in the city timezone. A missing entry (the fill
 * refused) and an aged computation are both skipped; a usable
 * computation is returned as-is, so an older entry never
 * resurrects a count a newer computation replaced.
 */
export function pickCadenceFallback<T extends { computedAt?: number }>(
  candidates: readonly { payload: T | null; dayKey: string }[],
  now: number,
  tz: string,
): { payload: T; dayKey: string } | null {
  for (const candidate of candidates) {
    if (candidate.payload && cadencePayloadUsable(candidate.payload.computedAt, now, candidate.dayKey, tz)) {
      return { payload: candidate.payload, dayKey: candidate.dayKey }
    }
  }
  return null
}

/**
 * The last good topic total this process served, age-judged at
 * the cadence bound — or null, no answer, and the caller
 * prints no count rather than a stale number. Tonight's memo
 * serves only on the city day it was computed: yesterday's
 * tonight count is a different night's number, never a
 * fallback for tonight's.
 */
export function topicTotalMemoValue(
  memo: { at: number; n: number; day: string } | undefined,
  now: number,
  tonight: boolean,
  today: string,
): number | null {
  if (!memo) return null
  if (tonight && memo.day !== today) return null
  if (now - memo.at > SUBURB_TOTALS_MEMO_MAX_AGE_MS) return null
  return memo.n
}

/**
 * The topic total in the shared data cache: a cold instance
 * reads the number the totals warm computed instead of walking
 * the city's whole set again — on a cold guide generation the
 * counts walk over the nine cities was the largest single arm
 * (guide-latency fault, phase 4: countsMs ~34s of a ~35s
 * generation). The fill is warm-only (RenderFillRefusedError):
 * non-tonight topics sit on the 50h cadence window
 * (CADENCE_READ_REVALIDATE_SECONDS) and tonight on the 1h
 * warmed window, both on the suburb tag the warm invalidates
 * immediately before refilling — on the public tag, any
 * off-day edit or finalize invalidation marked the entries
 * stale with no render able to refill them, the exact failure
 * the suburb families split tags to escape. A render that
 * finds an entry missing or aged serves its last-good forms
 * (the memo, then warmed fallback-day entries) or no count;
 * it never starts the gather. A degraded or partial warm
 * gather throws out of the fill, so it is never the value the
 * cache stores, and the wrapper negative-caches the failure
 * so renders do not re-ask at full price.
 *
 * Tonight is split onto its own entry and the 1h warmed window
 * (RED-810 M4): its total is date-windowed within the day
 * (minutesNow/dropEnded at fill time), so on the cadence window
 * a morning fill counted tonight events that end before
 * evening, contradicting the page's own 1h list. The split does
 * NOT bump the shared key: non-tonight entries were filled
 * under the same cadence window they are read under, so
 * topic-total-v16 (main's rescue bump) stays;
 * tonight alone gets the topic-total-tonight-v15 key. Tonight
 * has no fallback day — yesterday's tonight is a different
 * night — so on the off day, before any warm has filled
 * today's entry, tonight's topic total is no count at all; the
 * tonight page's own total comes from its landing gather, not
 * from here.
 */
async function fillTopicTotal(cityName: string, topicKey: string): Promise<TopicTotalPayload> {
  // The warm is the only filler (see RenderFillRefusedError): a
  // render that reaches this fill — a stale or missing cache
  // entry — is refused before any statement is issued.
  if (!inTotalsWarmContext()) throw new RenderFillRefusedError(cityName, 'topic total fill')
  const city = CITIES.find((c) => c.name === cityName)
  const topic = TOPICS.find((t) => t.key === topicKey)
  if (!city || !topic) return { total: 0, local: 0, computedAt: Date.now() }
  const gathered = await gatherTopicTotal(city, topic)
  if (gathered.degraded || gathered.partial) throw new DegradedTopicTotal(gathered.total, gathered.local)
  return { total: gathered.total, local: gathered.local, computedAt: Date.now() }
}

const cachedTopicTotal = unstable_cache(
  async (cityName: string, topicKey: string, _today: string): Promise<TopicTotalPayload> =>
    fillTopicTotal(cityName, topicKey),
  ['topic-total-v16'],
  { revalidate: CADENCE_READ_REVALIDATE_SECONDS, tags: [SUBURB_EVENT_TAG] },
)

const cachedTonightTotal = unstable_cache(
  async (cityName: string, _today: string): Promise<TopicTotalPayload> =>
    fillTopicTotal(cityName, 'tonight'),
  ['topic-total-tonight-v15'],
  { revalidate: WARMED_READ_REVALIDATE_SECONDS, tags: [SUBURB_EVENT_TAG] },
)

/**
 * Shaped listing total for one city/topic page: the same total
 * the page itself prints, gathered by landingEvents plus the
 * page's own local arm — computed only inside the totals warm.
 * A render serves, in order: this process's memo while it is
 * fresh (ten minutes from computation), the warmed entry for
 * the city's today while its computation is inside the
 * cadence bound, the memo age-judged at that bound, then the
 * warmed fallback-day entries (today-1, then today-2 for the
 * burst-morning hours; suburbFallbackDayKeys) — or 0, no count,
 * which every consumer already suppresses or gates on. Past
 * the render deadline, or inside the negative-cache window a
 * previous no-answer started, the memo-or-zero answer is
 * served without even the cache lookups: the request path
 * never waits on a totals fill, because no fill can start
 * there. The city saturation mark is deliberately not a gate
 * here: the fill refuses before any statement, so a cache
 * lookup cannot add database load, and gating on the mark
 * would drop counts a warmed entry could have served for the
 * whole cooldown. The warm is exempt from every gate — it is
 * the designated filler — and its degraded fills serve the
 * same last-good forms to the warm's own caller, never the
 * memo: a degraded number is not the guide's total, and
 * caching it would print it as the exact count long past the
 * saturation that produced it.
 */
export interface TopicTotalRead {
  n: number
  computedAt: number | null
  fresh: boolean
  covered: boolean
}

async function topicTotalRead(city: CityDef, topic: TopicDef, since: number = Date.now()): Promise<TopicTotalRead> {
  const k = `${city.name}|${topic.key}`
  const today = cityToday(city)
  const tonight = topic.key === 'tonight'
  const warm = inTotalsWarmContext()
  const bustAt = warm
    ? await moderationBustAt().catch(() => 0)
    : await moderationBustAtWithinDeadline()
  const hit = totalsCache.get(k)
  const memoValue = (): number | null => {
    const memo = totalsCache.get(k)
    if (!memo || !payloadUsableAfterBust(memo.at, bustAt)) return null
    return topicTotalMemoValue(memo, Date.now(), tonight, today)
  }
  if (hit && Date.now() - hit.at < 10 * 60_000 && (!tonight || hit.day === today) && payloadUsableAfterBust(hit.at, bustAt)) {
    return { n: hit.n, computedAt: hit.at, fresh: hit.at >= since, covered: true }
  }
  const deadline = renderDeadlineAt()
  if (!warm && ((deadline !== null && Date.now() >= deadline) || negativeFillCoolingDown(k, Date.now()))) {
    const memo = memoValue()
    return { n: memo ?? 0, computedAt: memo !== null ? hit?.at ?? null : null, fresh: false, covered: memo !== null }
  }
  // Serve a payload that is still usable, memoising it stamped
  // with its computation time — a legacy payload at its day
  // key's start in the city zone, never at read time, which
  // would restamp its age on every render (payloadComputedAt).
  const serve = (payload: TopicTotalPayload, day: string): TopicTotalRead | null => {
    const computedAt = payloadComputedAt(payload.computedAt, day, city.tz)
    if (!cadencePayloadUsable(payload.computedAt, Date.now(), day, city.tz)) return null
    if (!payloadUsableAfterBust(computedAt, bustAt)) return null
    const n = payload.total + payload.local
    totalsCache.set(k, { at: computedAt, n, day })
    clearNegativeFill(k)
    return { n, computedAt, fresh: computedAt >= since, covered: true }
  }
  // The last-good forms, or null when this process and the
  // warmed fallback entries hold nothing usable — which starts
  // the negative-cache window, so the next renders serve
  // memo-or-zero instead of re-walking the fallback lookups.
  // Each fallback lookup checks the render deadline before it
  // starts, so the loop cannot walk past the page bound.
  const fallback = async (): Promise<TopicTotalRead | null> => {
    const memo = memoValue()
    if (memo !== null) return { n: memo, computedAt: totalsCache.get(k)?.at ?? null, fresh: false, covered: true }
    if (!tonight) {
      const candidates: { payload: TopicTotalPayload | null; dayKey: string }[] = []
      for (const dayKey of suburbFallbackDayKeys(today)) {
        if (!warm && renderWalkShouldStop()) break
        candidates.push({ payload: await cachedTopicTotal(city.name, topic.key, dayKey).catch(() => null), dayKey })
      }
      const picked = pickCadenceFallback(candidates, Date.now(), city.tz)
      if (picked) {
        const served = serve(picked.payload, picked.dayKey)
        if (served) return { ...served, fresh: false }
      }
    }
    noteNegativeFill(k, Date.now())
    return null
  }
  try {
    // The key carries the city's today, like the sibling warmed
    // reads: the totals are date-windowed (tonight's window most
    // sharply), so yesterday's entry must not be the one a render
    // just past midnight is served from the shared cache as
    // today's — fallback days are asked for explicitly, below.
    const filled = await runWithLocalArmTracking(() =>
      tonight
        ? cachedTonightTotal(city.name, today)
        : cachedTopicTotal(city.name, topic.key, today))
    const served = serve(filled, today)
    if (served) return served
    // The stored computation is past the cadence bound (a missed
    // burst) or predates a moderation bust: it is no answer,
    // exactly as a missing entry is.
    return (await fallback()) ?? { n: 0, computedAt: null, fresh: false, covered: false }
  } catch (err) {
    if (err instanceof RenderFillRefusedError) {
      // Not the warm: the entry was stale or missing and the
      // fill refused to gather from a render. Serve the
      // last-good forms, or no count.
      return (await fallback()) ?? { n: 0, computedAt: null, fresh: false, covered: false }
    }
    if (!(err instanceof DegradedTopicTotal)) throw err
    // A degraded warm gather: serve the last-good forms where
    // they exist; only with none does the computing caller get
    // the degraded number itself, unmemoised, as it always has.
    // The fallback's negative entry keeps renders from
    // re-asking while the database drains.
    const kept = await fallback()
    if (kept) return kept
    return { n: err.total + err.local, computedAt: null, fresh: false, covered: false }
  }
}

export const topicTotal = cache(async function topicTotal(city: CityDef, topic: TopicDef): Promise<number> {
  return (await topicTotalRead(city, topic)).n
})

export interface WarmTopicCoverage {
  fresh: number
  covered: number
  total: number
  failed: string[]
}

/**
 * Fill one city's topic totals, two topics at a time, each
 * worker checking the source budget before its next topic so
 * an abandoned warm worker stops starting gathers. Coverage
 * is per topic (fresh / covered / failed keys), not a bare
 * record of numbers a degraded gather could also produce.
 */
export async function warmTopicTotals(city: CityDef, since: number = Date.now()): Promise<WarmTopicCoverage> {
  const coverage: WarmTopicCoverage = { fresh: 0, covered: 0, total: TOPICS.length, failed: [] }
  const started = new Set<string>()
  await runBoundedWorkers(TOPICS, warmWorkerShouldStop, async (t) => {
    started.add(t.key)
    const read = await topicTotalRead(city, t, since)
    if (read.fresh && read.covered) coverage.fresh++
    if (read.covered) coverage.covered++
    else coverage.failed.push(t.key)
  })
  for (const t of TOPICS) if (!started.has(t.key)) coverage.failed.push(t.key)
  return coverage
}

/**
 * Listing counts for every topic in a city, two topics at a
 * time. The only callers are the totals warm (where each count
 * is a full-city gather fill) and the admin SEO report; firing
 * every topic at once put a dozen full scans per city on the
 * shared pool beside the other warm city — the concurrency
 * the warm's city walk exists to avoid. Two at a time, the
 * cityEventCounts walk's shape, bounds the warm to four
 * gathers across its two cities. Workers check the warm
 * budget / render deadline before each next topic.
 */
export async function topicTotals(city: CityDef): Promise<Record<TopicKey, number>> {
  const out = {} as Record<TopicKey, number>
  await runBoundedWorkers(TOPICS, renderWalkShouldStop, async (t) => {
    out[t.key] = await topicTotal(city, t)
  })
  return out
}

/**
 * Upcoming shaped listing counts per city, for the "other cities" links.
 * Each city's number is its own events guide's total, via topicTotal:
 * landingEvents with the events topic already reads the region board's
 * member cities — Newcastle counts towards Sydney — and shapes the set
 * the way the guide list does, so the gate that shows a link can never
 * be passed on rows the destination page would drop or collapse. The
 * fill behind topicTotal is warm-only now, so this walk is nine
 * memo/cache reads with last-good fallbacks, never nine gathers in
 * the request path; two cities at a time remains the walk's shape so
 * a cold process's fallback lookups stay bounded beside the page's
 * own gather. Workers check the render deadline before each
 * next city.
 */
export const cityEventCounts = cache(async function cityEventCounts(): Promise<Record<string, number>> {
  const eventsTopic = TOPICS.find((t) => t.key === 'events')!
  const out: Record<string, number> = {}
  await runBoundedWorkers(CITIES, renderWalkShouldStop, async (city) => {
    out[city.name] = await topicTotal(city, eventsTopic)
  })
  return out
})


const suburbMemo = new Map<string, { at: number; rows: SuburbCount[] }>()

/**
 * The last good suburbs this process computed, age-judged with
 * the same 50-hour bound the totals read applies
 * (SUBURB_TOTALS_MEMO_MAX_AGE_MS): an entry older than that is no
 * answer at all, so a run of failed warms cannot keep an old
 * computation printing as current — the degraded empty list is
 * served instead, exactly as the totals read drops its counts.
 */
function suburbMemoRows(key: string, now: number, bustAt = 0): SuburbCount[] {
  const memo = suburbMemo.get(key)
  if (!memo || now - memo.at > SUBURB_TOTALS_MEMO_MAX_AGE_MS) return []
  if (!payloadUsableAfterBust(memo.at, bustAt)) return []
  return memo.rows
}

/** Suburbs in a city with enough upcoming listings to merit their own page. */
export const citySuburbs = cache(async function citySuburbs(city: CityDef, min = 3): Promise<SuburbCount[]> {
  const today = cityToday(city)
  // The memo is keyed by city, not city|today: under the 48-hour
  // cadence the off day's today-key is never filled, and the last
  // good list is a fallback day's computation, age-judged at 50 hours.
  const key = `${city.name}|${min}`
  const cooldownKey = `suburbs|${city.name}|${today}|${min}`
  // Past the render deadline, or inside the post-saturation cooldown,
  // the read serves the last counts this process computed instead of
  // starting (or joining) another fill: the memo is the same answer
  // the saturation catch below returns, without the raced statement
  // the attempt would have added to the pool. The totals warm is
  // exempt, as it is for the totals read: it is this cache's only
  // filler now, so no gate may suppress it — and a render that
  // passes every gate still cannot fill, because the fill itself
  // refuses outside the warm (RenderFillRefusedError, caught below).
  const warm = inTotalsWarmContext()
  const bustAt = warm ? await moderationBustAt().catch(() => 0) : await moderationBustAtWithinDeadline()
  const deadline = renderDeadlineAt()
  if (!warm && ((deadline !== null && Date.now() >= deadline) || fillCoolingDown(cooldownKey, Date.now()) || cityCoolingDown(city.name, Date.now()))) {
    return suburbMemoRows(key, Date.now(), bustAt)
  }
  try {
    const payload = await cachedSuburbs(city.name, today, min)
    if (!payloadUsableAfterBust(payload.computedAt, bustAt)) return suburbMemoRows(key, Date.now(), bustAt)
    // Memo stamped from computation time, never render time:
    // stamping reads made the 50-hour bound measure render
    // recency, so it could never fire while the site had
    // traffic (the totals memo's rule, now the lists' too).
    suburbMemo.set(key, { at: payload.computedAt, rows: payload.rows })
    clearFillCooldown(cooldownKey)
    return suburbListRows(payload, Date.now())
  } catch (err) {
    if (err instanceof RenderFillRefusedError) {
      // Not the warm: the entry was stale or missing and the fill
      // refused to scan from a render. Serve the last good counts
      // — this process's memo, else the warmed fallback entries
      // (today-1, then today-2: bursts fill Sydney dates two
      // apart, so on a burst morning before the warm the last
      // good entry is today-2, still inside the 50-hour bound) —
      // age-judged by computation time, or none, the same
      // degraded form the saturation catch below serves.
      const memo = suburbMemoRows(key, Date.now(), bustAt)
      if (memo.length) return memo
      const candidates: (SuburbListPayload | null)[] = []
      for (const dayKey of suburbFallbackDayKeys(today)) {
        if (!warm && renderWalkShouldStop()) break
        candidates.push(await cachedSuburbs(city.name, dayKey, min).catch(() => null))
      }
      const picked = pickSuburbFallback(candidates, Date.now())
      if (!picked || !payloadUsableAfterBust(picked.computedAt, bustAt)) return []
      suburbMemo.set(key, { at: picked.computedAt, rows: picked.rows })
      return picked.rows
    }
    if (err instanceof SuburbScanTruncatedError) {
      console.error('city suburbs skipped, scan truncated', city.name)
      return suburbMemoRows(key, Date.now(), bustAt)
    }
    if (!isDbSaturation(err)) throw err
    noteFillSaturation(cooldownKey, Date.now())
    noteCitySaturation(city.name, Date.now())
    console.error('city suburbs skipped, database saturated', city.name, err instanceof Error ? err.message : err)
    return suburbMemoRows(key, Date.now(), bustAt)
  }
})

export type SuburbGuideTotal = { name: string; slug: string; count: number }

/**
 * Per-suburb totals as the suburb pages themselves print them: the
 * shaped event count (the shared core suburbCountsFromRows counts —
 * the same drops and showing collapse the page's list applies) plus
 * the page's local arm (the organiser-submitted listings landingLocal
 * surfaces for the suburb, minus any whose title a shaped event on
 * that page already carries — landingData's own filter). The guide
 * pages' suburb navigation used to print the guide model's inventory
 * totals instead: one count per stored row, no showing collapse and
 * no other-town drop, so the nav and the page disagreed (Newtown was
 * labelled 301 beside a page printing 281). The nav now reads this
 * construction; which suburbs are linked is unchanged.
 */
export function suburbGuideTotalsFromRows(eventRows: SuburbCountRow[], local: LandingLocal[], city: CityDef, min = 1): SuburbGuideTotal[] {
  const shaped = shapeLandingRows(eventRows, city)
  const counts = new Map<string, { name: string; count: number }>()
  const titles = new Map<string, Set<string>>()
  const bump = (slug: string, name: string) => {
    const cur = counts.get(slug)
    counts.set(slug, { name: cur?.name ?? name, count: (cur?.count ?? 0) + 1 })
  }
  for (const r of shaped) {
    if (!isLandingSuburb(r.suburb, city)) continue
    const slug = slugify(r.suburb!)
    bump(slug, r.suburb!)
    const set = titles.get(slug) ?? new Set<string>()
    set.add(normTitle(r.title ?? ''))
    titles.set(slug, set)
  }
  for (const l of local) {
    if (!isLandingSuburb(l.suburb, city)) continue
    // The local arm takes the same other-town drop as the event arm:
    // a Launceston market must not print a suburb total on a Hobart page.
    if (namesAnotherTown(city.name, { suburb: l.suburb, venueAddress: l.address })) continue
    const slug = slugify(l.suburb)
    if (titles.get(slug)?.has(normTitle(l.title))) continue
    bump(slug, l.suburb)
  }
  return [...counts].filter(([, v]) => v.count >= min).sort((a, b) => b[1].count - a[1].count).map(([slug, v]) => ({ name: v.name, slug, count: v.count }))
}

/**
 * The suburb totals scan's per-chunk statement budget. On the render
 * path a chunk gets 8s, like every other guide read: a render may not
 * wait longer. The budget is a Promise.race, not a cancellation (see
 * withStatementTimeout): a chunk that loses it keeps running in the
 * database, and one lost chunk discards the whole fill. Under the
 * saturation of 2026-11-28 the render-triggered fill could not
 * complete at all — every revalidation of the Sydney entry failed
 * from ~20:43 on — so the fill now also runs from the ingest
 * finalize warm (lib/refresh.ts), where a longer budget applies.
 */
export const TOTALS_SCAN_STATEMENT_TIMEOUT_MS = 8_000

/**
 * The totals scan's statement budget inside the finalize warm, where
 * the caller is an hourly cron invocation rather than a render:
 * waiting is affordable there and the SQL is running anyway, so a
 * chunk gets 25s to actually finish — roughly triple a busy chunk's
 * time under the render budget, and still short enough that one
 * doomed chunk cannot eat a city's whole warm budget on its own.
 */
export const TOTALS_WARM_STATEMENT_TIMEOUT_MS = 25_000

/**
 * The warm context: the statement budget plus the shared suburb
 * scan memo. Phase one (suburb totals) and phase two (suburb
 * lists) of the totals warm run the byte-identical event scan —
 * same where, select and order — and differ only in grouping, so
 * inside one warm invocation the second phase reuses the first
 * phase's rows instead of re-reading the whole city set from the
 * database. The memo lives and dies with the warm context: no
 * render can reach it (both fills refuse outside the warm), and
 * the next hour's warm scans fresh, so freshness is unchanged.
 * Sharing the row objects is safe because the grouping path never
 * mutates them: shapeLandingRows maps every row through
 * stripCommunityGateFields (a spread) before redact/collapse read
 * it, and collapseShowings builds new arrays/spreads rather than
 * writing into its inputs (pinned by the equivalence test).
 */
interface TotalsWarmContext {
  statementTimeoutMs: number
  suburbScans: Map<string, Promise<{ rows: SuburbCountRow[]; truncated: boolean }>>
}

const totalsScanBudget = new AsyncLocalStorage<TotalsWarmContext>()

/** The statement budget the totals scan runs under in this context: the warm's inside runWithTotalsScanBudget, the render path's everywhere else. */
export function totalsScanStatementTimeoutMs(): number {
  return totalsScanBudget.getStore()?.statementTimeoutMs ?? TOTALS_SCAN_STATEMENT_TIMEOUT_MS
}

/**
 * One suburb scan per city|today inside a warm invocation, shared
 * by the totals and lists fills. A failed or truncated scan is
 * evicted, never memoised: the later phase keeps its old chance
 * to retry the statement and succeed where the first phase could
 * not. Outside a warm context there is no memo and `load` runs
 * directly (the fills refuse renders before reaching here).
 */
export function sharedSuburbScan(
  cityName: string,
  today: string,
  load: () => Promise<{ rows: SuburbCountRow[]; truncated: boolean }>,
): Promise<{ rows: SuburbCountRow[]; truncated: boolean }> {
  const memo = totalsScanBudget.getStore()?.suburbScans
  if (!memo) return load()
  const key = `${cityName}|${today}`
  const hit = memo.get(key)
  if (hit) return hit
  const run: Promise<{ rows: SuburbCountRow[]; truncated: boolean }> = load().then(
    (result) => {
      if (result.truncated && memo.get(key) === run) memo.delete(key)
      return result
    },
    (err) => {
      if (memo.get(key) === run) memo.delete(key)
      throw err
    },
  )
  memo.set(key, run)
  return run
}

/** The one suburb event scan both warm phases group: identical where/select/order for totals and lists. */
function suburbScanRows(city: CityDef, today: string): Promise<{ rows: SuburbCountRow[]; truncated: boolean }> {
  return sharedSuburbScan(city.name, today, () => scanTotalsInOneStatement((take) => withServerStatementTimeout(totalsScanStatementTimeoutMs(), (tx) => tx.event.findMany({
    where: { city: { in: boardCitiesFor(city.name) }, duplicateOfId: null, date: { gte: day(today), lte: day(addDaysKey(today, 120)) }, suburb: { not: null }, AND: [...PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE] },
    select: suburbCountSelect,
    orderBy: [{ date: 'asc' }, { time: 'asc' }, { id: 'asc' }],
    take,
  }))))
}

/**
 * Run `fn` with the totals scan's statement budget set to
 * `statementTimeoutMs`. Only the finalize warm calls this, with
 * TOTALS_WARM_STATEMENT_TIMEOUT_MS; every other caller of the totals
 * read — the guide renders — runs at the default, unchanged.
 */
export function runWithTotalsScanBudget<T>(statementTimeoutMs: number, fn: () => Promise<T>): Promise<T> {
  return totalsScanBudget.run({ statementTimeoutMs, suburbScans: new Map() }, fn)
}

/**
 * Whether this call runs inside the finalize warm's budget context.
 * Only the warm wraps its totals read that way, so this is the
 * marker that tells a warm fill from a render fill: the render-path
 * saturation cooldown (FILL_SATURATION_COOLDOWN_MS) never suppresses
 * the warm — refilling the cache the renders serve is its whole job,
 * at its own longer budget — and a warm failure never starts the
 * totals read's own cooldown, so the warm can never suppress itself.
 * A warm failure DOES mark the city (noteCitySaturation): renders
 * then serve their fail-safes for the window instead of starting
 * second scans alongside the warm's retries.
 */
export function inTotalsWarmContext(): boolean {
  return totalsScanBudget.getStore() !== undefined
}

async function queryCitySuburbTotals(city: CityDef, today: string): Promise<SuburbGuideTotal[]> {
  // The warm is the only filler (see RenderFillRefusedError): a
  // render that reaches this fill — a stale or missing cache
  // entry — is refused before any statement is issued.
  if (!inTotalsWarmContext()) throw new RenderFillRefusedError(city.name)
  // Shared with the lists fill (suburbScanRows): whichever phase
  // runs first pays the one statement, the other groups its rows.
  const { rows, truncated } = await suburbScanRows(city, today)
  if (truncated) throw new SuburbScanTruncatedError(city.name)
  // The suburb pages' local arm, read city-wide in one query: the same
  // where landingLocal applies for a suburb page (approved, organiser-
  // submitted, unexpired) and the same row pipeline, grouped by suburb
  // afterwards. The take is the whole city's organiser listings, not a
  // page's 400: grouping needs every suburb's rows. (A single suburb
  // past 400 organiser listings would make its page the smaller number
  // — landingLocal's per-suburb cap — which no suburb is near.)
  // Saturation is NOT caught here: a partial local read would
  // understate suburbs silently, so a failed local read fails the
  // whole totals read (citySuburbTotals' fail-safe) instead — raised
  // as the same fail-safe signal a truncated event scan raises, so it
  // reaches that fail-safe rather than escaping as the render's error.
  const localRows = await withServerStatementTimeout(totalsScanStatementTimeoutMs(), (tx) => tx.localListing.findMany({
    where: { city: { in: boardCitiesFor(city.name) }, status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() }, ...HELD_BACK_TITLE_NOT, sourceName: null },
    select: localSelect,
    take: 4001,
  })).catch((err) => {
    console.error('city suburb totals local read failed', city.name, err instanceof Error ? err.message : err)
    throw new SuburbScanTruncatedError(city.name)
  })
  if (localRows.length > 4000) {
    // Truncated local arm: partial totals must not store, the
    // same fail-safe a truncated event scan takes.
    console.error('[seo] suburb totals local arm truncated at 4000 rows', city.name)
    throw new SuburbScanTruncatedError(city.name)
  }
  const local = presentLocalListings(localRows, city.name, today, addDaysKey(today, 60))
  return suburbGuideTotalsFromRows(rows, local, city, 1)
}

/**
 * What the totals data cache holds: the totals and the time they
 * were computed. The cache serves its last successful fill while
 * revalidations fail in the background (invisible to this layer), so
 * the fill's age has to travel with it: without computedAt, a stale
 * fill is indistinguishable from a fresh read — on the evening of
 * 2026-11-28 the Sydney entry served a ~20:43 computation as current
 * for over an hour while every revalidation timed out. The cache key
 * is versioned because the payload shape changed and the family
 * moved to its own tag (SUBURB_EVENT_TAG, v14): the data cache
 * persists across deployments, so old fills must never be read
 * as current payloads.
 */
export interface SuburbTotalsPayload { totals: SuburbGuideTotal[]; computedAt: number }

const cachedSuburbTotals = unstable_cache(
  async (cityName: string, today: string): Promise<SuburbTotalsPayload> => {
    const city = CITIES.find((c) => c.name === cityName)
    if (!city) return { totals: [], computedAt: Date.now() }
    const totals = await queryCitySuburbTotals(city, today)
    return { totals, computedAt: Date.now() }
  },
  ['city-suburb-totals-v17'],
  { revalidate: SUBURB_READ_REVALIDATE_SECONDS, tags: [SUBURB_EVENT_TAG] },
)

const suburbTotalsMemo = new Map<string, { at: number; totals: SuburbGuideTotal[] }>()

/**
 * How long a failed totals read may serve the last good totals
 * for: the 48-hour ingest cadence plus grace (lib/refresh-cadence),
 * so suburb counts survive the off day instead of vanishing, and
 * still drop rather than print as current once a burst is missed.
 */
export const SUBURB_TOTALS_MEMO_MAX_AGE_MS = 50 * 60 * 60 * 1000

export interface CitySuburbTotals { ok: boolean; totals: SuburbGuideTotal[] }

/**
 * What a failed totals read serves: the last good totals, stamped
 * with the time they were computed, while that is inside the
 * 50-hour cadence bound
 * ago — attached but marked `ok: false`, so no caller mistakes them
 * for a fresh read. Older than that, or never computed: no totals
 * at all, and callers print no count rather than a stale or foreign
 * number.
 */
export function suburbTotalsFallback(kept: { at: number; totals: SuburbGuideTotal[] } | undefined, now: number): CitySuburbTotals {
  if (kept && now - kept.at <= SUBURB_TOTALS_MEMO_MAX_AGE_MS) return { ok: false, totals: kept.totals }
  return { ok: false, totals: [] }
}

/**
 * What a cached totals payload means for this read, judged by the
 * age of the computation it carries: while the computation is under
 * an hour old the payload IS the read — freshly computed, or the
 * last good fill still inside its bound. Past an hour it is no
 * answer at all: the read is treated as failed and falls back on
 * the payload's own vintage, which is past the bound, so the
 * totals drop and callers print no count. Judging every return —
 * cache hits included — is what stops a stale fill whose
 * revalidations keep failing from being served as `ok: true`
 * indefinitely.
 */
export function suburbTotalsResult(payload: SuburbTotalsPayload, now: number): CitySuburbTotals {
  if (now - payload.computedAt <= SUBURB_TOTALS_MEMO_MAX_AGE_MS) return { ok: true, totals: payload.totals }
  return suburbTotalsFallback({ at: payload.computedAt, totals: payload.totals }, now)
}

/**
 * The warmed day-keys a refused render falls back to, newest
 * first. Bursts fill city dates two apart (the warm runs at
 * 07:02 Sydney on burst mornings), so the last good entry is
 * today-1 on the off day but today-2 in the hours before the
 * warm on a burst day — asking only for today-1 returned empty
 * lists and no counts for ~7 hours every second day in a cold
 * process. Both are age-judged by computedAt at 50 hours, so
 * the wider ask never serves past the bound.
 */
export function suburbFallbackDayKeys(today: string): string[] {
  return [addDaysKey(today, -1), addDaysKey(today, -2)]
}

/**
 * The first fallback candidate whose computation is inside the
 * 50-hour cadence bound. A missing entry (the fill refused) and
 * a stale computation are both skipped; a fresh-but-empty
 * computation is returned as-is — it is authoritative, and an
 * older entry must not resurrect counts the warm said are gone.
 */
export function pickSuburbFallback<T extends { computedAt: number }>(candidates: readonly (T | null)[], now: number): T | null {
  for (const candidate of candidates) {
    if (candidate && now - candidate.computedAt <= SUBURB_TOTALS_MEMO_MAX_AGE_MS) return candidate
  }
  return null
}

/**
 * What a cached suburb-list payload means for this read, judged
 * by computation age like the totals: inside 50 hours the rows
 * are the read; past it they drop to the degraded empty list
 * rather than print as current through a missed burst.
 */
export function suburbListRows(payload: SuburbListPayload, now: number): SuburbCount[] {
  return now - payload.computedAt <= SUBURB_TOTALS_MEMO_MAX_AGE_MS ? payload.rows : []
}

/**
 * The count to print beside a suburb link, from a totals read: the
 * read's own number — fresh on `ok`, last good on a failed read that
 * still holds totals — or null, print no count at all. A suburb missing
 * from a fresh read counts 0 (that read is authoritative); missing
 * from last-good totals it gets no count, because last good may
 * predate the suburb. No other construction's number is ever
 * substituted: the guide model's inventory totals count stored rows
 * without the pages' showing collapse, so they disagree with the
 * suburb pages by design.
 */
export function suburbLinkCount(result: CitySuburbTotals, slug: string): number | null {
  const hit = result.totals.find((t) => t.slug === slug)
  return result.ok ? hit?.count ?? 0 : hit?.count ?? null
}

/**
 * The suburb totals the guide navigation prints. `ok: false` means
 * the read failed (a truncated scan, a saturated database, or a
 * failed local read) or the newest computation the cache holds is
 * past the 50-hour cadence bound: totals then holds the last good
 * counts inside that bound from their computation, and is empty when
 * it holds none — callers print the attached counts, or no count,
 * never a partial total or another construction's number as a
 * page's count. The memo is stamped with the payload's computation
 * time, never the time of this read: stamping reads made the memo
 * measure render recency, so the age bound could never fire while
 * the site had traffic.
 */
export const citySuburbTotals = cache(async function citySuburbTotals(city: CityDef): Promise<CitySuburbTotals> {
  const today = cityToday(city)
  // The memo is keyed by city, not city|today: under the 48-hour
  // cadence the off day's today-key is never filled, and the last
  // good totals are a fallback day's computation, age-judged at 50 hours.
  const key = city.name
  const cooldownKey = `totals|${city.name}|${today}`
  // A render inside the post-saturation cooldown (this read's own,
  // or the city mark any fill's saturation failure sets), or past
  // the render deadline, serves the fail-safe below without
  // starting another fill. The finalize warm is exempt
  // (inTotalsWarmContext): it is the designated filler, running at
  // its own budget — no cooldown ever suppresses it, and its
  // failures never start this read's own cooldown, though they do
  // mark the city for renders (see the catch below). A render that
  // passes every gate still cannot fill: the fill itself refuses
  // outside the warm (RenderFillRefusedError), so a stale or
  // missing entry serves the fail-safe rather than starting the
  // scan — the gates above now only save the cache lookup.
  const warm = inTotalsWarmContext()
  const bustAt = warm ? await moderationBustAt().catch(() => 0) : await moderationBustAtWithinDeadline()
  const keptFallback = () => {
    const memo = suburbTotalsMemo.get(key)
    return suburbTotalsFallback(memo && payloadUsableAfterBust(memo.at, bustAt) ? memo : undefined, Date.now())
  }
  const deadline = renderDeadlineAt()
  if (!warm && ((deadline !== null && Date.now() >= deadline) || fillCoolingDown(cooldownKey, Date.now()) || cityCoolingDown(city.name, Date.now()))) {
    return keptFallback()
  }
  try {
    const payload = await cachedSuburbTotals(city.name, today)
    if (!payloadUsableAfterBust(payload.computedAt, bustAt)) return keptFallback()
    suburbTotalsMemo.set(key, { at: payload.computedAt, totals: payload.totals })
    clearFillCooldown(cooldownKey)
    return suburbTotalsResult(payload, Date.now())
  } catch (err) {
    if (err instanceof RenderFillRefusedError) {
      // Not the warm: the entry was stale or missing and the fill
      // refused to scan from a render. Serve the last good totals
      // inside their 50-hour bound — this process's memo, else
      // the warmed fallback payloads (today-1, then today-2 for
      // the burst-morning hours; suburbFallbackDayKeys), marked not ok
      // either way — or none, exactly what a saturated read
      // serves, so no surface changes.
      const kept = keptFallback()
      if (kept.totals.length) return kept
      const candidates: (SuburbTotalsPayload | null)[] = []
      for (const dayKey of suburbFallbackDayKeys(today)) {
        if (!warm && renderWalkShouldStop()) break
        candidates.push(await cachedSuburbTotals(city.name, dayKey).catch(() => null))
      }
      const picked = pickSuburbFallback(candidates, Date.now())
      if (picked && payloadUsableAfterBust(picked.computedAt, bustAt)) {
        suburbTotalsMemo.set(key, { at: picked.computedAt, totals: picked.totals })
        return suburbTotalsFallback({ at: picked.computedAt, totals: picked.totals }, Date.now())
      }
      return kept
    }
    if (err instanceof SuburbScanTruncatedError) {
      console.error('city suburb totals skipped, scan truncated', city.name)
    } else if (isDbSaturation(err)) {
      if (!warm) noteFillSaturation(cooldownKey, Date.now())
      // Every saturation failure marks the city, the warm's included:
      // renders then serve their fail-safes for the window instead of
      // starting second scans alongside the warm's own work. The mark
      // never gates the warm itself (the gate above is !warm), so the
      // designated filler is never suppressed by its own signal.
      noteCitySaturation(city.name, Date.now())
      console.error('city suburb totals skipped, database saturated', city.name, err instanceof Error ? err.message : err)
    } else {
      throw err
    }
    return keptFallback()
  }
})

/** The event's own photo (largest image-asset variant, else the stored image URL), or null when the event has no photo and share surfaces fall back to holding art. */
export function eventPhotoUrl(ev: { imageUrl?: string | null; imageAsset?: { variants?: unknown; status?: string; sourceUrl?: string | null } | null }, origin: string): string | null {
  // No picture, no derivative: an asset whose imageUrl was redacted
  // or never existed must not surface through its variants (JSON-LD
  // / share image included) — the board's rule, at this reader too.
  if (!ev.imageUrl?.trim()) return null
  const bound = !!ev.imageAsset?.sourceUrl?.trim() && ev.imageAsset.sourceUrl.trim() === ev.imageUrl.trim()
  const m = bound ? ev.imageAsset?.variants as VariantManifest | null | undefined : null
  const w = m?.sizes?.hero?.at(-1) ?? m?.sizes?.featured?.at(-1)
  if (m && w) {
    const url = variantUrl(m, m.sizes.hero?.length ? 'hero' : 'featured', w, 'webp')
    return url.startsWith('http') ? url : `${origin}${url}`
  }
  if (/^https?:\/\//.test(ev.imageUrl.trim())) return ev.imageUrl.trim()
  return null
}

export function eventImageUrl(ev: { imageUrl?: string | null; category?: string | null; subTags?: string[] | null; imageAsset?: { variants?: unknown; status?: string; sourceUrl?: string | null } | null }, origin: string): string {
  return eventPhotoUrl(ev, origin) ?? placeholderAbsolute(ev.category, 'og', origin, ev.subTags)
}

const STATUS_SCHEMA: Record<string, string> = {
  CANCELLED: 'https://schema.org/EventCancelled',
  POSTPONED: 'https://schema.org/EventPostponed',
  RESCHEDULED: 'https://schema.org/EventRescheduled',
}

const iso = (dateKey: string, time: string | null | undefined, tz: string) =>
  time && /^\d{2}:\d{2}/.test(time) ? `${dateKey}T${time.slice(0, 5)}:00${tzOffset(tz, dateKey)}` : dateKey

type JsonLdEvent = {
  id: string; title: string; description?: string | null; date: Date; endDate: Date | null; time: string | null; endTime: string | null
  venueName: string; venueAddress: string | null; suburb: string | null; city: string; latitude: number | null; longitude: number | null
  isOnline?: boolean | null
  isFree: boolean; priceMin: number | null; priceMax: number | null; ticketUrl: string | null; status: string
  organiserName: string | null; organiserUrl: string | null; imageUrl: string | null; imageAsset?: { variants?: unknown; sourceUrl?: string | null } | null
  promoter?: { name: string | null; orgName: string | null } | null
  communityKey?: string | null; locationVisibility?: string | null
  childrenInImage?: boolean | null; imageKidSafe?: boolean | null; communityFlags?: string[] | null
}

/**
 * schema.org Event for a genuine upcoming listing. Only states what the source published:
 * no availability claims, offers only when a price was listed, status only as reported.
 */
export function eventJsonLd(input: JsonLdEvent, origin: string) {
  // Defence in depth at the structured-data boundary: even a caller
  // that forgot the shaping core cannot put a school street address,
  // pin, description street or children picture into JSON-LD.
  const school = isSchoolTreatmentRow(input)
  const ev = redactCommunityPublic(input)
  const city = cityDef(ev.city)
  const startKey = ev.date.toISOString().slice(0, 10)
  let endKey = (ev.endDate ?? ev.date).toISOString().slice(0, 10)
  if (ev.time && ev.endTime && endKey === startKey && ev.endTime.slice(0, 5) < ev.time.slice(0, 5)) {
    endKey = addDaysKey(endKey, 1)
  }
  const image = eventImageUrl(ev, origin)
  const organiser = school ? null : (ev.organiserName || ev.promoter?.orgName || ev.promoter?.name)
  const ld: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name: ev.title,
    url: `${origin}${school ? `/events/listing-${ev.id}` : eventPath(ev)}`,
    startDate: iso(startKey, ev.time, city.tz),
    eventStatus: STATUS_SCHEMA[ev.status] ?? 'https://schema.org/EventScheduled',
    eventAttendanceMode: ev.isOnline ? 'https://schema.org/OnlineEventAttendanceMode' : 'https://schema.org/OfflineEventAttendanceMode',
    location: ev.isOnline
      ? { '@type': 'VirtualLocation', name: ev.venueName }
      : {
          '@type': 'Place',
          name: ev.venueName,
          address: {
            '@type': 'PostalAddress',
            ...(ev.venueAddress ? { streetAddress: ev.venueAddress } : {}),
            addressLocality: ev.suburb && !suburbIsVenueName(ev.suburb, ev.venueName) ? ev.suburb : city.name,
            addressRegion: city.state,
            addressCountry: 'AU',
          },
          ...(ev.latitude != null && ev.longitude != null ? { geo: { '@type': 'GeoCoordinates', latitude: ev.latitude, longitude: ev.longitude } } : {}),
        },
  }
  if (ev.endTime || ev.endDate) ld.endDate = iso(endKey, ev.endTime, city.tz)
  if (ev.description) ld.description = ev.description.slice(0, 500)
  ld.image = [image]
  const organiserSafe = school ? null : safeHttpUrl(ev.organiserUrl)
  const organiserPage = organiserSafe ? stripTrackingParams(organiserSafe) : null
  if (organiser) ld.organizer = { '@type': 'Organization', name: organiser, ...(organiserPage ? { url: organiserPage } : {}) }
  if (ev.isFree) ld.isAccessibleForFree = true
  const ticketSafe = school ? null : safeHttpUrl(ev.ticketUrl)
  const ticketPage = ticketSafe ? stripTrackingParams(ticketSafe) : null
  if (ticketPage && (ev.isFree || ev.priceMin != null)) {
    const lo = ev.isFree ? 0 : ev.priceMin!
    const hi = ev.isFree ? 0 : ev.priceMax ?? lo
    ld.offers = hi !== lo
      ? { '@type': 'AggregateOffer', url: ticketPage, priceCurrency: 'AUD', lowPrice: lo, highPrice: hi }
      : { '@type': 'Offer', url: ticketPage, priceCurrency: 'AUD', price: lo }
  }
  return ld
}

/** Safe JSON for a <script type="application/ld+json"> tag. */
export const jsonLdString = (data: unknown) => JSON.stringify(data).replace(/</g, '\\u003c')

function localTopics(l: { category: string; title: string; description: string }): TopicKey[] {
  if (l.category === 'GARAGE') return ['garage-sales']
  if (l.category === 'WAREHOUSE') return ['warehouse-sales']
  if (l.category === 'MARKET') return matchesPopup(`${l.title} ${l.description}`) ? ['markets', 'pop-up-sales'] : ['markets']
  if (l.category === 'COMMUNITY') return ['community-events']
  return []
}

async function queryGuideRows(city: CityDef, today: string): Promise<InvRow[]> {
  const until = addDaysKey(today, 120)
  const localUntil = addDaysKey(today, 60)
  // Two parallel reads, each in its own single-statement transaction with
  // its own SET LOCAL and its own outer race at the context's budget
  // (the warm's 25s — this fill is warm-only; the 8s render default
  // behind totalsScanStatementTimeoutMs is unreachable). They
  // must not share one transaction: inside a transaction both queries run
  // serially on one connection, so the pair would take
  // t_events + t_locals under the same 8s race instead of
  // max(t_events, t_locals) as parallel reads.
  const [events, locals] = await Promise.all([
    withServerStatementTimeout(totalsScanStatementTimeoutMs(), (tx) => tx.event.findMany({
      where: { city: { in: boardCitiesFor(city.name) }, duplicateOfId: null, date: { gte: day(today), lte: day(until) }, AND: [...PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE] },
      select: {
        id: true, title: true, date: true, endDate: true, time: true, endTime: true, endsAt: true, startsAt: true, venueName: true, venueAddress: true, suburb: true,
        category: true, subTags: true, isFree: true, isLGBTI: true,
        description: true, organiserName: true,
        ...COMMUNITY_REDACTION_SELECT,
        occurrences: { select: { startsAt: true, endsAt: true, timezone: true, allDay: true, status: true }, orderBy: { startsAt: 'asc' } },
      },
    })),
    withServerStatementTimeout(totalsScanStatementTimeoutMs(), (tx) => tx.localListing.findMany({
      where: { city: { in: boardCitiesFor(city.name) }, status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() }, ...HELD_BACK_TITLE_NOT },
      select: { id: true, title: true, description: true, category: true, suburb: true, address: true, startDate: true, endDate: true, startTime: true, endTime: true, recurrence: true, recurUntil: true, sourceName: true },
    })),
  ])
  const eventRows: InvRow[] = []
  const titles = new Set<string>()
  for (const rawRow of events) {
    const raw = redactCommunityPublic(rawRow)
    if (titleHeldBack(raw.title)) continue
    // The same other-town drop the landing shaping core applies
    // (shapeLandingRows): the guide model must not build a suburb guide
    // for a town the landing lists themselves refuse to show — a Hobart
    // guide linking Devonport or Invermay as Hobart suburbs was E2E-28.
    if (addressInOtherState(raw.venueAddress, city) || namesAnotherTown(city.name, raw) || resolveEventEnded({ ...raw, city: city.name }, raw.occurrences) || hiddenFromPublic({ ...raw, city: city.name })) continue
    const shown = presentListing({ ...raw, city: city.name })
    const suburb = raw.suburb?.trim() || null
    titles.add(normTitle(shown.title))
    eventRows.push({
      id: raw.id,
      dates: [raw.date.toISOString().slice(0, 10)],
      time: raw.time,
      endTime: raw.endTime,
      suburb,
      suburbSlug: suburb && isLandingSuburb(suburb, city) ? slugify(suburb) : null,
      source: 'event',
      topics: ACTIVITY_TOPICS.map((t) => t.key).filter((key) => matchesTopic(shown, key)),
      organiserSubmitted: false,
    })
  }
  const localRows: InvRow[] = []
  for (const l of locals) {
    if (addressInOtherState(l.address, city) || namesAnotherTown(city.name, { suburb: l.suburb, venueAddress: l.address }) || titles.has(normTitle(l.title))) continue
    const dates = occurrences(l, today, localUntil)
    if (!dates.length) continue
    const suburb = l.suburb?.trim() || null
    localRows.push({
      id: `local-${l.id}`,
      dates,
      time: l.startTime,
      endTime: l.endTime,
      suburb,
      suburbSlug: suburb && isLandingSuburb(suburb, city) ? slugify(suburb) : null,
      source: 'local',
      topics: localTopics(l),
      organiserSubmitted: !l.sourceName,
    })
  }
  return [...eventRows, ...localRows]
}

/** Next.js refuses to store an unstable_cache value over 2MB. Sydney's raw inventory was 2.3MB, so every guide URL missed. */
export const GUIDE_CACHE_BYTES = 1_500_000

/**
 * What the guide-model data cache holds, with the time it was
 * computed — the topic-total payload's shape, for the same
 * reason: without computedAt a stale fill whose background
 * revalidations keep refusing (renders cannot refill this
 * family any more) is indistinguishable from a fresh read.
 * computedAt is optional only for entries stored before it
 * existed, bounded by their city-day key exactly as the
 * topic-total legacy entries are; the key does not bump, so
 * no city model cold-misses at deploy with no render able to
 * refill it.
 */
type CachedGuide = { decisions: GuideDecision[]; suburbs: { name: string; slug: string; count: number }[]; seasons: SeasonDecision[]; computedAt?: number }

/**
 * The data cache stores this value. Raw inventory rows do not fit. Decisions do.
 * A city with a very wide suburb × activity matrix drops the non-indexed combos
 * so the store still succeeds and the next request does not scan the table again.
 * The computation time rides through every packing: dropping it
 * would make a trimmed model indistinguishable from a fresh one.
 */
export function guideModelForCache(model: CachedGuide): CachedGuide {
  const packed = (decisions: GuideDecision[]): CachedGuide => ({ decisions, suburbs: model.suburbs, seasons: model.seasons, computedAt: model.computedAt })
  const full = packed(model.decisions)
  if (JSON.stringify(full).length <= GUIDE_CACHE_BYTES) return full
  const indexed = model.decisions.filter((d) => d.index || d.reason === 'near-duplicate' || d.kind === 'city-topic' || d.kind === 'suburb')
  const trimmed = packed(indexed)
  if (JSON.stringify(trimmed).length <= GUIDE_CACHE_BYTES) {
    console.warn('[seo] guide model trimmed to indexed guides', { from: model.decisions.length, kept: indexed.length })
    return trimmed
  }
  const primary = model.decisions.filter((d) => d.index || d.kind === 'city-topic')
  console.warn('[seo] guide model trimmed to primary guides', { from: model.decisions.length, kept: primary.length })
  return packed(primary)
}

const cachedGuideModel = unstable_cache(
  async (cityName: string, today: string): Promise<CachedGuide> => {
    // The warm is the only filler (see RenderFillRefusedError):
    // a render that reaches this fill — a stale or missing
    // cache entry — is refused before any statement is issued,
    // and serves the last-good forms loadCityGuideModel holds.
    if (!inTotalsWarmContext()) throw new RenderFillRefusedError(cityName, 'guide model fill')
    const city = CITIES.find((c) => c.name === cityName)
    if (!city) return { decisions: [], suburbs: [], seasons: [], computedAt: Date.now() }
    try {
      const rows = await queryGuideRows(city, today)
      return guideModelForCache({
        decisions: evaluateGuides(city, rows),
        suburbs: suburbDirectory(city, rows),
        seasons: evaluateSeasons(city, rows),
        computedAt: Date.now(),
      })
    } catch (err) {
      if (!isDbSaturation(err)) throw err
      console.warn('[seo] guide model fill skipped, database saturated', cityName, err instanceof Error ? err.message : err)
      // Throwing leaves the stored model alone, so renders keep
      // that copy (age-judged by its computedAt) instead of the
      // cache storing an empty or recycled guide as fresh.
      throw err
    }
  },
  ['guide-model-v20'],
  // Not on the public event tag. Refresh busts that tag while it is still
  // writing, and rebuilding every city model in that window is what timed out.
  // It rides the warm-only suburb tag instead: only the totals
  // warm (immediately before refilling) and a moderation bust
  // expire it, so a held listing's model can actually refill
  // post-bust instead of the epoch rejecting the stored entry
  // until the day key rotates. The window is the cadence one
  // (50h, date-keyed): the
  // totals warm's fourth phase is the only filler, and a render
  // that finds the entry missing or aged serves its last-good
  // forms instead of paying the full-city refill itself — the
  // Sydney model's refill under saturation was one arm of the
  // cold generations that timed out on 1 Jan 2027.
  { revalidate: CADENCE_READ_REVALIDATE_SECONDS, tags: [SUBURB_EVENT_TAG] },
)

export interface CityGuideModel {
  ok: boolean
  decisions: GuideDecision[]
  suburbs: { name: string; slug: string; count: number }[]
  seasons: SeasonDecision[]
}

const modelCache = new Map<string, { at: number; model: CityGuideModel }>()
const modelInflight = new Map<string, Promise<GuideModelRead>>()

/**
 * The last good model this process served, age-judged at the
 * cadence bound — or null, no model, and the caller renders
 * its no-model form rather than decisions a missed burst left
 * behind. The memo is keyed by city, not city|today: under the
 * 48-hour cadence the off day's today-key is never filled, and
 * the last good model is a fallback day's computation.
 */
export function guideModelMemoValue(
  memo: { at: number; model: CityGuideModel } | undefined,
  now: number,
): CityGuideModel | null {
  if (!memo || now - memo.at > SUBURB_TOTALS_MEMO_MAX_AGE_MS) return null
  return memo.model
}

export interface GuideModelRead {
  model: CityGuideModel
  computedAt: number | null
  fresh: boolean
  covered: boolean
}

const NO_MODEL: CityGuideModel = { ok: false, decisions: [], suburbs: [], seasons: [] }

async function loadCityGuideModelRead(city: CityDef, since: number = Date.now()): Promise<GuideModelRead> {
  const today = cityToday(city)
  const key = city.name
  const warm = inTotalsWarmContext()
  const bustAt = warm ? await moderationBustAt().catch(() => 0) : await moderationBustAtWithinDeadline()
  const memoRead = (): GuideModelRead | null => {
    const memo = modelCache.get(key)
    if (!memo || !payloadUsableAfterBust(memo.at, bustAt)) return null
    const model = guideModelMemoValue(memo, Date.now())
    return model ? { model, computedAt: memo.at, fresh: memo.at >= since, covered: true } : null
  }
  const hit = modelCache.get(key)
  if (hit && Date.now() - hit.at < 10 * 60_000 && payloadUsableAfterBust(hit.at, bustAt)) {
    return { model: hit.model, computedAt: hit.at, fresh: hit.at >= since, covered: true }
  }
  const deadline = renderDeadlineAt()
  // Past the render deadline, or inside the negative-cache
  // window a previous no-model answer started, serve the
  // age-judged memo or the no-model form without even the
  // cache lookups: the request path never waits on a model
  // fill, because no fill can start there. The city saturation
  // mark is not a gate, for topicTotal's reason: the fill
  // refuses before any statement, so a lookup adds no database
  // load. The warm is exempt from every gate.
  if (!warm && ((deadline !== null && Date.now() >= deadline) || negativeFillCoolingDown(`model|${key}`, Date.now()))) {
    return memoRead() ?? { model: NO_MODEL, computedAt: null, fresh: false, covered: false }
  }
  // Inflight jobs are keyed by context: a warm load must never
  // join a render job (whose fill refuses and which serves
  // last-good forms — the warm would count that as its fill
  // and store nothing), and a render must never join a warm
  // job and wait on its scan.
  const inflightKey = `${warm ? 'warm' : 'render'}|${key}`
  const pending = modelInflight.get(inflightKey)
  if (pending) return pending
  const job = (async (): Promise<GuideModelRead> => {
    // Serve a payload still usable at the cadence bound and
    // after any moderation bust, memoising it stamped with its
    // computation time — a legacy payload at its day key's
    // start in the city zone, never at read time.
    const serve = (cached: CachedGuide, dayKey: string): GuideModelRead | null => {
      const computedAt = payloadComputedAt(cached.computedAt, dayKey, city.tz)
      if (!cadencePayloadUsable(cached.computedAt, Date.now(), dayKey, city.tz)) return null
      if (!payloadUsableAfterBust(computedAt, bustAt)) return null
      const model: CityGuideModel = { ok: true, decisions: cached.decisions, suburbs: cached.suburbs, seasons: cached.seasons }
      modelCache.set(key, { at: computedAt, model })
      clearNegativeFill(`model|${key}`)
      return { model, computedAt, fresh: computedAt >= since, covered: true }
    }
    // The last-good forms, or null when this process and the
    // warmed fallback entries hold nothing usable — which
    // starts the negative-cache window, so the next renders
    // serve memo-or-nothing instead of re-walking the fallback
    // lookups. A fallback model serves as ok: its decisions
    // are the last computation's, age-judged, exactly as the
    // suburb counts serve their last good totals. Each lookup
    // checks the render deadline before it starts.
    const fallback = async (): Promise<GuideModelRead | null> => {
      const memo = memoRead()
      if (memo) return { ...memo, fresh: false }
      const candidates: { payload: CachedGuide | null; dayKey: string }[] = []
      for (const dayKey of suburbFallbackDayKeys(today)) {
        if (!warm && renderWalkShouldStop()) break
        candidates.push({ payload: await cachedGuideModel(city.name, dayKey).catch(() => null), dayKey })
      }
      const picked = pickCadenceFallback(candidates, Date.now(), city.tz)
      if (picked) {
        const served = serve(picked.payload, picked.dayKey)
        if (served) return { ...served, fresh: false }
      }
      noteNegativeFill(`model|${key}`, Date.now())
      return null
    }
    try {
      // Generation timing (phase 4): a module-cache miss reaches here;
      // the await covers the data-cache read and, in the warm, the
      // full-city inventory read and guide evaluation. A slow
      // load is logged so a generation's model cost stays attributable.
      const modelStartedAt = Date.now()
      const cached = await cachedGuideModel(city.name, today)
      const modelLoadMs = Date.now() - modelStartedAt
      if (modelLoadMs >= 250) console.info('[guide-model]', JSON.stringify({ city: city.name, loadMs: modelLoadMs, decisions: cached.decisions.length }))
      const served = serve(cached, today)
      if (served) return served
      // The stored computation is past the cadence bound (a
      // missed burst) or predates a moderation bust: no
      // answer, exactly as a missing entry.
      return (await fallback()) ?? { model: NO_MODEL, computedAt: null, fresh: false, covered: false }
    } catch (err) {
      if (err instanceof RenderFillRefusedError) {
        // Not the warm: the entry was stale or missing and the
        // fill refused to scan from a render. Serve the
        // last-good forms, or the no-model form.
        return (await fallback()) ?? { model: NO_MODEL, computedAt: null, fresh: false, covered: false }
      }
      if (isDbSaturation(err)) {
        // Saturation is a database condition: mark the city so
        // renders serve their fail-safes instead of starting
        // second scans beside the warm's work. The mark never
        // gates the warm itself.
        noteCitySaturation(city.name, Date.now())
        console.warn('guide inventory kept the previous model, database saturated', city.name, err instanceof Error ? err.message : err)
        return (await fallback()) ?? { model: NO_MODEL, computedAt: null, fresh: false, covered: false }
      }
      console.error('guide inventory failed', city.name, err)
      return memoRead() ?? { model: NO_MODEL, computedAt: null, fresh: false, covered: false }
    }
  })()
  modelInflight.set(inflightKey, job)
  try {
    return await job
  } finally {
    if (modelInflight.get(inflightKey) === job) modelInflight.delete(inflightKey)
  }
}

async function loadCityGuideModel(city: CityDef): Promise<CityGuideModel> {
  return (await loadCityGuideModelRead(city)).model
}

/** Cached inventory gates for one city. `ok: false` means no usable model could be loaded. */
export const cityGuideModel = cache(loadCityGuideModel)

/**
 * The warm's model fill with its coverage signal: fresh only
 * when the stored computation ran at/after `since`, covered
 * when an age-valid post-bust model backs the serve. The
 * warm must not count a last-good fallback as a fresh fill.
 */
export async function warmCityGuideModel(city: CityDef, since: number = Date.now()): Promise<GuideModelRead> {
  return loadCityGuideModelRead(city, since)
}

/**
 * Every city's guide model, two at a time. A season or editorial page used to
 * start all ten at once. Each cold model fill is a full-city read — warm-only
 * now, so a render walk is memo/cache reads with last-good fallbacks — and
 * the two-at-a-time shape keeps a cold process's fallback lookups bounded.
 * Workers check the render deadline / warm budget before each
 * next city.
 */
export async function loadCityGuideModels(): Promise<{ city: CityDef; model: CityGuideModel }[]> {
  const found = new Map<string, CityGuideModel>()
  await runBoundedWorkers(CITIES, renderWalkShouldStop, async (city) => {
    found.set(city.name, await cityGuideModel(city))
  })
  return CITIES.map((city) => ({ city, model: found.get(city.name) ?? { ok: false, decisions: [], suburbs: [], seasons: [] } }))
}

function withoutContext(node: Record<string, unknown>) {
  const rest = { ...node }
  delete rest['@context']
  return rest
}

/**
 * ItemList of real Event entities for a guide. Only listings passed in are described.
 * A total of 0 is the dropped form (an unverified total, see landingData):
 * the ItemList then carries no numberOfItems rather than stating zero
 * beside the items it does list.
 */
export function guideStructuredData(input: {
  origin: string
  path: string
  heading: string
  description: string
  city: CityDef
  crumbs: { name: string; url: string }[]
  events: LandingEvent[]
  local: LandingLocal[]
  total: number
  refreshed: Date | null
  facts: GuideFact[]
}) {
  const items = [
    ...input.events.slice(0, 24).map((e) => withoutContext(eventJsonLd({ ...e, city: e.city || input.city.name }, input.origin))),
    ...input.local.slice(0, 12).map((l) => {
      const start = l.startTime && /^\d{2}:\d{2}/.test(l.startTime) ? `${l.date}T${l.startTime.slice(0, 5)}:00${tzOffset(input.city.tz, l.date)}` : l.date
      return {
        '@type': 'Event',
        name: l.title,
        url: `${input.origin}${localPath(l, l.date)}`,
        startDate: start,
        eventStatus: 'https://schema.org/EventScheduled',
        eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
        location: {
          '@type': 'Place',
          name: l.suburb,
          address: { '@type': 'PostalAddress', streetAddress: l.address, addressLocality: l.suburb, addressRegion: input.city.state, addressCountry: 'AU' },
        },
        ...(l.description ? { description: l.description.slice(0, 500) } : {}),
        ...(l.organiserName ? { organizer: { '@type': 'Organization', name: l.organiserName } } : {}),
        ...(l.endTime && /^\d{2}:\d{2}/.test(l.endTime) ? { endDate: `${l.date}T${l.endTime.slice(0, 5)}:00${tzOffset(input.city.tz, l.date)}` } : {}),
      }
    }),
  ]
  return [
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: input.crumbs.map((c, i) => ({ '@type': 'ListItem', position: i + 1, name: c.name, item: c.url })) },
    {
      '@context': 'https://schema.org', '@type': 'CollectionPage', name: input.heading, url: `${input.origin}${input.path}`, description: input.description, inLanguage: 'en-AU',
      ...(input.refreshed ? { dateModified: input.refreshed.toISOString() } : {}),
      about: { '@type': 'City', name: input.city.name, containedInPlace: { '@type': 'Country', name: 'Australia' } },
      ...(items.length ? { mainEntity: { '@type': 'ItemList', name: input.heading, ...(input.total > 0 ? { numberOfItems: input.total } : {}), itemListElement: items.map((item, i) => ({ '@type': 'ListItem', position: i + 1, item })) } } : {}),
    },
    ...(input.facts.length ? [{
      '@context': 'https://schema.org', '@type': 'FAQPage',
      mainEntity: input.facts.map((f) => ({ '@type': 'Question', name: f.question, acceptedAnswer: { '@type': 'Answer', text: f.answer } })),
    }] : []),
  ]
}
