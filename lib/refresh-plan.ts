/**
 * Listings refresh is split so no invocation approaches the 300s function limit.
 * Cadence (owner decision, 1 Jan 2027, while not live to the
 * public): one burst every 48 hours at 20:02-20:31 UTC, gated by
 * epoch day-parity in the routes (lib/refresh-cadence). The burst
 * shape below is unchanged; only its frequency dropped. Revert
 * to the tiered cadence at the live-domain move (see
 * lib/refresh-cadence and docs/ops.md).
 * Source chunks run two minutes apart inside the burst hour. Finalize is minute 23 so
 * Popular regulars (minute 18) and Brisbane City Council (minute 20) each finish
 * their own invocation before the cycle is assessed. A slow regulars run must
 * not delay the council feed past that assessment.
 * The listings burst ends at minute 23. Finalize can keep writing for 150s,
 * so minute 24 is still inside that write. The suburb-totals warm is its own
 * chunk at minute 29 — after finalize's latest possible end (minute 23 plus
 * the 300s function limit) and before price lookup — so no finalize post-step
 * can starve it. The local import is its own chunk at minute 25: it used to
 * be a finalize post-step whose queries had no statement timeouts and whose
 * listing-page fetches ignored the budget, and on a saturated cycle it held
 * the finalize invocation until the platform killed it at 300s, so
 * retirement, the image pass and cache invalidation never ran. On its own
 * it no longer waits for finalize: on a slow cycle the two invocations
 * overlap and share the job pool, which the import's statement timeouts
 * and budget gates are there to survive, and its job cursor makes a
 * stopped run resumable the next hour. Price lookup is not one of these chunks. It runs at
 * minute 31, after that budget, and still leaves 30 minutes idle so Neon
 * can suspend before the next hour.
 * Events are refreshed once per 48-hour burst; past events hide at read time between bursts.
 * Source budgets stay at or under 220s so the log write still fits.
 */
import { isMoshtixPause } from '@/lib/moshtix-refresh'

export const REFRESH_CYCLE_WINDOW_MS = 40 * 60 * 1000
/**
 * Other hourly jobs that stay inside the same awake window as the listings burst.
 * 22 is sponsorships, 24 is owner alerts, 31 is price lookup (after finalize)
 * and the synthetic checks, which share that minute: the checks probe the
 * warmed state of the public pages, so they run after the totals warm has
 * refilled what finalize's invalidation dropped — at minute 28 the Sydney
 * probe landed in that gap and paid the counts walk itself, past its budget.
 */
export const HOURLY_SIDE_MINUTES = [22, 24, 31] as const
/** Stop starting another source once an HTTP invocation has been running this long. */
export const REFRESH_INVOCATION_BUDGET_MS = 240_000
/** Headroom under the 300s limit for the status write. */
export const SOURCE_BUDGET_MAX_MS = 220_000
/**
 * The quality pass is finalize's only post-step. The cycle row is written
 * before it, and it stays well under the 300s function limit: a slow quality
 * pass must not be what keeps the cycle from being recorded.
 */
export const QUALITY_PASS_BUDGET_MS = 70_000
/** Wall clock for finalize's post-step, including the gap before the response. */
export const FINALIZE_POST_BUDGET_MS = 150_000
const POST_STEP_TAIL_MS = 5_000

/**
 * The local import runs as its own cron chunk (minute 25), in an invocation
 * whose only job is the import. It used to share finalize's envelope as a
 * 40s post-step whose budget was a non-cancelling race: a saturated query
 * or a slow listing page could hold the whole finalize invocation until
 * the platform killed it. On its own, the wall clock only has to cover
 * the import walk itself, with margin under the 300s limit for the
 * heartbeat and response after it — the same 220s ceiling source budgets
 * stay under so the log write still fits.
 */
export const LOCAL_IMPORT_BUDGET_MS = 220_000

/**
 * The suburb-totals warm runs as its own cron chunk (minute 29), in an
 * invocation whose only job is the warm: invalidate the cached fills,
 * then recompute them. It used to end finalize, where the steps before
 * it could already draw ~205s of the 300s function limit in the worst
 * case (the 150s post-step wall, retirement's 30s, the image pass's
 * 25s) — and because that budget was a cap on what was left rather
 * than a reservation, a saturated cycle could starve the warm
 * entirely. On its own, the warm's wall clock only has to cover the
 * walk itself, with margin under the 300s limit for the invalidation
 * before it and the heartbeat and response after it.
 */
export const TOTALS_WARM_BUDGET_MS = 240_000
/**
 * One city's share of the warm. Sydney's totals scan is the only one
 * near the edge (dozens of chunks); the other cities are a handful of
 * chunks each. A city whose chunk loses its statement race fails in
 * about that race's budget (25s in the warm), well inside this cap —
 * the cap binds only a scan whose chunks all succeed slowly.
 */
export const TOTALS_WARM_CITY_BUDGET_MS = 120_000
/**
 * One city's share of the warm's second phase, the suburb-list walk.
 * A suburbs fill is a single statement raced at the warm's 25s, so a
 * city needs that race plus slack for the cache write — never the
 * totals' 120s, which exists for a two-statement read whose chunks
 * can each be slow. The walk itself gets only what the totals walk
 * leaves of TOTALS_WARM_BUDGET_MS: the lists are the deferrable
 * output, the totals are not (see warmSuburbTotals in refresh.ts).
 */
export const SUBURB_LIST_WARM_CITY_BUDGET_MS = 30_000
/**
 * The smallest leftover of the warm's wall clock worth starting the
 * suburb-list walk with: one city's full offer. A phase that starts
 * with less than a whole city budget can only make attempts whose
 * 25s statement race plus the budget's 2s grace cannot land inside
 * what they were offered — recorded failures and abandoned SQL, in
 * exactly the saturated conditions that leave slices small. At one
 * full city budget, at least the lead city gets a real attempt.
 * Below the floor the phase is skipped and the skip is logged
 * instead of burning the tail of the envelope on futile attempts.
 */
export const SUBURB_LIST_WARM_MIN_SLICE_MS = 30_000
/**
 * Phase three of the totals warm: the city/topic landing data,
 * the guide pages' own lists, filled through landingData's data
 * cache on the wall the totals and list walks leave. The fill is
 * warm-only, so a warm that never reaches this phase leaves
 * renders serving last-good lists (fallback-day entries) or the
 * degraded form — the page's primary content, which is why this
 * phase runs ahead of the counts and the model, whose absence
 * degrades navigation only. A city's share covers its topics
 * two at a time, each gather raced at the warm's 25s: the cap
 * binds only a city whose gathers all succeed slowly or lose
 * their races in sequence. The minimum slice is one full city
 * budget, for the same reason as the lists': less cannot land
 * even the lead city.
 */
export const LANDING_WARM_CITY_BUDGET_MS = 60_000
export const LANDING_WARM_MIN_SLICE_MS = 60_000
/**
 * Phase four of the totals warm: the topic totals the guide pages
 * print as counts, filled through topicTotal's data cache on the
 * wall the totals and list walks leave. The counts are deferrable
 * in the same way the lists are — renders fill a missing entry
 * themselves and a stale one serves while it revalidates — so the
 * phase takes only leftover wall, at the lists' per-city budget:
 * a city's topic totals are a set of narrowed gathers, none of
 * them the full two-statement suburb read the totals' 120s exists
 * for. The minimum slice is one full city budget, for the same
 * reason as the lists': less cannot land even the lead city.
 */
export const TOPIC_TOTALS_WARM_CITY_BUDGET_MS = 30_000
export const TOPIC_TOTALS_WARM_MIN_SLICE_MS = 30_000
/**
 * Phase five of the totals warm: the city guide models, filled through
 * cityGuideModel's data cache on the wall the earlier phases leave. A
 * model refill is one full-city inventory read plus the guide
 * evaluation — the largest single read a guide render can be made to
 * pay — so the phase moves that cost into the warm, where the totals
 * and counts already live: with the model's data-cache window on the
 * same hourly cadence (WARMED_READ_REVALIDATE_SECONDS in seo-server),
 * a warmed model serves every render until the next warm instead of
 * going stale ten minutes in and charging the refill to the next
 * render. The per-city budget is two of the warm's 25s statement
 * races plus slack: the slowest observed refill (Melbourne, 16s
 * under the refresh burst) lands well inside it, and the cap binds
 * only a refill whose reads all succeed slowly. The minimum slice
 * is one full city budget, for the same reason as the lists': less
 * cannot land even the lead city.
 */
export const GUIDE_MODEL_WARM_CITY_BUDGET_MS = 60_000
export const GUIDE_MODEL_WARM_MIN_SLICE_MS = 60_000

/**
 * Per-phase reserves inside the warm's 240s envelope: each
 * phase's slice is capped so the minimum slices of the phases
 * behind it survive, instead of phase one (or the suburb
 * lists) eating the whole envelope and landing/topic/model
 * never starting. The reserved minimums are the phases' own
 * min slices (one full city budget each): landing 60s + topic
 * totals 30s + guide models 60s = 150s reserved behind phase
 * one, so phase one is capped at 90s of the 240s. The suburb
 * lists are deferrable and reserve nothing; they take only
 * what phase one leaves above the same reserve. A phase that
 * finishes early hands its unused wall to the phases behind
 * it — the cap is a ceiling, not an allocation.
 */
export const WARM_LANDING_RESERVE_MS = LANDING_WARM_MIN_SLICE_MS
export const WARM_TOPIC_RESERVE_MS = TOPIC_TOTALS_WARM_MIN_SLICE_MS
export const WARM_MODEL_RESERVE_MS = GUIDE_MODEL_WARM_MIN_SLICE_MS
export const WARM_PHASE_ONE_CAP_MS = TOTALS_WARM_BUDGET_MS - WARM_LANDING_RESERVE_MS - WARM_TOPIC_RESERVE_MS - WARM_MODEL_RESERVE_MS

/** A phase's slice: what is left of the envelope, minus the reserves behind it, never negative. */
export function warmPhaseSliceMs(leftMs: number, reserveBehindMs: number): number {
  return Math.max(0, leftMs - reserveBehindMs)
}

/**
 * Budget for finalize's quality pass, or null when starting it would run
 * past the finalize ceiling.
 */
export function postStepBudget(elapsedMs: number): number | null {
  const left = FINALIZE_POST_BUDGET_MS - elapsedMs
  if (left <= POST_STEP_TAIL_MS) return null
  return Math.min(QUALITY_PASS_BUDGET_MS, left - POST_STEP_TAIL_MS)
}

export type RefreshChunk = {
  id: string
  /** Minute past the burst hour (20 UTC). Cron fires daily; the route gate runs it every second day. */
  minute: number
  budgetMs: number
  sources?: string[]
  finalize?: boolean
  warm?: boolean
  localImport?: boolean
}

export const REFRESH_CHUNKS: RefreshChunk[] = [
  { id: 'ticketmaster', minute: 2, budgetMs: 200_000, sources: ['Ticketmaster'] },
  { id: 'frontier', minute: 4, budgetMs: 70_000, sources: ['Frontier Touring'] },
  { id: 'city-of-sydney', minute: 6, budgetMs: SOURCE_BUDGET_MAX_MS, sources: ['City of Sydney'] },
  { id: 'humanitix', minute: 8, budgetMs: 90_000, sources: ['Humanitix'] },
  { id: 'moshtix', minute: 10, budgetMs: SOURCE_BUDGET_MAX_MS, sources: ['Moshtix'] },
  { id: 'oztix', minute: 12, budgetMs: SOURCE_BUDGET_MAX_MS, sources: ['Oztix'] },
  { id: 'ticketek', minute: 14, budgetMs: 160_000, sources: ['Ticketek'] },
  { id: 'eventbrite', minute: 16, budgetMs: SOURCE_BUDGET_MAX_MS, sources: ['Eventbrite'] },
  { id: 'popular-regulars', minute: 18, budgetMs: 100_000, sources: ['Popular regulars'] },
  { id: 'brisbane', minute: 20, budgetMs: 100_000, sources: ['Brisbane City Council'] },
  { id: 'finalize', minute: 23, budgetMs: FINALIZE_POST_BUDGET_MS, finalize: true },
  { id: 'local-import', minute: 25, budgetMs: LOCAL_IMPORT_BUDGET_MS, localImport: true },
  { id: 'totals-warm', minute: 29, budgetMs: TOTALS_WARM_BUDGET_MS, warm: true },
]

/** Minutes from the end of the burst until the next hour's first chunk. */
export function burstIdleMinutes(activityMinutes: number[], nextStart: number): number {
  const last = Math.max(...activityMinutes)
  return nextStart + 60 - (last + 1)
}

export function chunkById(id: string): RefreshChunk | null {
  return REFRESH_CHUNKS.find((c) => c.id === id) ?? null
}

export function sourceLogStatus(name: string) {
  return `source:${name}`
}

/** A source that stopped early still saved what it had. That is not a hard failure. */
export function isBudgetSkip(error: string | null | undefined) {
  return !!error && /time budget/i.test(error)
}

/**
 * A partial refresh. The time budget ran out, or Moshtix paused after a transient
 * upstream error once it had already saved events. Not a fault by itself.
 */
export function isPartialRefresh(error: string | null | undefined) {
  return isBudgetSkip(error) || isMoshtixPause(error)
}

export type SweepProgress = { continuation: boolean; more: boolean; sweepId: string | null }

const SWEEP_MARK = /\[sweep:(continued\+more|continued|more)(?:\s+id=([a-z0-9]+))?\]/i

function cleanSweepId(id: string | null | undefined): string | null {
  if (!id || !/^[a-z0-9]+$/i.test(id)) return null
  return id.toLowerCase()
}

/** Remember that a run resumed a sweep, or stopped with more of it left. Not a failure. */
export function sweepToken(flags: { continuation?: boolean; more?: boolean; sweepId?: string | null }): string | null {
  const body = flags.continuation && flags.more ? 'continued+more' : flags.continuation ? 'continued' : flags.more ? 'more' : null
  if (!body) return null
  const id = cleanSweepId(flags.sweepId)
  return id ? `[sweep:${body} id=${id}]` : `[sweep:${body}]`
}

/** Attach a sweep mark to a log error. A chunk with no real error is stored as the mark alone. */
export function withSweepMark(error: string | null, flags: { continuation?: boolean; more?: boolean; sweepId?: string | null }): string | null {
  const mark = sweepToken(flags)
  if (!mark) return error
  if (!error) return mark
  if (SWEEP_MARK.test(error)) return error
  return `${error} ${mark}`
}

export function readSweepMark(error: string | null | undefined): SweepProgress & { marked: boolean } {
  const match = error?.match(SWEEP_MARK)
  if (!match) return { continuation: false, more: false, sweepId: null, marked: false }
  const sweepId = cleanSweepId(match[2])
  const kind = match[1].toLowerCase()
  if (kind === 'continued+more') return { continuation: true, more: true, sweepId, marked: true }
  if (kind === 'continued') return { continuation: true, more: false, sweepId, marked: true }
  return { continuation: false, more: true, sweepId, marked: true }
}

/** Failure text with the sweep mark removed. Null when the log is only sweep progress. */
export function refreshFailure(errors: string | null | undefined): string | null {
  if (!errors) return null
  const stripped = errors.replace(SWEEP_MARK, '').replace(/\s+/g, ' ').trim()
  return stripped || null
}

/**
 * Flags stored on a finished source log.
 * A Moshtix pause already says the next run continues, so it counts as an open chunk
 * even when it was written before sweep marks existed.
 * A log with no mark and no pause is unmarked: an ordinary one-shot run, or a legacy chunk.
 */
export function sweepFlagsFromLog(errors: string | null | undefined): SweepProgress & { unmarked: boolean } {
  const mark = readSweepMark(errors)
  const pause = isMoshtixPause(errors)
  if (mark.marked || pause) {
    return { continuation: mark.continuation, more: mark.more || pause, sweepId: mark.sweepId, unmarked: false }
  }
  return { continuation: false, more: false, sweepId: null, unmarked: true }
}

/** Keep sweep progress on a thrown error so the refresh log can record the chunk. */
export function attachSweepProgress(err: unknown, progress: { continuation: boolean; more: boolean; sweepId?: string | null }): Error {
  const error = err instanceof Error ? err : new Error(String(err))
  ;(error as Error & { sweepProgress?: SweepProgress }).sweepProgress = {
    continuation: progress.continuation === true,
    more: progress.more === true,
    sweepId: cleanSweepId(progress.sweepId),
  }
  return error
}

export function readSweepProgress(err: unknown): SweepProgress | null {
  if (!err || typeof err !== 'object' || !('sweepProgress' in err)) return null
  const progress = (err as { sweepProgress?: Partial<SweepProgress> }).sweepProgress
  if (!progress) return null
  return {
    continuation: progress.continuation === true,
    more: progress.more === true,
    sweepId: cleanSweepId(progress.sweepId),
  }
}

export type CycleLog = {
  status: string
  endedAt: Date | null
  errors: string | null
  eventsAdded: number
  startedAt: Date
}

export type CycleAssessment = {
  /**
   * Every chunk finished, and hard failures are not a majority
   * of sources. A mostly-failed burst is a failed cycle: at the
   * 48-hour cadence it must surface to the 54-hour refresh-stale
   * alert (which keys on the last `completed` cycle) instead of
   * stamping success and waiting two days for the next attempt.
   * One or two sources down still completes — the volume/pause
   * alerts own single-source failure.
   */
  ok: boolean
  missing: string[]
  failed: string[]
  warned: string[]
  eventsAdded: number
}

/**
 * Overall success means every source chunk finished this cycle
 * and hard failures stayed a minority. One hard failure, or a
 * source that stopped early after saving events, still counts:
 * the run completed. A chunk that never reported, or a burst
 * where most sources hard-failed, does not.
 */
export function assessRefreshCycle(logs: CycleLog[], sourceNames: string[]): CycleAssessment {
  const missing: string[] = []
  const failed: string[] = []
  const warned: string[] = []
  let eventsAdded = 0
  for (const name of sourceNames) {
    const row = logs
      .filter((l) => l.status === sourceLogStatus(name) && l.endedAt)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0]
    if (!row) {
      missing.push(name)
      continue
    }
    eventsAdded += row.eventsAdded ?? 0
    const failure = refreshFailure(row.errors)
    if (!failure) continue
    if (isPartialRefresh(failure)) warned.push(name)
    else failed.push(name)
  }
  const mostlyHardFailed = sourceNames.length > 0 && failed.length * 2 > sourceNames.length
  return { ok: missing.length === 0 && !mostlyHardFailed, missing, failed, warned, eventsAdded }
}

/**
 * Whether a finished chunk may stamp its success heartbeat.
 * The heartbeat is the watchdog's "this job finished" signal
 * (54-hour limit at the 48-hour cadence): a chunk whose work
 * hard-failed must not stamp it, or a burst where most sources
 * fail reads as healthy for two days. Budget stops and Moshtix
 * pauses are partial runs that saved what they had — they
 * stamp. A deliberately paused source stamps: the pause is the
 * recorded outcome of a failure streak the volume/pause alerts
 * already own, and withholding would double-report it as a
 * job that never ran. Finalize stamps only on an ok cycle
 * (cycleOk), so a mostly-failed burst ages both the finalize
 * heartbeat and the last-completed-cycle clock the 54-hour
 * alerts watch.
 */
export function chunkHeartbeatDue(result: { errors: string[]; cycleOk?: boolean }): boolean {
  // Finalize is judged by its cycle alone: its error list
  // carries the source chunks' failures, which withhold those
  // chunks' heartbeats, not finalize's.
  if (result.cycleOk !== undefined) return result.cycleOk
  return result.errors.every((error) => {
    const failure = refreshFailure(error)
    return !failure || isPartialRefresh(failure) || /: paused;/.test(failure)
  })
}
