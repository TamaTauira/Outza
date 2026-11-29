import { createHash } from 'crypto'
import { sanitizeDbText, sanitizeDbUrl } from '@/lib/db-text'
import { imageWillExpire, usableSourceImage } from '@/lib/local-images'
import { sourceOverBudget, yieldIfBudget } from '@/lib/source-budget'
import { withStatementTimeout } from '@/lib/db-guard'
import { readJobMark, writeJobCursor } from '@/lib/job-watermark'
import { CITIES, cityDef } from '@/lib/cities'
import { addDaysStr, diffDays, isTimeStr, lastDate, localDupKey, occurrences, todayIn, MAX_SPAN_DAYS, type RecurringShape } from '@/lib/local-shared'
import { isCommunityGathering } from '@/lib/local-feed'

/**
 * Fills VibePeep Local from public listings VibePeep already ingests for the main board
 * (official market/organiser sites, City of Sydney What's On, Eventbrite, Humanitix, Moshtix, Oztix).
 * Facts only (title, date, time, place, price, original link) — no private events.
 * Pictures are the board row's own image only: the import never fetches a listing page
 * (see boardPicture). Page-picture discovery belongs to the image pass, which fills the
 * board row's image in its own invocation for a later import run to pick up — for the
 * rows that pass reaches (see boardPicture for its limits). A holding image is used
 * when the row has no picture yet.
 * Every imported row keeps its source and links back to the original listing.
 */
export const LOCAL_IMPORT_SOURCES: Record<string, string> = {
  curated: 'the organiser’s official website',
  cityofsydney: 'City of Sydney What’s On',
  brisbanecouncil: 'Brisbane City Council',
  eventbrite: 'Eventbrite',
  humanitix: 'Humanitix',
  moshtix: 'Moshtix',
  oztix: 'Oztix',
}

const LOCAL_RX = /\b(markets?|fair|fete|bazaar|swap|car boot|garage sale|yard sale|clearance|warehouse sale|sample sale|pop[- ]?up|makers|farmers|fundraiser|community|trivia|run club|picnic|working bee|clean[- ]?up|night market)\b/i
const SKIP_RX = /\b(private|invitation[- ]only|invite[- ]only|members[- ]only|online|webinar|virtual|zoom|conference|summit|masterclass|networking|my fair lady)\b/i
const STATE_RX = /\b(NSW|VIC|QLD|SA|WA|TAS|ACT|NT)\b/

/** Only genuine sales get a sale type; exhibitions, festivals, classes, trivia etc. are community events. */
export function categoryFor(title: string): string {
  if (isCommunityGathering(title)) return 'COMMUNITY'
  if (/\b(exhibition|sculpture|gallery|festival|class|workshop|tour|trivia|talk|screening|concert|run club|meetup|walk)\b/i.test(title) && !/\b(markets?|garage sale|clearance|warehouse sale|sample sale)\b/i.test(title)) return 'COMMUNITY'
  if (/\b(garage|yard|moving|car[- ]?boot|boot)\s+sales?\b/i.test(title)) return 'GARAGE'
  if (/\b(warehouse sale|clearance|sample sale|stock sale)\b/i.test(title)) return 'WAREHOUSE'
  if (/\b(markets?|marketta|bazaar|farmers|makers|fete|craft fair|swap\s*meets?|pop[- ]?up (shop|store|market|sale)|designer pop[- ]?up|mini-mart|(record|vinyl|book|comic|toy) fair)\b/i.test(title)) return 'MARKET'
  return 'COMMUNITY'
}

/** Splits "2 Rosenthal Ave, Lane Cove, NSW 2066" into street / suburb / postcode. */
function splitAddress(venueName: string, venueAddress: string | null, fallbackSuburb: string) {
  const parts = (venueAddress ?? '').split(',').map((p) => p.trim()).filter(Boolean)
  const postcode = (venueAddress ?? '').match(/\b(\d{4})\b(?!.*\b\d{4}\b)/)?.[1] ?? ''
  const si = parts.findIndex((p) => STATE_RX.test(p))
  // "The Rocks NSW 2000" carries the suburb in the same part as the state; "Lane Cove, NSW 2066" in the part before.
  const inline = si >= 0 ? parts[si].replace(STATE_RX, '').replace(/\d{4}/, '').trim() : ''
  const suburb = inline || (si > 0 ? parts[si - 1] : '')
  const street = (si < 0 ? [] : parts.slice(0, inline ? si : Math.max(0, si - 1))).join(', ')
  const address = street && !venueName.toLowerCase().includes(street.toLowerCase()) ? `${venueName}, ${street}` : venueName
  return { address: address.slice(0, 200), suburb: (suburb || fallbackSuburb).slice(0, 80), postcode }
}

const key = (...p: string[]) => createHash('sha1').update(p.join('|')).digest('hex').slice(0, 20)

interface Row {
  id: string; title: string; description: string | null; date: Date; endDate: Date | null; time: string | null; endTime: string | null
  venueName: string; venueAddress: string | null; suburb: string | null; city: string; isFree: boolean; price: string | null
  ticketUrl: string | null; organiserName: string | null; organiserUrl: string | null; source: string; latitude: number | null; longitude: number | null
  imageUrl: string | null
  updatedAt: Date
}

type Draft = Omit<RecurringShape, 'endDate' | 'recurUntil'> & { endDate: string | null; recurUntil: string | null; row: Row; sourceKey: string; convertFromId?: string | null; linkIds?: string[] }

/**
 * Every database call in the import carries a statement timeout — the guard
 * the totals and board reads already use — so on a saturated database a
 * query gives up in seconds instead of holding the invocation until the
 * platform kills it. The two big scans get the longer bound; the per-draft
 * and dedupe writes are small, indexed lookups and updates.
 */
const SCAN_STATEMENT_TIMEOUT_MS = 20_000
const WRITE_STATEMENT_TIMEOUT_MS = 10_000

/**
 * Batched progress on the incremental (cursor) path.
 *
 * Until now the cursor was written only by a run that finished every draft,
 * so one draft that stalled the invocation froze the import forever: the
 * cursor never moved, the next hour replayed the same window in the same
 * order, and the same draft stalled it again. The watermark cursor has not
 * advanced since 2026-11-25 23:09 UTC (console-verified 2026-11-29) —
 * four days of replays — and on 2026-11-29 the runs died at draft 51 of 62
 * with total timer starvation: no statement race, budget timer or alive
 * canary fired.
 *
 * Now an invocation processes at most LOCAL_IMPORT_BATCH_SIZE drafts and
 * persists its progress to the job watermark after every draft. The
 * progress is keyed to a draft, never to a position: the window mark
 * (sweepId) stores the window's start time plus the sourceKey of the
 * draft the progress concerns, pageSize stores the consecutive stalled
 * attempts against that draft, and page keeps the named draft's
 * 1-based position in the current list as a diagnostic only. A marker
 * written before a draft names that draft with its attempt count; the
 * write after it completes names it with zero — so the stored pair
 * always says exactly which draft was in progress, or finished last.
 * The batch is blast-radius control, not a time bound — the 220s
 * source budget still caps the run, and yieldIfBudget is still checked
 * before every draft.
 *
 * Drafts are processed in sourceKey order on this path, and an
 * invocation resumes at the first draft whose key sorts after the last
 * completed key (or at the in-progress key itself). Progress therefore
 * survives the window's draft set changing between invocations — rows
 * re-saved by the source chunks, a group turning weekly, a row aging
 * out. That survival is the point: the previous design reset progress
 * to zero whenever the set changed (a fingerprint stopped matching),
 * and under the source chunks' constant re-saves the set changed every
 * run, so only the first batch of lowest-keyed drafts was ever
 * processed and late-sorting drafts starved — the Salamanca Market
 * weekly draft (import:e73b…) was still unprocessed two runs after the
 * cross-run recurrence fix shipped (2026-11-30). A draft that joins
 * below the resume key is not automatically safe, though: if its row
 * was re-saved during the window it is read again next window (the
 * cursor advances only to the window's start, below) — but a draft
 * that APPEARS below the resume key through a plan change, on rows
 * that predate the window (a bucket flipping weekly on priors this
 * window's own upserts created), would never be re-read. So a window
 * may only complete after the completion check in the caller: every
 * owed draft (a pre-window row, not past-dated) must have a listing —
 * a processed draft always leaves one carrying its key — and if one
 * does not, progress rewinds to just before it instead of completing.
 * A rewind is remembered by a short prefix of that draft's key in the
 * mark, so a draft that still has no listing after its retry pass
 * (its upsert was attempted and errored — the import's ordinary
 * 'skipped' tolerance) cannot rewind the window twice: the second
 * sighting completes the window with a warning. Reprocessing is
 * always safe, because every draft's work is an idempotent upsert
 * keyed by sourceKey (findFirst → update, adoptable → update, or
 * create), and the dedupe tail relinks copies afterwards.
 * Idempotent under the import's one-invocation-at-a-time operation,
 * that is: sourceKey carries an index, not a unique constraint, so two
 * invocations running at once could both create — an exposure that
 * predates batching, with the dedupe tail linking any such copies.
 *
 * When the window completes, the cursor advances only to the window's
 * start time (stored in the window mark), not to the completing run's
 * start: a row re-saved mid-window (the image pass filling a picture is
 * the routine case) has an updatedAt inside the window's span, and only
 * a cursor at the span's start guarantees it is read again. The next
 * window re-scans the span's updates once; once windows complete in a
 * single invocation again, the two times coincide and this costs
 * nothing.
 *
 * A draft that kills the invocation cannot report itself, so progress
 * counts attempts: before each draft, the invocation writes an attempt
 * marker (attempts + 1 against that draft's key); completing the draft
 * resets the count to zero, so the count only survives when an
 * invocation died with the same draft in progress as its predecessor.
 * Because the count is bound to the draft's key, it cannot drift onto
 * a different draft when the set changes — and if the suspect draft
 * leaves the set, its count dies with it. After
 * LOCAL_IMPORT_MAX_BATCH_ATTEMPTS consecutive deaths at one draft, it
 * is named in an error log and skipped for the rest of the window, so
 * a single poison draft can burn at most a couple of invocations
 * instead of freezing the cursor forever. The count cannot distinguish
 * a draft-specific stall from an environmental one (a platform freeze
 * at that moment looks the same), so the skipped draft is a suspect,
 * not a proven culprit; it re-enters when its row is next updated,
 * like any row that stops changing.
 */
export const LOCAL_IMPORT_BATCH_SIZE = 25
export const LOCAL_IMPORT_MAX_BATCH_ATTEMPTS = 2

/** The suffix that identifies a draft inside a window mark: the hex part of its sourceKey. */
const SOURCE_KEY_SUFFIX = /^import:([0-9a-f]{20})$/

/**
 * The watermark's sweep id for a window: the window's start (epoch
 * seconds, 10 digits) followed by the 20 hex chars identifying the
 * draft the stored progress concerns — the last one completed, or the
 * one in progress when the attempts count stored beside it is
 * non-zero — plus, after a completion-check rewind, the first 8 hex
 * chars of the draft that caused it (see the batching note at the top
 * of this file). At most 38 alphanumeric characters, inside the 40
 * the watermark stores. The start time is what the completed window's
 * cursor advances to. A key in any other shape stores no suffix
 * (every draft key is built by `key()` in this file, so this is a
 * formality): the mark then names a window with no recorded progress,
 * and the window starts from its first draft.
 */
export function localImportWindowMark(windowStartSec: number, sourceKey: string, checkedPrefix = ''): string {
  const m = SOURCE_KEY_SUFFIX.exec(sourceKey)
  return `${windowStartSec}${m ? m[1] : ''}${checkedPrefix}`
}

export function parseLocalImportWindowMark(sweepId: string | null, nowSec: number): { windowStartSec: number; resumeKey: string | null; checkedPrefix: string | null } | null {
  if (!sweepId) return null
  const m = /^(\d{10})([0-9a-f]{20})?([0-9a-f]{8})?$/.exec(sweepId)
  if (!m) return null
  const windowStartSec = Number(m[1])
  // Sanity range (2020 .. tomorrow): a value outside it is not one of
  // these marks, however it got into the row.
  if (windowStartSec < 1_577_836_800 || windowStartSec > nowSec + 86_400) return null
  return { windowStartSec, resumeKey: m[2] ? `import:${m[2]}` : null, checkedPrefix: m[3] ?? null }
}

export interface LocalImportBatchPlan {
  /** Index of the first draft to process in this invocation. */
  start: number
  /** Index one past the last draft to process. */
  end: number
  /** The stored resume key stalled LOCAL_IMPORT_MAX_BATCH_ATTEMPTS consecutive invocations: skip that draft. */
  skipSuspect: boolean
  /** Attempts already recorded against the batch's first draft (after any reset or skip). */
  attempts: number
  /** True when processing [start, end) leaves the window's drafts fully processed. */
  completesWindow: boolean
}

/** First index whose key sorts after `key` (keys are sorted ascending). */
function firstIndexAfter(keys: string[], key: string): number {
  let i = 0
  while (i < keys.length && keys[i] <= key) i++
  return i
}

export function planLocalImportBatch(input: { keys: string[]; resumeKey: string | null; attempts: number }): LocalImportBatchPlan {
  const total = input.keys.length
  let start = 0
  let attempts = 0
  let skipSuspect = false
  if (input.resumeKey !== null) {
    const at = input.keys.indexOf(input.resumeKey)
    if (input.attempts > 0) {
      // The stored key names a draft that was in progress when the
      // last invocation died — not a completed one, whatever the
      // count. If it has left the set, its count dies with it and
      // progress resumes at the first draft after it.
      if (at >= 0 && input.attempts >= LOCAL_IMPORT_MAX_BATCH_ATTEMPTS) {
        skipSuspect = true
        start = at + 1
      } else if (at >= 0) {
        start = at
        attempts = input.attempts
      } else {
        start = firstIndexAfter(input.keys, input.resumeKey)
      }
    } else {
      // The stored key names the last completed draft.
      start = at >= 0 ? at + 1 : firstIndexAfter(input.keys, input.resumeKey)
    }
  }
  if (start > total) start = total
  const end = Math.min(start + LOCAL_IMPORT_BATCH_SIZE, total)
  return { start, end, skipSuspect, attempts, completesWindow: end >= total }
}

/**
 * The completion check (see the batching note at the top of this
 * file): the first draft — in the caller's sorted order — that this
 * window OWES processing to but that has no listing. A draft is owed
 * when its row predates the window (a row re-saved during the window
 * is re-read next window, so it is owed then, not now) and it is not
 * past-dated (a past draft is turned away by upsertDraft before any
 * write, so it never has a listing). A processed draft always leaves
 * a listing carrying its sourceKey, so an owed draft with no listing
 * was never reached by the walk — it appeared below the resume point
 * through a plan change. Returns its sourceKey, or null when the
 * window may complete.
 */
export function firstUnprocessedKey(facts: readonly { sourceKey: string; owed: boolean }[], existingKeys: ReadonlySet<string>): string | null {
  for (const f of facts) if (f.owed && !existingKeys.has(f.sourceKey)) return f.sourceKey
  return null
}

/**
 * Cross-run recurrence recognition.
 *
 * The weekly test in the draft loop used to see only the dates inside
 * ONE run's scan group. Since the import went cursor-batched (see the
 * batching note at the top of this file), the dates of a weekly series
 * usually reach the import in separate windows — each window sees a
 * single date and files a one-off, so a genuinely weekly market shows
 * as a row of "One-off" listings (Salamanca Market's four December
 * Saturdays existed as four separate listings). The display was
 * faithful; the detection was window-blind.
 *
 * planBucketDrafts therefore also considers the listings earlier
 * windows already made for the same series (same source / city /
 * title / venue, found by the sourceKeys those listings carry — see
 * fetchPriorSeriesListings). The rule stays strict: the chain is
 * the maximal run of exact 7-day steps through the union of in-scan
 * and prior dates that contains every in-scan date, so distinct
 * one-offs at the same venue (a fortnight apart, a stray one-off
 * beyond a gap) are never merged, and in-scan dates are never
 * demoted by anything outside their own run. One-off priors are
 * history only — they fill gaps and extend the chain backwards,
 * never past the last in-scan date. A prior WEEKLY listing
 * contributes its whole run, so a cross-run draft never truncates
 * the series it refreshes at either end. Dates alone prove the
 * series (the bucket has never been split by start time); the
 * bucket's start time guards only conversion and linking, where
 * acting on a different session's listing would hide it.
 *
 * When the chain's earlier dates live on one-off listings and no
 * weekly listing exists yet, the earliest of them is converted in
 * place (convertFromId): the weekly draft's upsert updates that
 * listing with the series' dates and recurrence, and links the
 * remaining in-chain one-offs to it explicitly (linkIds) — the
 * dedupe tail cannot do it, because its scan only sees unexpired
 * listings and a one-off expires the day after its date. Only
 * priors at the bucket's own start time convert or link: a listing
 * at another time is a different session of the series, and the
 * dedupe key (which includes the start time) would not link it
 * either.
 *
 * Conversion is just another idempotent upsert target, so the
 * batching invariants above hold in the way they hold for every
 * draft: if the draft SET changes between invocations of a window
 * (a bucket flips weekly as priors appear, gaining or losing a
 * sourceKey), key-based progress carries on regardless — a gained
 * draft above the resume key is processed when the batch reaches
 * it. A plan that changes only in content for an already-processed
 * draft — a longer chain, a different conversion target — rides
 * the next window instead, exactly like a row re-saved mid-window,
 * and converges there.
 */
export const PRIOR_SERIES_LOOKBACK_DAYS = 28
/** Buckets given a prior-series lookup per run, non-weekly buckets first; the rest behave as before. */
export const PRIOR_SERIES_BUCKET_CAP = 60

export interface PriorSeriesListing {
  id: string
  sourceKey: string | null
  startDate: string
  endDate: string | null
  recurrence: string
  recurUntil: string | null
  startTime: string | null
}

export interface BucketDraftPlan {
  /** The bucket's dates (this scan's plus priors') form one weekly series. */
  weekly: boolean
  /** Every date in the series, sorted; empty unless weekly. */
  chainDates: string[]
  /** The prior one-off listing the weekly draft converts in place, when one carries the chain and no weekly listing does. */
  convertFromId: string | null
  /** Prior one-off listings on chain dates (at the bucket's start time) the upsert links to the series listing; excludes convertFromId. */
  linkIds: string[]
  /** A prior listing already carries this series as WEEKLY. */
  hasPriorWeekly: boolean
}

const ymdDow = (d: string) => new Date(`${d}T00:00:00Z`).getUTCDay()
const isSevenChain = (dates: readonly string[]) => dates.length >= 2 && dates.every((d, i) => i === 0 || diffDays(dates[i - 1], d) === 7)

export function planBucketDrafts(inScanDates: readonly string[], priorListings: readonly PriorSeriesListing[], opts?: { startTime?: string | null }): BucketDraftPlan {
  const inScan = [...new Set(inScanDates)].sort()
  if (!inScan.length) return { weekly: false, chainDates: [], convertFromId: null, linkIds: [], hasPriorWeekly: false }
  const dow = ymdDow(inScan[0])
  const from = addDaysStr(inScan[0], -PRIOR_SERIES_LOOKBACK_DAYS)
  const last = inScan[inScan.length - 1]
  // Only listings on the bucket's own weekday can belong to its
  // series; a same-venue listing on another weekday is a different
  // bucket's business and must not break this bucket's chain.
  const priors = priorListings.filter((p) => ymdDow(p.startDate) === dow)
  const priorWeekly = priors.filter((p) => p.recurrence === 'WEEKLY')
  const hasPriorWeekly = priorWeekly.length > 0
  const union = new Set(inScan)
  const weeklyRuns: { startDate: string; until: string }[] = []
  for (const p of priorWeekly) {
    // A weekly listing's run is gap-free by construction — it
    // claims every week from startDate to recurUntil — so step
    // arithmetically instead of via occurrences(): that helper
    // caps a run at MAX_RECUR_DAYS for display, which would
    // silently shorten a year-round series here. Enumeration
    // starts at the lookback edge (all the segment walk below can
    // reach); the segment then restores the run's true start from
    // startDate when it proves contiguous with it.
    const until = p.recurUntil && p.recurUntil > p.startDate ? p.recurUntil : p.startDate
    weeklyRuns.push({ startDate: p.startDate, until })
    let d = p.startDate
    if (d < from) d = addDaysStr(d, Math.ceil(diffDays(d, from) / 7) * 7)
    for (; d <= until; d = addDaysStr(d, 7)) union.add(d)
  }
  for (const p of priors) {
    // One-offs are history: they may fill a gap between in-scan
    // dates or extend the chain backwards, but a one-off AFTER the
    // last in-scan date proves nothing about this scan's series —
    // the source's current dates define its future. Other
    // recurrences (fortnightly, monthly) are deliberate patterns,
    // not one-off evidence, and never contribute.
    if (p.recurrence !== 'NONE') continue
    if (p.startDate >= from && p.startDate <= last) union.add(p.startDate)
  }
  // The chain is the maximal run of exact 7-day steps through the
  // union that contains the in-scan dates — NOT the whole union.
  // A stray same-weekday one-off elsewhere in the lookback (an
  // unrelated Saturday at the same venue) sits beyond a gap and
  // cannot poison the series; a prior date that fills a gap
  // between two in-scan dates joins it.
  const sorted = [...union].sort()
  const anchor = sorted.indexOf(inScan[0])
  let lo = anchor
  while (lo > 0 && diffDays(sorted[lo - 1], sorted[lo]) === 7) lo--
  let hi = anchor
  while (hi < sorted.length - 1 && diffDays(sorted[hi], sorted[hi + 1]) === 7) hi++
  const chain = sorted.slice(lo, hi + 1)
  if (chain.length < 2 || !inScan.every((d) => chain.includes(d))) {
    return { weekly: false, chainDates: [], convertFromId: null, linkIds: [], hasPriorWeekly }
  }
  // Restore a weekly run's true start: the enumeration above began
  // at the lookback edge, but the run is gap-free by construction,
  // so a segment that reaches the run's dates — or starts the very
  // week after the run ends, which is the same series continuing —
  // extends back to its startDate, however long it has been running.
  let chainDates = chain
  for (const run of weeklyRuns) {
    if (chainDates[0] > run.startDate && chainDates[0] <= addDaysStr(run.until, 7) && diffDays(run.startDate, chainDates[0]) % 7 === 0) {
      const front: string[] = []
      for (let d = addDaysStr(chainDates[0], -7); d >= run.startDate; d = addDaysStr(d, -7)) front.unshift(d)
      chainDates = [...front, ...chainDates]
    }
  }
  const inChain = new Set(chainDates)
  const atBucketTime = (p: PriorSeriesListing) => opts?.startTime == null || p.startTime === opts.startTime
  const chainOneOffs = priors
    .filter((p) => p.recurrence === 'NONE' && inChain.has(p.startDate) && atBucketTime(p))
    .sort((a, b) => (a.startDate < b.startDate ? -1 : a.startDate > b.startDate ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const convertFromId = hasPriorWeekly ? null : chainOneOffs[0]?.id ?? null
  const linkIds = chainOneOffs.filter((p) => p.id !== convertFromId).map((p) => p.id)
  return { weekly: true, chainDates, convertFromId, linkIds, hasPriorWeekly }
}

/**
 * Every sourceKey a prior listing of this bucket can carry: the
 * bucket's weekly key, plus the one-off key of every date a prior
 * draft could have anchored on — a one-off draft keys on its last
 * day, so a span that started on the series' weekday anchors up to a
 * month later. Keys are cheap; the lookup is one indexed query.
 */
export function priorCandidateKeys(g: string, dow: number, dates: readonly string[]): string[] {
  const keys = new Set<string>([`import:${key(g, String(dow))}`])
  const from = addDaysStr(dates[0], -PRIOR_SERIES_LOOKBACK_DAYS)
  const to = addDaysStr(dates[dates.length - 1], 31)
  for (let d = from; d <= to; d = addDaysStr(d, 1)) keys.add(`import:${key(g, 'once', d)}`)
  return [...keys]
}

/**
 * The live imported listings earlier runs made for each bucket, by
 * bucket index. Deliberately NOT filtered on expiresAt: a one-off
 * listing expires the day after its date, so the listing that proves
 * last week's date is already expired when this week's row arrives —
 * expiry hides it from readers, but its dates are exactly the
 * evidence this lookup exists for. Staleness is bounded instead by
 * the exact sourceKey match and planBucketDrafts' lookback window.
 * Moderation still rules: only APPROVED, unlinked imports count, so
 * a rejected listing can neither seed a series nor be converted.
 * A failed lookup degrades to today's behaviour for that bucket,
 * never to a failed run.
 */
async function fetchPriorSeriesListings(buckets: readonly { g: string; dow: number; dates: string[] }[]): Promise<Map<number, PriorSeriesListing[]>> {
  const out = new Map<number, PriorSeriesListing[]>()
  // Deterministic order — non-weekly buckets first (they are the
  // ones a prior can change), then by group and weekday — so the
  // capped subset is the same subset on every invocation.
  const order = buckets.map((b, i) => ({ b, i })).sort((a, z) => Number(isSevenChain(a.b.dates)) - Number(isSevenChain(z.b.dates)) || (a.b.g < z.b.g ? -1 : a.b.g > z.b.g ? 1 : a.b.dow - z.b.dow))
  let checked = 0
  let budgetStopped = false
  for (const { b, i } of order) {
    if (checked >= PRIOR_SERIES_BUCKET_CAP) break
    // The lookup runs before the batched loop, so it polices the
    // same budget the loop does: on a saturated database a slow
    // lookup phase must stop and leave the remaining buckets
    // behaving as before, never eat the invocation the batching
    // exists to protect.
    if (yieldIfBudget('local import prior series') || sourceOverBudget()) {
      budgetStopped = true
      console.log('[local-import] prior-series lookup stopped: time budget reached;', order.length - checked, 'buckets behave as before')
      break
    }
    checked++
    try {
      const rows = await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.findMany({
        where: { sourceKey: { in: priorCandidateKeys(b.g, b.dow, b.dates) }, flags: { has: 'IMPORTED' }, duplicateOfId: null, status: 'APPROVED' },
        select: { id: true, sourceKey: true, startDate: true, endDate: true, recurrence: true, recurUntil: true, startTime: true },
      }))
      if (rows.length) out.set(i, rows)
    } catch (e: any) {
      console.error('[local-import] prior-series lookup failed for one bucket; it behaves as before this run', e?.message)
    }
  }
  if (!budgetStopped && order.length > checked) console.log('[local-import] prior-series lookup capped:', checked, 'of', order.length, 'buckets checked; the rest behave as before')
  if (out.size) console.log('[local-import] prior-series listings found for', out.size, 'buckets')
  return out
}

export async function importLocalFromBoard(): Promise<{ upserted: number; skipped: number; rowsRead: number }> {
  const started = new Date()
  let markReadFailed = false
  const mark = await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, () => readJobMark('localImport')).catch(() => { markReadFailed = true; return null })
  if (markReadFailed) {
    // A failed read is not "no watermark yet": falling back to the full
    // scan would silently restore the single-pass failure mode the
    // batching exists to remove. Fail the run instead — the failure is
    // recorded like any other import failure and the next hour retries.
    throw new Error('local import: job watermark read failed; aborting this run rather than falling back to a full scan')
  }
  const cursor = mark?.at ?? null
  const since = new Date(Date.now() - 86400000)
  const narrow = { id: true, title: true, date: true, endDate: true, time: true, endTime: true, venueName: true, venueAddress: true, suburb: true, city: true, isFree: true, price: true, ticketUrl: true, organiserName: true, organiserUrl: true, source: true, latitude: true, longitude: true, imageUrl: true, updatedAt: true } as const
  const loaded = await withStatementTimeout(SCAN_STATEMENT_TIMEOUT_MS, (db) => db.event.findMany({
    where: {
      source: { in: Object.keys(LOCAL_IMPORT_SOURCES) },
      date: { gte: since },
      duplicateOfId: null,
      status: 'SCHEDULED',
      city: { in: CITIES.map((c) => c.name) },
      ...(cursor ? { updatedAt: { gt: cursor } } : {}),
    },
    select: narrow,
    orderBy: cursor ? { updatedAt: 'asc' } : { date: 'asc' },
    take: cursor ? 2000 : 20000,
  }))
  console.log('[local-import] scan:', loaded.length, 'rows read,', cursor ? `cursor ${cursor.toISOString()}` : 'full scan')
  const rows: Row[] = loaded.map((row) => ({ ...row, description: null, imageUrl: row.imageUrl ?? null }))

  let skipped = 0
  const groups = new Map<string, Row[]>()
  const kept: Row[] = []
  for (const r of rows) {
    const text = `${r.title} ${r.venueName}`
    const ok = (r.source === 'curated' || LOCAL_RX.test(r.title)) && !SKIP_RX.test(text) && isTimeStr(r.time) && isTimeStr(r.endTime) && r.endTime! > r.time!
    if (!ok) { skipped++; continue }
    kept.push(r)
    const g = `${r.source}|${r.city}|${r.title.toLowerCase()}|${r.venueName.toLowerCase()}`
    groups.set(g, [...(groups.get(g) ?? []), r])
  }
  if (kept.length) {
    const descriptions = await withStatementTimeout(SCAN_STATEMENT_TIMEOUT_MS, (db) => db.event.findMany({
      where: { id: { in: kept.map((row) => row.id) } },
      select: { id: true, description: true },
    }))
    const byId = new Map(descriptions.map((row) => [row.id, row.description]))
    for (const row of kept) row.description = byId.get(row.id) ?? null
  }
  console.log('[local-import] described:', kept.length, 'kept rows,', skipped, 'skipped')

  // Weekly runs (same weekday, 7 days apart) become one recurring listing; everything else stays one-off.
  interface Bucket { g: string; dow: number; rows: Row[]; dates: string[] }
  const buckets: Bucket[] = []
  for (const [g, list] of groups) {
    const byDow = new Map<number, Row[]>()
    list.forEach((r) => { const d = r.date.getUTCDay(); byDow.set(d, [...(byDow.get(d) ?? []), r]) })
    for (const [dow, rs] of byDow) {
      buckets.push({ g, dow, rows: rs, dates: [...new Set(rs.map((r) => r.date.toISOString().slice(0, 10)))].sort() })
    }
  }
  // A series whose dates reach this scan in separate batched windows
  // is recognised from the listings earlier windows already made (see
  // planBucketDrafts). Buckets with no priors behave exactly as before.
  const priorsByBucket = await fetchPriorSeriesListings(buckets)
  const drafts: Draft[] = []
  for (const [bi, b] of buckets.entries()) {
    const plan = planBucketDrafts(b.dates, priorsByBucket.get(bi) ?? [], { startTime: b.rows[0].time })
    if (plan.weekly) {
      drafts.push({ row: b.rows[0], startDate: plan.chainDates[0], endDate: null, recurrence: 'WEEKLY', recurUntil: plan.chainDates[plan.chainDates.length - 1], sourceKey: `import:${key(b.g, String(b.dow))}`, ...(plan.convertFromId ? { convertFromId: plan.convertFromId } : {}), ...(plan.linkIds.length ? { linkIds: plan.linkIds } : {}) })
    } else {
      for (const r of b.rows) {
        const start = r.date.toISOString().slice(0, 10)
        const end = r.endDate ? r.endDate.toISOString().slice(0, 10) : null
        const span = end && end > start && diffDays(start, end) < MAX_SPAN_DAYS ? end : null
        // Keyed by the event's last day, not the board row id: multi-day events whose start date rolls forward each refresh stay one listing.
        drafts.push({ row: r, startDate: start, endDate: span, recurrence: 'NONE', recurUntil: null, sourceKey: `import:${key(b.g, 'once', end && end > start ? end : start)}` })
      }
    }
  }

  // Same key twice in one run (e.g. several board rows for one multi-day event): keep the earliest start.
  const unique = new Map<string, Draft>()
  for (const d of drafts) if (!unique.has(d.sourceKey)) unique.set(d.sourceKey, d)
  console.log('[local-import] drafts:', drafts.length, 'built,', unique.size, 'unique')

  /**
   * One draft's upsert. Idempotent (with the one-invocation-at-a-time
   * qualification in the batching note above): an existing listing is
   * found by sourceKey (or adopted from a legacy key) and updated; only a
   * genuine miss creates. Re-processing a draft — after a partial batch, a
   * progress reset, or a platform kill — therefore lands on the same
   * listing and writes the same data. Per-draft failures are recorded and
   * counted as skipped, never thrown: that is the behaviour the single
   * pass has always had, and batching keeps it.
   */
  const upsertDraft = async (d: Draft): Promise<'upserted' | 'skipped' | 'past'> => {
    const r = d.row
    if (lastDate(d) < todayIn(cityDef(r.city).tz)) return 'past'
    const place = splitAddress(r.venueName, r.venueAddress, r.suburb ?? r.city)
    const picture = boardPicture(r)
    const data = {
      title: sanitizeDbText(r.title, 120), category: categoryFor(r.title),
      description: sanitizeDbText(r.description?.trim() || r.title, 2000),
      address: sanitizeDbText(place.address, 200), suburb: sanitizeDbText(place.suburb, 80), postcode: place.postcode, city: r.city,
      lat: r.latitude, lng: r.longitude, addressVerified: r.latitude != null && r.longitude != null,
      startDate: d.startDate, endDate: d.endDate, startTime: r.time!, endTime: r.endTime!,
      recurrence: d.recurrence, recurUntil: d.recurUntil,
      priceNote: r.isFree ? 'Free' : sanitizeDbText(r.price, 60) || null,
      organiserName: sanitizeDbText(r.organiserName || r.venueName, 120),
      contactEmail: '', websiteUrl: sanitizeDbUrl(r.ticketUrl || r.organiserUrl, 500),
      sourceName: LOCAL_IMPORT_SOURCES[r.source], sourceKey: d.sourceKey,
      expiresAt: new Date(`${addDaysStr(lastDate(d), 1)}T14:00:00Z`),
      ...(picture ? { sourceImageUrl: picture } : {}),
    }
    try {
      const existing = await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.findFirst({ where: { sourceKey: d.sourceKey }, select: { id: true, status: true } }))
        ?? await adoptable(data.title, data.suburb, data.city, data.startTime, d)
        ?? (d.convertFromId ? await convertibleListing(d.convertFromId, data.startTime) : null)
      let targetId: string | null = null
      if (existing) {
        // Moderation decisions (rejected/removed/back in review) always stick.
        await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.update({ where: { id: existing.id }, data }))
        targetId = existing.id
      } else {
        const created = await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.create({ data: { ...data, status: 'APPROVED', flags: ['IMPORTED'] }, select: { id: true } }))
        targetId = created.id
      }
      // The series' other one-off copies link to the series listing
      // here, not in the dedupe tail: the tail's scan only sees
      // unexpired listings, and these copies are exactly the ones
      // that already expired. Best effort — a missed link is retried
      // by the next run that plans this bucket, and the dedupe tail
      // still links any copy that is live.
      const linkIds = (d.linkIds ?? []).filter((id) => id !== targetId)
      // Targets are re-verified at write time, like the conversion
      // target: still the live imported one-offs at this draft's
      // start time — and the series listing itself still approved,
      // so copies never link onto a listing moderation has hidden.
      const targetApproved = existing ? existing.status === 'APPROVED' : targetId != null
      if (targetId && targetApproved && linkIds.length) {
        await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.updateMany({ where: { id: { in: linkIds }, duplicateOfId: null, status: 'APPROVED', recurrence: 'NONE', flags: { has: 'IMPORTED' }, startTime: data.startTime }, data: { duplicateOfId: targetId } }))
          .catch((e: any) => console.error('[local-import] series link failed for', d.sourceKey, e?.message))
      }
      return 'upserted'
    } catch (e: any) {
      console.error('[local-import] failed for', r.id, e?.message)
      return 'skipped'
    }
  }

  let upserted = 0
  let stoppedEarly = false
  // Whether this invocation leaves the window's drafts fully processed.
  // The final cursor write below stays gated on it, exactly as it used to
  // be gated on the single pass finishing without a budget stop.
  let windowComplete = false
  // Start of the current window's first invocation (epoch seconds);
  // the batched path below replaces it with the stored window mark's
  // start when this run resumes a window already in progress.
  let windowStartSec = Math.floor(started.getTime() / 1000)
  const inScanOrder = [...unique.values()]

  if (!cursor) {
    // First-ever run (full scan, no cursor yet): a single pass over every
    // draft, as before — batching governs the incremental path, where the
    // cursor exists to advance. The budget brake still applies.
    let attempted = 0
    for (let i = 0; i < inScanOrder.length; i++) {
      if (yieldIfBudget('local import')) { stoppedEarly = true; break }
      const d = inScanOrder[i]
      // Named before its first await, so a stall in this loop leaves the
      // exact draft in the logs (see the batching note above).
      console.log('[local-import] upsert attempt', i + 1, 'of', inScanOrder.length, d.sourceKey)
      const outcome = await upsertDraft(d)
      if (outcome === 'past') { skipped++; continue }
      if (outcome === 'upserted') upserted++; else skipped++
      attempted++
      if (attempted % 25 === 0) console.log('[local-import] upsert progress:', attempted, 'of', inScanOrder.length, `(${upserted} upserted)`)
    }
    windowComplete = !stoppedEarly
  } else {
    // Incremental path: one bounded batch per invocation, with progress
    // persisted per draft so a killed invocation resumes where it stopped
    // instead of replaying the window from the top. Progress is keyed to
    // the draft it concerns (see the batching note at the top of this
    // file), so the set changing between invocations cannot reset it.
    const sorted = [...inScanOrder].sort((a, b) => (a.sourceKey < b.sourceKey ? -1 : a.sourceKey > b.sourceKey ? 1 : 0))
    const storedMark = parseLocalImportWindowMark(mark?.sweepId ?? null, Math.floor(Date.now() / 1000))
    let resumeKey: string | null = null
    let storedAttempts = 0
    // The completion-check rewind this window has already spent, if
    // any: the first 8 hex chars of the draft that caused it. Carried
    // in every progress write so it survives the invocation.
    let checkedPrefix = ''
    if (storedMark) {
      windowStartSec = storedMark.windowStartSec
      resumeKey = storedMark.resumeKey
      storedAttempts = mark?.pageSize ?? 0
      checkedPrefix = storedMark.checkedPrefix ?? ''
    } else if (mark?.sweepId) {
      console.log('[local-import] stored progress mark not recognised; starting a fresh window (safe: every draft is an idempotent upsert)')
    }
    const plan = planLocalImportBatch({ keys: sorted.map((d) => d.sourceKey), resumeKey, attempts: storedAttempts })
    const persistProgress = async (sourceKey: string, attempts: number, page: number) => {
      // Best effort, and never at the expense of a saturated database:
      // a missed write only means the next run reprocesses a few drafts
      // (idempotent), while a write forced through saturation adds to
      // the queueing that caused it. The budget race around the import
      // still bounds the invocation as a whole. The page is the named
      // draft's 1-based position in the current list, kept as a
      // diagnostic; the mark (window start + the draft's key) and the
      // attempts count are what the next invocation resumes from.
      if (sourceOverBudget()) return
      await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, () => writeJobCursor('localImport', cursor, page, attempts, localImportWindowMark(windowStartSec, sourceKey, checkedPrefix)))
        .catch((err) => console.error('[local-import] batch progress write failed', (err as { message?: string })?.message))
    }
    // Starvation check, in every run's logs: where the resume point
    // sits in this window's list, and how much is left after this
    // batch. A window whose resume point never advances is stalled,
    // whatever the reason — that is how the 2026-11-30 starvation
    // (progress resetting on every set change) would have shown up,
    // had this line existed.
    const resumeMode = !resumeKey ? 'starting fresh' : storedAttempts > 0 && !plan.skipSuspect ? `resuming at ${resumeKey}` : `resuming after ${resumeKey}`
    console.log(`[local-import] batch: ${plan.start} of ${sorted.length} drafts sit at or before the resume point (${resumeMode}); ${Math.max(0, sorted.length - plan.end)} remain after this batch`)
    let nextPage = plan.start
    // The last draft the loop finished (any outcome — each one got a
    // completion write). Used by the ledger-repair write below.
    let lastFinished: { sourceKey: string; page: number } | null = null
    if (plan.skipSuspect) {
      const suspect = sorted[plan.start - 1]
      console.error(`[local-import] skipping draft ${plan.start} of ${sorted.length} (${suspect.sourceKey}): ${LOCAL_IMPORT_MAX_BATCH_ATTEMPTS} consecutive invocations ended with this draft in progress; skipping it for the rest of this window — it re-enters when its row is next updated`)
      skipped++
      await persistProgress(suspect.sourceKey, 0, plan.start)
    }
    for (let i = plan.start; i < plan.end; i++) {
      if (yieldIfBudget('local import')) { stoppedEarly = true; break }
      const d = sorted[i]
      // Named before its first await: if this draft stalls the
      // invocation, this line is the last thing the logs will show.
      console.log('[local-import] upsert attempt', i + 1, 'of', sorted.length, d.sourceKey)
      // Attempt marker for THIS draft, written before its first await:
      // if the invocation dies here, the stored count against this
      // draft's key rises; completing the draft (below) resets it to
      // zero. The budget check above runs first, so a budget stop
      // never counts as a death.
      await persistProgress(d.sourceKey, (i === plan.start ? plan.attempts : 0) + 1, i + 1)
      const outcome = await upsertDraft(d)
      if (outcome === 'upserted') upserted++; else skipped++
      nextPage = i + 1
      lastFinished = { sourceKey: d.sourceKey, page: nextPage }
      await persistProgress(d.sourceKey, 0, nextPage)
    }
    if (lastFinished) {
      // Ledger repair. A completion write above can be dropped —
      // skipped by the budget guard once the source budget is spent,
      // or lost to a transient database error — leaving the draft's
      // attempt marker standing as if the invocation had died on it.
      // Two such phantoms in a row would suspect-skip a draft that
      // never stalled. Re-issuing the last finished draft's completion
      // once, here at batch exit, breaks that chain: a process death
      // prevents this write (and the phantom is then genuine), while
      // a mere write failure rarely repeats at exit. Like the final
      // cursor write below, this one bypasses the budget guard — one
      // small row, once per invocation, timeout-wrapped as usual.
      const repair = lastFinished
      await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, () => writeJobCursor('localImport', cursor, repair.page, 0, localImportWindowMark(windowStartSec, repair.sourceKey, checkedPrefix)))
        .catch((err) => console.error('[local-import] batch ledger repair failed', (err as { message?: string })?.message))
    }
    if (plan.start < plan.end) console.log('[local-import] batch:', nextPage, 'of', sorted.length, 'drafts done for this window')
    windowComplete = !stoppedEarly && nextPage >= sorted.length
    if (windowComplete && sorted.length) {
      // Completion check (see the batching note at the top of this
      // file): the walk reaching the end of the list is not enough —
      // a draft that appeared below the resume point through a plan
      // change, on a pre-window row, has never been walked, and the
      // cursor advance below would move past its row for good. Every
      // owed draft must have a listing; a processed draft always
      // leaves one carrying its key. Fail closed: a check that cannot
      // run (its own query errored) does not complete the window.
      let failing: string | null = null
      let checkFailed = false
      try {
        const existing = await withStatementTimeout(SCAN_STATEMENT_TIMEOUT_MS, (db) => db.localListing.findMany({ where: { sourceKey: { in: sorted.map((d) => d.sourceKey) } }, select: { sourceKey: true } }))
        const existingKeys = new Set(existing.map((r) => r.sourceKey).filter((k): k is string => !!k))
        failing = firstUnprocessedKey(sorted.map((d) => ({ sourceKey: d.sourceKey, owed: d.row.updatedAt.getTime() <= windowStartSec * 1000 && lastDate(d) >= todayIn(cityDef(d.row.city).tz) })), existingKeys)
      } catch (err) {
        checkFailed = true
        console.error('[local-import] completion check failed; holding the window open', (err as { message?: string })?.message)
      }
      if (checkFailed) {
        windowComplete = false
      } else if (failing && checkedPrefix && failing.slice('import:'.length, 'import:'.length + 8) === checkedPrefix) {
        // The rewind for this draft already happened once and its
        // retry pass has run: the draft was walked, and its upsert
        // returned without leaving a listing (an internal error,
        // counted as skipped — the import's ordinary tolerance).
        // Accept the window rather than rewind for it forever.
        console.error(`[local-import] draft ${failing} still has no listing after its retry pass; completing the window without it (its upsert was attempted — see its own error logs)`)
      } else if (failing) {
        windowComplete = false
        checkedPrefix = failing.slice('import:'.length, 'import:'.length + 8)
        const idx = sorted.findIndex((d) => d.sourceKey === failing)
        console.error(`[local-import] window not complete: draft ${failing} appeared below the resume point without being processed; resuming before it — the window completes once it has been processed`)
        if (idx <= 0) await persistProgress('', 0, 0)
        else await persistProgress(sorted[idx - 1].sourceKey, 0, idx)
      }
    }
  }
  // The dedupe tail is gated on the budget like the loop above: linking
  // copies is resumable (unlinked groups stay unlinked for the next run),
  // so a run out of time skips it instead of holding the invocation.
  let dedupeStopped = false
  if (yieldIfBudget('local import dedupe')) {
    dedupeStopped = true
    console.log('[local-import] dedupe skipped: time budget reached')
  } else {
    const dedupe = await dedupeLocalListings().catch((e) => { console.error('[local-import] dedupe failed', e?.message); return null })
    // The dedupe's own brake may have cut its grouping short, or the
    // budget may be gone by the time it returns: either way count the
    // run as stopped, so the cursor below is held and the scan is
    // retried next run.
    if (dedupe?.braked || sourceOverBudget()) dedupeStopped = true
  }
  if (windowComplete && !dedupeStopped) {
    if (!cursor) {
      const cap = 20000
      const markAt = loaded.length >= cap
        ? loaded.reduce((max, row) => (row.updatedAt > max ? row.updatedAt : max), loaded[0].updatedAt)
        : started
      await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, () => writeJobCursor('localImport', loaded.length ? markAt : started)).catch((err) => console.error('[local-import] watermark write failed', (err as { message?: string })?.message))
    } else if (loaded.length) {
      // Batched window: advance only to the window's start, so rows
      // re-saved during the window's span are read again next window
      // (see the batching note above). The progress fields reset with
      // the write's defaults, ready for the next window.
      await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, () => writeJobCursor('localImport', new Date(windowStartSec * 1000))).catch((err) => console.error('[local-import] watermark write failed', (err as { message?: string })?.message))
    }
  }
  console.log('[local-import] rows read', loaded.length, 'described', kept.length, 'cursor', cursor?.toISOString() ?? 'full')
  return { upserted, skipped, rowsRead: loaded.length + kept.length }
}

/**
 * The picture the import stores: the board row's own image, when it is a
 * real, non-expiring source picture — and nothing else. The import used
 * to fetch the listing page here for a better picture (the page's
 * og:image, or a Humanitix bannerImage), but that fetch is an
 * unbounded-peer await: a third-party server can accept the connection
 * and never finish answering, and every rescue in this stack is a
 * same-sandbox timer. On 2026-11-29 the 16:25 run stalled on exactly
 * this await and not one timer fired again before the platform's 300s
 * kill. Page-picture discovery lives in the image pass, within limits
 * this change accepts: discoverMissingImages fills the board row's
 * imageUrl from its listing page in its own invocation — only for rows
 * with no image yet, a ticket link and no image lock — and a later
 * import run stores what it found. That path is slow (the pass runs
 * inside a short budget race each finalize, and a missed page retries
 * after days, not minutes), it uses the page's share image rather than
 * a Humanitix bannerImage, and it never reaches a row whose board
 * image exists but is unusable here (a stock URL, an expiring
 * presigned link) or whose only page is its organiser URL: those
 * listings keep the holding image until ingest itself replaces the
 * row's image. Until any of that lands, the listing renders with the
 * holding image, as a listing whose row has no picture always has.
 */
function boardPicture(row: Row): string | null {
  const direct = usableSourceImage(row.imageUrl)
  return direct && !imageWillExpire(direct) ? direct : null
}

export const windowFor = (city: string) => { const t = todayIn(cityDef(city).tz); return [t, addDaysStr(t, 180)] as const }

/**
 * One row's dedupe facts: its occurrence dates inside the shared window,
 * computed ONCE per dedupe run, plus the plain range those dates span.
 *
 * The dedupe grouping used to call sharesDate per candidate pair, and
 * sharesDate recomputed BOTH rows' occurrences() from scratch — every
 * computation constructing a fresh Intl.DateTimeFormat (via todayIn)
 * and dozens of Date objects. For a same-key group of size g whose rows
 * mostly do not share a date, the grouping performs ~g²/2 of those
 * recomputations, synchronously, with no await and no clock check: on
 * 2026-11-29 that phase held the local-import invocation past the
 * platform's 300s kill on four consecutive hourly runs, starving every
 * timer in the sandbox (statement races, budget grace, alive canary —
 * none fired). Precomputing each row's set once per run removes the
 * per-pair constant; the brake in groupDedupeRows bounds what is left.
 *
 * Memory bound: occurrences() caps each row's set (≤31 dates for a
 * one-off span, ≤27 for a weekly run, ≤8 monthly), and facts are built
 * only for rows in multi-row groups (see dedupeLocalListings) out of a
 * scan already capped at 5000 rows — a few megabytes of short strings
 * at the very worst, held only for the duration of the dedupe.
 */
export interface DedupeRowFacts {
  /** Every date the row is on inside the window. */
  dates: Set<string>
  /** Earliest / latest window date, or null when the row has no date in the window. */
  first: string | null
  last: string | null
}

export function dedupeRowFacts(row: RecurringShape, from: string, to: string): DedupeRowFacts {
  const dates = new Set(occurrences(row, from, to))
  let first: string | null = null
  let last: string | null = null
  for (const d of dates) {
    if (first === null || d < first) first = d
    if (last === null || d > last) last = d
  }
  return { dates, first, last }
}

/**
 * The pair decision on precomputed facts — the same outcome as the old
 * per-pair recomputation. The range check is a pure pre-filter: two
 * rows whose occurrence ranges are disjoint cannot share a date, so
 * skipping them changes nothing; every other pair falls through to the
 * set-intersection test the recomputation performed. (occurrences() is
 * capped per row, so a row's first/last here are its first/last INSIDE
 * the window — exactly the dates the old test compared.)
 */
export function dedupeSharesDate(a: DedupeRowFacts, b: DedupeRowFacts): boolean {
  if (a.first === null || b.first === null) return false
  if (a.last! < b.first || b.last! < a.first) return false
  const [small, big] = a.dates.size <= b.dates.size ? [a.dates, b.dates] : [b.dates, a.dates]
  for (const d of small) if (big.has(d)) return true
  return false
}

const sharesDate = (a: RecurringShape, b: RecurringShape, city: string) => {
  const [from, to] = windowFor(city)
  return dedupeSharesDate(dedupeRowFacts(a, from, to), dedupeRowFacts(b, from, to))
}

/**
 * The prior one-off a cross-run weekly draft converts into the series
 * listing (see planBucketDrafts). Re-checked at upsert time: it must
 * still be the live, unlinked, approved listing the plan saw — if a
 * later run linked or moderated it meanwhile, the draft falls through
 * to a fresh create and the dedupe tail sorts the copies out.
 */
async function convertibleListing(id: string, startTime: string) {
  return withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.findFirst({ where: { id, duplicateOfId: null, status: 'APPROVED', recurrence: 'NONE', flags: { has: 'IMPORTED' }, startTime }, select: { id: true, status: true } }))
}

/** An earlier import of the same event (old per-row key) is reused instead of creating another copy. */
async function adoptable(title: string, suburb: string, city: string, startTime: string, d: Draft) {
  const rows = await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.findMany({
    where: { title, city, startTime, recurrence: d.recurrence, duplicateOfId: null, flags: { has: 'IMPORTED' } },
    select: { id: true, status: true, title: true, suburb: true, city: true, startDate: true, endDate: true, recurrence: true, recurUntil: true },
    orderBy: { updatedAt: 'desc' }, take: 20,
  }))
  const k = localDupKey({ title, suburb, city })
  return rows.find((x) => localDupKey(x) === k && sharesDate(x, d, city)) ?? null
}

/** Wall-clock brake for the dedupe grouping phase: a synchronous loop cannot be raced, so it polices itself. */
export const DEDUPE_GROUPING_BRAKE_MS = 20_000
/** How often (in candidate rows examined) the grouping loop checks its brake. */
export const DEDUPE_BRAKE_CHECK_EVERY = 256

export interface DedupeGroupRow extends RecurringShape {
  id: string; title: string; suburb: string; city: string; startTime: string
  sourceName: string | null; updatedAt: Date
}

export interface DedupeGrouping {
  /** Kept listing id → ids to link to it, in decision order. */
  links: Map<string, string[]>
  /** True when the brake stopped grouping early; unexamined groups stay unlinked for the next run. */
  braked: boolean
  /** Candidate-pair comparisons performed — the phase's cost unit. */
  comparisons: number
  /** Distinct dedupe keys seen. */
  groupCount: number
  /** The five largest groups by the dedupe key, largest first. */
  topGroups: { key: string; size: number }[]
}

/**
 * The dedupe grouping phase, extracted from dedupeLocalListings so it
 * is testable without a database: group rows by the dedupe key, sort
 * each group (organiser submissions first — a null sourceName sorts
 * ahead of an import's — then most recently refreshed), and link every
 * row that shares a date with an already-kept row to that row.
 *
 * Decisions are identical to the inline grouping this replaces: same
 * key, same sort, same kept/twin walk, with pair decisions read from
 * precomputed facts instead of recomputed per pair (see
 * dedupeSharesDate). The one behavioural addition is the brake: the
 * phase is pure synchronous code, so no statement race, budget timer
 * or alive canary can interrupt it — on 2026-11-29 it ran past the
 * platform's 300s kill on four consecutive hourly runs. Every
 * DEDUPE_BRAKE_CHECK_EVERY candidate rows it checks the clock, and
 * past DEDUPE_GROUPING_BRAKE_MS it stops: links already decided stand
 * (they are the decisions an unbraked run would make for those rows),
 * unexamined groups simply stay unlinked, and the next run redoes the
 * phase from the same scan — dedupe is idempotent across runs, so
 * abandoning a phase mid-way defers its outcomes rather than changing
 * the decisions for any row it did examine. (Across runs the usual
 * resumable-dedupe caveat applies, as it already did to the linking
 * loop's budget brake: the 180-day window slides and rows expire, so
 * a pair deferred long enough may never be compared — the brake does
 * not create that exposure, it inherits it.) Callers that precompute
 * facts in front of the grouping can pass opts.startedAt so the brake
 * covers the whole phase, precompute included.
 */
export function groupDedupeRows<T extends DedupeGroupRow>(rows: readonly T[], facts: ReadonlyMap<string, DedupeRowFacts>, opts: { brakeMs?: number; now?: () => number; startedAt?: number } = {}): DedupeGrouping {
  const brakeMs = opts.brakeMs ?? DEDUPE_GROUPING_BRAKE_MS
  const now = opts.now ?? Date.now
  const startedAt = opts.startedAt ?? now()
  const groups = new Map<string, T[]>()
  for (const r of rows) { const k = `${localDupKey(r)}|${r.startTime}`; const g = groups.get(k); if (g) g.push(r); else groups.set(k, [r]) }
  const topGroups = [...groups.entries()].map(([key, list]) => ({ key, size: list.length })).sort((a, b) => b.size - a.size).slice(0, 5)
  const links = new Map<string, string[]>()
  let comparisons = 0
  let examined = 0
  let braked = false
  outer: for (const list of groups.values()) {
    if (list.length < 2) continue
    list.sort((a, b) => Number(a.sourceName != null) - Number(b.sourceName != null) || b.updatedAt.getTime() - a.updatedAt.getTime())
    const kept: T[] = []
    for (const r of list) {
      examined++
      if (examined % DEDUPE_BRAKE_CHECK_EVERY === 0 && now() - startedAt > brakeMs) { braked = true; break outer }
      const rf = facts.get(r.id)!
      const twin = kept.find((k) => { comparisons++; return dedupeSharesDate(facts.get(k.id)!, rf) })
      if (twin) { const arr = links.get(twin.id); if (arr) arr.push(r.id); else links.set(twin.id, [r.id]) }
      else kept.push(r)
    }
  }
  return { links, braked, comparisons, groupCount: groups.size, topGroups }
}

/**
 * Hides repeat copies of the same live listing (same title, suburb, city and start time on a shared date).
 * Organiser submissions win over imports, then the most recently refreshed row. Copies are linked via duplicateOfId, never deleted.
 */
export async function dedupeLocalListings(): Promise<{ linked: number; braked: boolean }> {
  const rows = await withStatementTimeout(SCAN_STATEMENT_TIMEOUT_MS, (db) => db.localListing.findMany({
    where: { status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() } },
    select: { id: true, title: true, suburb: true, city: true, startTime: true, startDate: true, endDate: true, recurrence: true, recurUntil: true, sourceName: true, updatedAt: true },
    take: 5000,
  }))
  console.log('[local-import] dedupe scan:', rows.length, 'approved listings')
  // One clock for the whole synchronous phase — fact precompute plus
  // grouping — so neither half can hold the invocation the way the
  // unbraked grouping did on 2026-11-29.
  const phaseStartedAt = Date.now()
  // Group first (cheap), then compute facts only for rows that can
  // ever be compared: members of multi-row groups. The old code never
  // computed occurrences for singleton rows at all, and computing them
  // for all 5000 scanned rows would put new work in front of the
  // brake; the precompute below is scoped to candidates and checks
  // the same brake every DEDUPE_BRAKE_CHECK_EVERY rows.
  const keyOf = (r: (typeof rows)[number]) => `${localDupKey(r)}|${r.startTime}`
  const groupSizes = new Map<string, number>()
  for (const r of rows) groupSizes.set(keyOf(r), (groupSizes.get(keyOf(r)) ?? 0) + 1)
  // The group census prints before any braked phase, so even a run
  // that defers its dedupe still reports the group responsible.
  const topGroups = [...groupSizes.entries()].map(([key, size]) => ({ key, size })).sort((a, b) => b.size - a.size).slice(0, 5)
  if (topGroups.length) console.log('[local-import] dedupe top groups:', topGroups.map((g) => `${g.key} ×${g.size}`).join('; '))
  const facts = new Map<string, DedupeRowFacts>()
  const windows = new Map<string, readonly [string, string]>()
  let factsExamined = 0
  for (const r of rows) {
    if ((groupSizes.get(keyOf(r)) ?? 0) < 2) continue
    factsExamined++
    if (factsExamined % DEDUPE_BRAKE_CHECK_EVERY === 0 && Date.now() - phaseStartedAt > DEDUPE_GROUPING_BRAKE_MS) {
      console.log('[local-import] dedupe grouping: BRAKED during fact precompute after', facts.size, 'of', factsExamined, 'candidate rows in', `${Date.now() - phaseStartedAt}ms — dedupe deferred to the next run`)
      return { linked: 0, braked: true }
    }
    let w = windows.get(r.city)
    if (!w) { w = windowFor(r.city); windows.set(r.city, w) }
    facts.set(r.id, dedupeRowFacts(r, w[0], w[1]))
  }
  const grouping = groupDedupeRows(rows, facts, { startedAt: phaseStartedAt })
  const { links } = grouping
  console.log('[local-import] dedupe grouping:', rows.length, 'listings,', grouping.groupCount, 'keys,', grouping.comparisons, 'comparisons,', `${Date.now() - phaseStartedAt}ms${grouping.braked ? ` — BRAKED at ${DEDUPE_GROUPING_BRAKE_MS}ms: remaining groups left unlinked for the next run` : ''}`)
  console.log('[local-import] dedupe:', rows.length, 'approved listings,', links.size, 'duplicate groups')
  let n = 0
  let linked = 0
  for (const [canon, ids] of links) {
    // Internal brake: linking is idempotent and resumable, so a run out of
    // budget stops here and leaves the remaining groups for the next run
    // instead of running a sequential update per group without limit.
    if (yieldIfBudget('local dedupe')) {
      console.log('[local-import] dedupe stopped at time budget:', linked, 'of', links.size, 'groups linked')
      break
    }
    const res = await withStatementTimeout(WRITE_STATEMENT_TIMEOUT_MS, (db) => db.localListing.updateMany({ where: { id: { in: ids } }, data: { duplicateOfId: canon } }))
    n += res.count
    linked++
  }
  console.log('[local-import] dedupe finished:', n, 'copies linked')
  return { linked: n, braked: grouping.braked }
}
