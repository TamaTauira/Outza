import { prisma, runWithJobPrisma } from '@/lib/prisma'
import { writeHeartbeat } from '@/lib/job-watermark'
import { runRetirementPass, RETIREMENT_PASS_BUDGET_MS } from '@/lib/retirement'
import { runLinkHealthPass, LINK_HEALTH_BUDGET_MS } from '@/lib/link-health'
import { runEventImageOrphanPass, EVENT_IMAGE_ORPHAN_BUDGET_MS } from '@/lib/event-image-orphans'
import { fetchTicketmasterEvents } from '@/lib/ticketmaster'
import { fetchEventbriteEvents } from '@/lib/sources/eventbrite'
import { fetchFrontierEvents, fetchCityOfSydneyEvents, fetchHumanitixEvents } from '@/lib/sources/promoters'
import { runQualityPass } from '@/lib/quality-pass'
import { fetchCuratedEvents } from '@/lib/sources/curated'
import { fetchBrisbaneCouncilEvents } from '@/lib/sources/brisbane-council'
import { recordQualityAlert, retireVolumeFault, sourceVolumeSignal, sweepRunFromLog, volumeDropDetail } from '@/lib/source-health'
import { runImagePass } from '@/lib/images/runner'
import { importLocalFromBoard } from '@/lib/local-import'
import { fetchMoshtixEvents, fetchOztixEvents, fetchTicketekEvents } from '@/lib/sources/ticketing'
import { runWithSourceBudget, sourceOverBudget } from '@/lib/source-budget'
import { CITIES, type CityDef } from '@/lib/cities'
import {
  REFRESH_CHUNKS,
  REFRESH_CYCLE_WINDOW_MS,
  REFRESH_INVOCATION_BUDGET_MS,
  LOCAL_IMPORT_BUDGET_MS,
  SOURCE_BUDGET_MAX_MS,
  TOTALS_WARM_BUDGET_MS,
  TOTALS_WARM_CITY_BUDGET_MS,
  SUBURB_LIST_WARM_CITY_BUDGET_MS,
  SUBURB_LIST_WARM_MIN_SLICE_MS,
  LANDING_WARM_CITY_BUDGET_MS,
  LANDING_WARM_MIN_SLICE_MS,
  TOPIC_TOTALS_WARM_CITY_BUDGET_MS,
  TOPIC_TOTALS_WARM_MIN_SLICE_MS,
  GUIDE_MODEL_WARM_CITY_BUDGET_MS,
  GUIDE_MODEL_WARM_MIN_SLICE_MS,
  WARM_LANDING_RESERVE_MS,
  WARM_MODEL_RESERVE_MS,
  WARM_PHASE_ONE_CAP_MS,
  WARM_TOPIC_RESERVE_MS,
  warmPhaseSliceMs,
  assessRefreshCycle,
  postStepBudget,
  chunkById,
  isPartialRefresh,
  readSweepProgress,
  refreshFailure,
  sourceLogStatus,
  withSweepMark,
} from '@/lib/refresh-plan'

/** A listings fetch. A resumable source returns sweep flags; every other source returns a count. */
export type SourceFetchResult = { saved: number; continuation?: boolean; more?: boolean; sweepId?: string | null }

const SOURCES: [string, () => Promise<number | SourceFetchResult>][] = [
  ['Ticketmaster', fetchTicketmasterEvents],
  ['Frontier Touring', fetchFrontierEvents],
  ['City of Sydney', fetchCityOfSydneyEvents],
  ['Humanitix', fetchHumanitixEvents],
  ['Moshtix', fetchMoshtixEvents],
  ['Oztix', fetchOztixEvents],
  ['Ticketek', fetchTicketekEvents],
  ['Eventbrite', fetchEventbriteEvents],
  ['Popular regulars', fetchCuratedEvents],
  ['Brisbane City Council', fetchBrisbaneCouncilEvents],
]

/** Display names in run order. Match is case-insensitive. */
export const SOURCE_NAMES = SOURCES.map(([name]) => name)

export { REFRESH_CHUNKS, chunkById, assessRefreshCycle }

export type RefreshResult = {
  eventsAdded: number
  errors: string[]
  sourcesRun: string[]
  /** Set on the finalize chunk. True when every source chunk finished and hard failures stayed a minority. */
  cycleOk?: boolean
  /** Set on the local-import chunk: the cursor window still has work (lib/ingest-drain). */
  more?: boolean
  /** Set on the local-import chunk: this invocation moved the window, so chaining is not a hot loop. */
  progress?: boolean
}

export type RefreshSourcesOptions = {
  /** Display names to run. Omit for every source, unless `finalize` is set with no names (post-steps only). */
  sources?: string[]
  /** Run the quality pass, then record the cycle outcome. */
  finalize?: boolean
  /** Write one finished log per source. The cycle log is only written by finalize. */
  chunk?: boolean
  /** Do not start another source after this much wall time. HTTP routes set this. */
  invocationBudgetMs?: number
}

const inflight = new Map<string, Promise<RefreshResult>>()

function normalise(name: string) {
  return name.trim().toLowerCase()
}

function budgetFor(name: string) {
  return REFRESH_CHUNKS.find((c) => c.sources?.includes(name))?.budgetMs ?? SOURCE_BUDGET_MAX_MS
}

function assertChunksCoverSources() {
  const listed = REFRESH_CHUNKS.flatMap((c) => c.sources ?? [])
  const missing = SOURCE_NAMES.filter((n) => !listed.includes(n))
  const extra = listed.filter((n) => !SOURCE_NAMES.includes(n))
  if (missing.length || extra.length || listed.length !== SOURCE_NAMES.length) {
    throw new Error(`Refresh chunks drifted from sources. missing=${missing.join(',')} extra=${extra.join(',')}`)
  }
}

/**
 * Run named sources, or every source when no filter is given.
 * A `finalize` call with no source filter runs the quality pass and the cycle log.
 * Identical in-flight work in this process is shared. Different chunks are not.
 * The run uses the job Prisma client so event-page reads keep the interactive pool.
 */
export function refreshSources(opts: RefreshSourcesOptions = {}): Promise<RefreshResult> {
  const key = `${opts.chunk ? 'chunk' : 'full'}|${opts.finalize ? 'fin' : ''}|${(opts.sources ?? []).map(normalise).sort().join(',')}`
  const existing = inflight.get(key)
  if (existing) return existing
  const job = runWithJobPrisma(() => execute(opts)).finally(() => {
    inflight.delete(key)
  })
  inflight.set(key, job)
  return job
}

/** One cron chunk: a single source, the finalize step, the local import, or the totals warm. */
export function runRefreshChunk(id: string) {
  assertChunksCoverSources()
  const chunk = chunkById(id)
  if (!chunk) return Promise.reject(new Error(`Unknown refresh chunk: ${id}`))
  if (chunk.finalize) return refreshSources({ finalize: true, chunk: true })
  if (chunk.warm) return runWithJobPrisma(() => runTotalsWarm())
  if (chunk.localImport) return runWithJobPrisma(() => runLocalImport())
  return refreshSources({ sources: chunk.sources, chunk: true, invocationBudgetMs: REFRESH_INVOCATION_BUDGET_MS })
}

/** Runs every source sequentially, then the quality pass. Concurrent callers share the same run. */
export function refreshAllSources() {
  return refreshSources()
}

async function noteSourceOutcome(name: string, error: string | null) {
  const { noteSourceFailure, noteSourceSuccess } = await import('@/lib/ops/source-pause')
  if (!error) await noteSourceSuccess(name)
  else if (!isPartialRefresh(error)) await noteSourceFailure(name, error)
}

function readSourceRun(value: number | SourceFetchResult | null, fallbackSaved: number, error: Error | null) {
  if (value && typeof value === 'object') {
    return {
      saved: value.saved,
      continuation: value.continuation === true,
      more: value.more === true,
      sweepId: value.sweepId ?? null,
    }
  }
  const progress = readSweepProgress(error)
  return {
    saved: typeof value === 'number' ? value : fallbackSaved,
    continuation: progress?.continuation === true,
    more: progress?.more === true,
    sweepId: progress?.sweepId ?? null,
  }
}

async function runNamed(name: string, fn: () => Promise<number | SourceFetchResult>, budgetMs: number) {
  const run = await runWithSourceBudget(name, budgetMs, fn)
  const outcome = readSourceRun(run.value, run.saved, run.error)
  const added = outcome.saved
  const error = run.error
    ? `${name}: ${run.error.message}`
    : run.timedOut
      ? `${name}: time budget reached after saving ${added} events`
      : null
  if (error) console.error(`[refresh] ${name} finished with ${added} events: ${error}`)
  else console.log(`[refresh] ${name} finished: ${added} events`)
  return { added, error, continuation: outcome.continuation, more: outcome.more, sweepId: outcome.sweepId }
}

async function execute(opts: RefreshSourcesOptions): Promise<RefreshResult> {
  assertChunksCoverSources()
  const requested = (opts.sources ?? []).map((s) => s.trim()).filter(Boolean)
  const hasFilter = requested.length > 0
  if (opts.finalize && !hasFilter) return finalizeCycle()

  const log = opts.chunk ? null : await prisma.refreshLog.create({ data: {} })
  let total = 0
  const errors: string[] = []
  const wanted = new Set(requested.map(normalise))
  const known = new Set(SOURCE_NAMES.map(normalise))
  const selected = hasFilter ? SOURCES.filter(([name]) => wanted.has(normalise(name))) : SOURCES
  const runPost = opts.finalize === true || !hasFilter
  const started = Date.now()

  if (hasFilter) {
    for (const name of requested) {
      if (!known.has(normalise(name))) errors.push(`Unknown source: ${name}`)
    }
  }

  const sourcesRun: string[] = []
  for (const [name, fn] of selected) {
    if (opts.invocationBudgetMs != null && Date.now() - started > opts.invocationBudgetMs) {
      errors.push(`${name}: skipped to stay inside the function time limit`)
      console.error(`[refresh] ${name} skipped: invocation time budget`)
      continue
    }
    const { sourceShouldRunNow } = await import('@/lib/ops/source-pause')
    if (!(await sourceShouldRunNow(name))) {
      console.log(`[refresh] ${name} is paused; next try is in a few hours`)
      // A paused source still writes a finished ledger row, in chunk and
      // full-run mode alike, so the cycle assessment can tell "deliberately
      // skipped" from "never reported" — a paused source used to write
      // nothing, which failed every hourly cycle while it sat paused.
      // A pause is not a new failure: nothing is pushed to the run's
      // errors, and the outcome/volume hooks are not called, so the
      // fail streak is not re-counted. A failed write is logged, never a
      // rejection. The row is deliberately not a partial/budget marker, so
      // it counts as a single non-fatal failure in the cycle assessment —
      // and when every source is paused the cycle still fails, as it should.
      await prisma.refreshLog
        .create({
          data: {
            status: sourceLogStatus(name),
            endedAt: new Date(),
            eventsAdded: 0,
            errors: `${name}: paused; next try is in a few hours`,
          },
        })
        .catch((err) => console.error('[refresh] paused source log write failed', (err as { message?: string })?.message))
      continue
    }
    const sourceLog = opts.chunk ? await prisma.refreshLog.create({ data: { status: 'running' } }) : null
    const { added, error, continuation, more, sweepId } = await runNamed(name, fn, budgetFor(name))
    total += added
    sourcesRun.push(name)
    if (error) errors.push(error)
    const storedError = withSweepMark(error, { continuation, more, sweepId })
    if (sourceLog) {
      await prisma.refreshLog.update({
        where: { id: sourceLog.id },
        data: {
          status: sourceLogStatus(name),
          endedAt: new Date(),
          eventsAdded: added,
          errors: storedError,
        },
      })
    }
    await noteSourceOutcome(name, error)
    await noteVolume(name, { saved: added, continuation, more, sweepId }, error, sourceLog?.id ?? null)
  }

  if (runPost && !opts.chunk) {
    const post = await runPostSteps()
    errors.push(...post)
  }

  if (!log) return { eventsAdded: total, errors, sourcesRun }

  const hard = errors.filter((e) => {
    const failure = refreshFailure(e)
    return !!failure && !isPartialRefresh(failure) && !failure.startsWith('Unknown source:')
  })
  const sourceFailed = selected.filter(([name]) => hard.some((e) => e.startsWith(`${name}:`))).length
  const status = selected.length > 0 && sourceFailed * 2 > selected.length ? 'failed' : 'completed'
  await prisma.refreshLog.update({
    where: { id: log.id },
    data: {
      status,
      endedAt: new Date(),
      eventsAdded: total,
      errors: errors.length ? errors.join('; ') : null,
    },
  })
  if (hard.length) await reportFullRunFaults(log.id, selected.length, sourceFailed, hard)
  if (runPost) await boundedImagePass()
  await invalidatePublicListings()
  return { eventsAdded: total, errors, sourcesRun }
}

/** Artwork follow-up stays inside the cron that started it. The old fire-and-forget pass ran for minutes on the same instance as the next cron. */
async function boundedImagePass() {
  await Promise.race([
    (async () => {
      const { flushPendingDisplays } = await import('@/lib/images/display-store')
      await flushPendingDisplays({ limit: 8, budgetMs: 12_000 })
      await runImagePass({ trigger: 'refresh', budgetMs: 12_000 })
    })(),
    new Promise((resolve) => setTimeout(resolve, 25_000)),
  ]).catch((err) => console.error('[images] pass failed', err instanceof Error ? err.message : err))
}

async function invalidatePublicListings() {
  try {
    const { invalidatePublicEvents } = await import('@/lib/public-cache')
    await invalidatePublicEvents()
  } catch (err) {
    console.error('[refresh] cache invalidation failed', (err as { message?: string })?.message)
  }
}

async function invalidateSuburbListings() {
  try {
    const { invalidateSuburbEvents } = await import('@/lib/public-cache')
    await invalidateSuburbEvents()
  } catch (err) {
    console.error('[refresh] suburb cache invalidation failed', (err as { message?: string })?.message)
  }
}

/**
 * The suburb-totals warm as its own cron invocation (minute 29, after
 * finalize's latest possible end). It used to be finalize's last step,
 * downstream of post-steps whose budgets are non-cancelling races —
 * two of them with no internal brakes — and on saturated cycles the
 * finalize invocation was killed before it ever ran. Here the
 * invocation does nothing else, on the job pool like every other
 * chunk: invalidate first, so the walk recomputes the fills instead
 * of serving the cached ones, then warm. The warm never rejects, so
 * this runner always returns a result for the cron route to record.
 */
export async function runTotalsWarm(): Promise<RefreshResult> {
  // Staged boundary logs (RED M7): the 31 Dec totals-warm hangs
  // produced zero phase lines, and with no entry line the hang
  // could not be attributed between auth, invalidation, the
  // seo-server dynamic import and phase 1. Each boundary below
  // logs before the next await, so the last line present names
  // the step that hung. (Console flushing before a platform
  // kill is not guaranteed — absence of a line is evidence, not
  // proof of non-invocation.)
  console.log('[refresh] totals warm entry')
  await invalidatePublicListings()
  console.log('[refresh] totals warm post-revalidate (public tag)')
  // The suburb families ride their own tag now (SUBURB_EVENT_TAG),
  // invalidated only here, immediately before the refill: an
  // off-day public invalidation must not wipe entries renders
  // cannot refill until the next burst.
  await invalidateSuburbListings()
  console.log('[refresh] totals warm post-revalidate (suburb tag)')
  await warmSuburbTotals()
  console.log('[refresh] totals warm complete')
  return { eventsAdded: 0, errors: [], sourcesRun: [] }
}

/**
 * The local import as its own cron invocation (minute 25, after the
 * source chunks and the start of finalize). It used to be a finalize
 * post-step, where its unguarded queries and budget-blind listing-page
 * fetches could hold the finalize invocation until the platform killed
 * it at 300s — and retirement, the image pass and cache invalidation
 * behind it never ran. Here the invocation does nothing else, on the
 * job pool like every other chunk, and the import runs inside the
 * source-budget pattern its per-draft loop already cooperates with.
 * The import makes no external fetches — its only awaits are database
 * calls — so no third-party server can hold this invocation. A failure
 * or a budget stop is reported in the result, never a rejection, so
 * the cron route still records the run. The import's job cursor only
 * advances on a run that was not stopped
 * early, so a stopped run resumes the next hour.
 */
export async function runLocalImport(): Promise<RefreshResult> {
  const run = await runWithSourceBudget('Local import', LOCAL_IMPORT_BUDGET_MS, () => importLocalFromBoard())
  if (run.error) {
    console.error(`[refresh] local import failed: ${run.error.message}`)
    await noteLocalImportOutcome(`Local import: ${run.error.message}`)
    return { eventsAdded: 0, errors: [`Local import: ${run.error.message}`], sourcesRun: [] }
  }
  if (run.timedOut && !run.value) {
    console.log('[refresh] local import hit its time budget; the rest resumes next run')
    await noteLocalImportOutcome('Local import: time budget reached')
    return { eventsAdded: 0, errors: ['Local import: time budget reached'], sourcesRun: [] }
  }
  // A budget stop with the window incomplete is the drain's
  // normal state, not a failure: report more/progress so the
  // route chains the next batch now instead of in 48 hours
  // (lib/ingest-drain). The heartbeat stamps on this result —
  // the invocation did its bounded work; a hard error above
  // withholds it (chunkHeartbeatDue).
  return { eventsAdded: 0, errors: [], sourcesRun: [], more: run.value?.more ?? false, progress: run.value?.progress ?? false }
}

/**
 * The finalize cycle log used to carry the import's failures in its error
 * text. As its own chunk the import writes its own log row instead, so a
 * failing or budget-stopped import stays visible in the durable record:
 * the chunk heartbeat only proves the invocation returned, not that the
 * import worked. A failed write here is logged, never a rejection.
 */
async function noteLocalImportOutcome(message: string) {
  await prisma.refreshLog.create({
    data: { status: 'local-import', endedAt: new Date(), eventsAdded: 0, errors: message },
  }).catch((err) => console.error('[refresh] local import log write failed', (err as { message?: string })?.message))
}

export type TotalsWarmOutcome = { warmed: string[]; failed: string[]; skipped: string[] }

/**
 * Walk cities two at a time — the guide-model walk's shape: each
 * city's totals are a full chunked scan, and nine at once would crowd
 * the shared pool — warming each through `warmOne` with the smaller
 * of its per-city budget and what is left of the warm's wall clock.
 * A city that fails is recorded and the walk continues: the warm runs
 * as its own cron chunk, so one city's failure may not fail the
 * invocation or block the cities behind it. Cities the wall clock
 * runs out on are skipped, not failed. Outcomes are reported in
 * catalogue order.
 */
export async function warmTotalsCities(
  cities: readonly CityDef[],
  warmOne: (city: CityDef, budgetMs: number) => Promise<boolean>,
  opts: { budgetMs: number; cityBudgetMs: number; now?: () => number },
): Promise<TotalsWarmOutcome> {
  const now = opts.now ?? Date.now
  const startedAt = now()
  const outcome: TotalsWarmOutcome = { warmed: [], failed: [], skipped: [] }
  const pending = [...cities]
  const workers = Array.from({ length: Math.min(2, pending.length) }, async () => {
    for (;;) {
      // An abandoned worker (its source budget race lost) must
      // not start the next city: the cities it leaves are
      // skipped, exactly as a spent wall clock leaves them.
      if (sourceOverBudget()) {
        outcome.skipped.push(...pending.splice(0).map((c) => c.name))
        return
      }
      const city = pending.shift()
      if (!city) return
      const left = opts.budgetMs - (now() - startedAt)
      if (left <= 0) {
        outcome.skipped.push(city.name)
        continue
      }
      let ok = false
      try {
        ok = await warmOne(city, Math.min(opts.cityBudgetMs, left))
      } catch {
        ok = false
      }
      ;(ok ? outcome.warmed : outcome.failed).push(city.name)
    }
  })
  await Promise.all(workers)
  const order = new Map(cities.map((c, i) => [c.name, i] as const))
  const byCatalogue = (a: string, b: string) => (order.get(a) ?? 0) - (order.get(b) ?? 0)
  outcome.warmed.sort(byCatalogue)
  outcome.failed.sort(byCatalogue)
  outcome.skipped.sort(byCatalogue)
  return outcome
}

/**
 * The suburb-list walk's city order for a given hour: the catalogue
 * rotated so a different city leads each hour (offset = epoch hour
 * mod the catalogue size). The lists walk runs on whatever wall the
 * totals walk leaves, so on a saturated hour only the front of the
 * order may be reached; rotating the front hourly means the cities
 * a short phase cannot reach change every hour instead of being the
 * same tail cities every time. Pure and clock-injected so the
 * rotation is testable without waiting for the hour to turn.
 */
export function suburbWarmOrder(cities: readonly CityDef[], nowMs: number): CityDef[] {
  if (cities.length === 0) return []
  const offset = Math.floor(nowMs / 3_600_000) % cities.length
  return [...cities.slice(offset), ...cities.slice(0, offset)]
}

/**
 * Recompute the suburb totals the guide navigation prints, here in
 * the warm's own cron invocation rather than leaving the recompute
 * to guide renders — and the suburb lists, landing data, topic
 * totals and guide models with them: renders fill none of those
 * caches (the fills refuse outside this context), so this warm
 * is the only place any of them is computed.
 *
 * The warm runs in five phases inside one warm context and one
 * 240s envelope. Phase one is the totals walk exactly as it ran
 * before the suburb lists joined the warm: every city, catalogue
 * order, the totals read alone in its city's budget — capped
 * so the landing/topic/model minimum slices behind it survive
 * (refresh-plan's per-phase reserves). Phase two walks the
 * suburb lists on what phase one leaves above that reserve, in
 * an order that rotates hourly (suburbWarmOrder), phase three
 * fills the city/topic landing data, phase four the topic
 * totals, and phase five the guide models, each slice likewise
 * capped above the reserves behind it (see their comments at
 * the phases). The split
 * exists because the first combined warm (2026-11-29 23:29) ran
 * each city's suburbs fill ahead of its totals read in the same
 * city budget: the fill is a full-window scan that under
 * saturation burns its whole 25s statement race, and the walk
 * spent its 240s on five cities — one refreshed, four
 * budget-dead, four never started — where the totals-only warm an
 * hour earlier had refreshed eight of nine. The lists change
 * slowly and degrade on last good, so they take the leftover
 * wall; the totals take the envelope first and in full.
 *
 * The totals scan is the heaviest read on the site (a full-city
 * chunked gather), and under database saturation a render-triggered
 * fill could not complete — on 2026-11-28 every revalidation of
 * the Sydney entry failed from ~20:43 on, and the nav printed a
 * computation over an hour old before the totals read's age
 * judgement dropped it. Warming through the same cached path the
 * renders read fills the same cache entries, on the ingest
 * cadence; between warms the age judgement guarantees the counts
 * degrade honestly (last good for an hour from computation, then
 * no count). Each city is isolated in the budgeted source pattern:
 * a failure or timeout logs and never fails the invocation.
 * Inside the warm the scan's per-chunk statement budget is the
 * warm's longer one — the race there does not cancel the SQL, so
 * the longer wait is what lets chunks actually finish in this
 * context. The render path's budget is unchanged.
 */
async function warmSuburbTotals() {
  try {
    console.log('[refresh] totals warm pre-import (seo-server)')
    const { citySuburbs, citySuburbTotals, warmCityGuideModel, warmTopicTotals, warmLandingData, runWithTotalsScanBudget, TOTALS_WARM_STATEMENT_TIMEOUT_MS } = await import('@/lib/seo-server')
    console.log('[refresh] totals warm post-import (seo-server); phase 1 suburb totals start')
    // One warm context around every phase: the fills' marker and
    // their 25s statement budget live in this single wrapper, so
    // the context has exactly one call site in this file and no
    // phase can run a fill at the render budget by accident.
    await runWithTotalsScanBudget(TOTALS_WARM_STATEMENT_TIMEOUT_MS, async () => {
      const startedAt = Date.now()
      const outcome = await warmTotalsCities(CITIES, async (city, budgetMs) => {
        const run = await runWithSourceBudget(`Suburb totals warm ${city.name}`, budgetMs, async () => {
          return citySuburbTotals(city)
        })
        if (run.error) {
          console.error(`[refresh] suburb totals warm failed for ${city.name}: ${run.error.message}`)
          return false
        }
        if (run.timedOut) {
          console.error(`[refresh] suburb totals warm for ${city.name} hit its time budget`)
          return false
        }
        if (!run.value?.ok) {
          console.error(`[refresh] suburb totals warm did not refresh ${city.name}: the totals read failed, last good totals kept`)
          return false
        }
        return true
      }, { budgetMs: WARM_PHASE_ONE_CAP_MS, cityBudgetMs: TOTALS_WARM_CITY_BUDGET_MS })
      console.log(`[refresh] suburb totals warm: ${outcome.warmed.length}/${CITIES.length} cities refreshed${outcome.failed.length ? `; failed: ${outcome.failed.join(', ')}` : ''}${outcome.skipped.length ? `; skipped: ${outcome.skipped.join(', ')}` : ''}`)
      console.log('[refresh] totals warm phase 2 suburb lists start')
      // Phase two: the suburb lists, on the wall the totals walk
      // left in the same envelope. The read fails safe instead of
      // rejecting (a refused, saturated or truncated fill returns
      // the last good list, or none), so an empty result is the
      // failure signal to log: without this line a suburbs fill
      // that never lands would be invisible behind a green totals
      // outcome. A phase that cannot start is logged too — the
      // lists staying on last good for an hour is a designed
      // outcome, but a silent one would hide a warm that never
      // leaves them any wall.
      const leftMs = warmPhaseSliceMs(TOTALS_WARM_BUDGET_MS - (Date.now() - startedAt), WARM_LANDING_RESERVE_MS + WARM_TOPIC_RESERVE_MS + WARM_MODEL_RESERVE_MS)
      if (leftMs < SUBURB_LIST_WARM_MIN_SLICE_MS) {
        // Logged, not returned on: the landing phase behind this
        // one has its own slice judgement, and a lists skip must
        // not silently skip the pages' own lists with it.
        console.error(`[refresh] suburb list warm skipped: the totals walk left ${Math.max(0, leftMs)}ms of the warm's wall clock`)
      } else {
      const listOutcome = await warmTotalsCities(suburbWarmOrder(CITIES, Date.now()), async (city, budgetMs) => {
        const run = await runWithSourceBudget(`Suburb list warm ${city.name}`, budgetMs, async () => {
          // A rejection is logged where it is caught, with its true
          // cause, and carried back as the -1 sentinel: the outcome
          // handling below must not report it a second time as an
          // empty result, whose logged causes would all be wrong.
          let rejected = false
          const suburbs = await citySuburbs(city, 1).catch((err) => {
            console.error(`[refresh] suburb list warm failed for ${city.name}: ${err instanceof Error ? err.message : err}`)
            rejected = true
            return null
          })
          return rejected ? -1 : (suburbs?.length ?? 0)
        })
        if (run.error) {
          console.error(`[refresh] suburb list warm failed for ${city.name}: ${run.error.message}`)
          return false
        }
        if (run.timedOut) {
          console.error(`[refresh] suburb list warm for ${city.name} hit its time budget`)
          return false
        }
        if (run.value === -1) {
          // Already logged with its cause where the read was caught.
          return false
        }
        if (!run.value) {
          console.error(`[refresh] suburb list warm produced no suburbs for ${city.name}: the fill was refused, saturated or truncated, or the city genuinely has none`)
          return false
        }
        return true
      }, { budgetMs: leftMs, cityBudgetMs: SUBURB_LIST_WARM_CITY_BUDGET_MS })
      // The lists walk runs in rotated order, but its outcome is
      // reported in catalogue order like the totals line, so the
      // two lines stay comparable from hour to hour and a skipped
      // city reads as itself, not as a rotation artefact. The verb
      // is "returned" rather than the totals line's "refreshed":
      // this read has no ok discriminator, so a non-empty return
      // (a fresh fill, or the last good list the fail-safe serves)
      // is the strongest claim the evidence supports.
      const catalogueOrder = new Map(CITIES.map((c, i) => [c.name, i] as const))
      const byCatalogue = (a: string, b: string) => (catalogueOrder.get(a) ?? 0) - (catalogueOrder.get(b) ?? 0)
      listOutcome.warmed.sort(byCatalogue)
      listOutcome.failed.sort(byCatalogue)
      listOutcome.skipped.sort(byCatalogue)
      console.log(`[refresh] suburb list warm: ${listOutcome.warmed.length}/${CITIES.length} cities returned suburbs${listOutcome.failed.length ? `; failed: ${listOutcome.failed.join(', ')}` : ''}${listOutcome.skipped.length ? `; skipped: ${listOutcome.skipped.join(', ')}` : ''}`)
      }
      console.log('[refresh] totals warm phase 3 landing data start')
      // Phase three: the city/topic landing data — the guide
      // pages' own lists — on whatever wall the two walks
      // leave. The fill is warm-only, so filling it here,
      // through landingData's shared data cache, is what lets a
      // cold guide render read its shaped list instead of
      // paying the full-city gather itself; that gather was the
      // last request-path arm behind the 1 Jan 2027 guide
      // timeouts once the totals, counts and model were
      // warm-only. The phase runs ahead of the topic totals
      // and the model because its absence degrades the page's
      // primary content (last-good list, or the degraded form)
      // where theirs degrades counts and navigation only. A
      // skipped phase is logged and the later phases still get
      // their own slice judgement: the topic totals' smaller
      // slice can still land on wall this phase cannot use.
      const landingLeftMs = warmPhaseSliceMs(TOTALS_WARM_BUDGET_MS - (Date.now() - startedAt), WARM_TOPIC_RESERVE_MS + WARM_MODEL_RESERVE_MS)
      const landingSince = Date.now()
      if (landingLeftMs < LANDING_WARM_MIN_SLICE_MS) {
        console.error(`[refresh] landing warm skipped: the earlier phases left ${Math.max(0, landingLeftMs)}ms of the warm's wall clock`)
      } else {
        const landingOutcome = await warmTotalsCities(CITIES, async (city, budgetMs) => {
          const run = await runWithSourceBudget(`Landing warm ${city.name}`, budgetMs, async () => {
            return warmLandingData(city, landingSince)
          })
          if (run.error) {
            console.error(`[refresh] landing warm failed for ${city.name}: ${run.error.message}`)
            return false
          }
          if (run.timedOut) {
            console.error(`[refresh] landing warm for ${city.name} hit its time budget`)
            return false
          }
          const coverage = run.value
          console.log(`[refresh] landing warm ${city.name}: ${coverage?.fresh ?? 0} fresh, ${coverage?.covered ?? 0}/${coverage?.total ?? 0} topics covered${coverage?.failed.length ? `; uncovered: ${coverage.failed.join(', ')}` : ''}`)
          return !!coverage && coverage.covered === coverage.total
        }, { budgetMs: landingLeftMs, cityBudgetMs: LANDING_WARM_CITY_BUDGET_MS })
        // Per-city coverage is logged at the city line (fresh /
        // covered / uncovered topics); a city counts warmed
        // only when every topic is covered by a stored,
        // age-valid, post-bust computation.
        console.log(`[refresh] landing warm: ${landingOutcome.warmed.length}/${CITIES.length} cities fully covered${landingOutcome.failed.length ? `; failed: ${landingOutcome.failed.join(', ')}` : ''}${landingOutcome.skipped.length ? `; skipped: ${landingOutcome.skipped.join(', ')}` : ''}`)
      }
      console.log('[refresh] totals warm phase 4 topic totals start')
      // Phase four: the topic totals the guide pages print as
      // counts, on whatever wall the earlier phases leave. Filling them
      // here, through topicTotal's shared data cache, is what lets
      // a cold guide render read its nine-city counts instead of
      // walking every city's set itself — the counts walk was the
      // largest arm of the cold generations behind the guide
      // latency fault (phase 4). The phase is late for the same
      // reason the lists walk is second: the counts degrade
      // honestly without it — the fill is warm-only, so renders
      // serve the last-good forms (memo, fallback-day entries)
      // age-judged at the cadence bound, or no count — so a warm
      // that runs out of wall has lost freshness, not the page.
      // A skipped phase is logged, like the lists': the counts
      // staying a cadence older is a designed outcome, a silent
      // one would hide a warm that never leaves them any wall.
      const topicLeftMs = warmPhaseSliceMs(TOTALS_WARM_BUDGET_MS - (Date.now() - startedAt), WARM_MODEL_RESERVE_MS)
      const topicSince = Date.now()
      if (topicLeftMs < TOPIC_TOTALS_WARM_MIN_SLICE_MS) {
        console.error(`[refresh] topic totals warm skipped: the earlier phases left ${Math.max(0, topicLeftMs)}ms of the warm's wall clock`)
      } else {
      const topicOutcome = await warmTotalsCities(CITIES, async (city, budgetMs) => {
        const run = await runWithSourceBudget(`Topic totals warm ${city.name}`, budgetMs, async () => {
          return warmTopicTotals(city, topicSince)
        })
        if (run.error) {
          console.error(`[refresh] topic totals warm failed for ${city.name}: ${run.error.message}`)
          return false
        }
        if (run.timedOut) {
          console.error(`[refresh] topic totals warm for ${city.name} hit its time budget`)
          return false
        }
        const coverage = run.value
        console.log(`[refresh] topic totals warm ${city.name}: ${coverage?.fresh ?? 0} fresh, ${coverage?.covered ?? 0}/${coverage?.total ?? 0} topics covered${coverage?.failed.length ? `; uncovered: ${coverage.failed.join(', ')}` : ''}`)
        return !!coverage && coverage.covered === coverage.total
      }, { budgetMs: topicLeftMs, cityBudgetMs: TOPIC_TOTALS_WARM_CITY_BUDGET_MS })
      // Per-city coverage is logged at the city line; a city
      // counts warmed only when every topic total is covered
      // by a stored, age-valid, post-bust computation.
      console.log(`[refresh] topic totals warm: ${topicOutcome.warmed.length}/${CITIES.length} cities fully covered${topicOutcome.failed.length ? `; failed: ${topicOutcome.failed.join(', ')}` : ''}${topicOutcome.skipped.length ? `; skipped: ${topicOutcome.skipped.join(', ')}` : ''}`)
      }
      console.log('[refresh] totals warm phase 5 guide models start')
      // Phase five: the city guide models, on whatever wall the
      // earlier phases leave. Filling them here, through
      // warmCityGuideModel's shared data cache (on the 50h cadence
      // window, date-keyed, suburb-tagged), is what lets a cold guide
      // render read its model instead of paying the full-city
      // refill itself — the refill was the second arm of the cold
      // generations behind the guide latency fault, the one that
      // put the Sydney generation the hourly synthetic check
      // probes past its budget. The phase is last because the
      // model degrades the most honestly of the five: the fill
      // is warm-only, so a render that finds the entry missing
      // or aged serves its last-good model or the no-model form,
      // and a warm that runs out of wall has lost freshness, not
      // the page.
      // A skipped phase is logged, like the others'.
      const modelLeftMs = TOTALS_WARM_BUDGET_MS - (Date.now() - startedAt)
      const modelSince = Date.now()
      if (modelLeftMs < GUIDE_MODEL_WARM_MIN_SLICE_MS) {
        console.error(`[refresh] guide model warm skipped: the earlier phases left ${Math.max(0, modelLeftMs)}ms of the warm's wall clock`)
        return
      }
      const modelOutcome = await warmTotalsCities(CITIES, async (city, budgetMs) => {
        const run = await runWithSourceBudget(`Guide model warm ${city.name}`, budgetMs, async () => {
          return warmCityGuideModel(city, modelSince)
        })
        if (run.error) {
          console.error(`[refresh] guide model warm failed for ${city.name}: ${run.error.message}`)
          return false
        }
        if (run.timedOut) {
          console.error(`[refresh] guide model warm for ${city.name} hit its time budget`)
          return false
        }
        if (!run.value?.covered) {
          console.error(`[refresh] guide model warm did not refresh ${city.name}: no age-valid post-bust model, last good model kept`)
          return false
        }
        console.log(`[refresh] guide model warm ${city.name}: ${run.value.fresh ? 'fresh computation' : 'already-stored computation'} covered`)
        return true
      }, { budgetMs: modelLeftMs, cityBudgetMs: GUIDE_MODEL_WARM_CITY_BUDGET_MS })
      // The city line distinguishes a fresh computation from
      // an already-stored one; a city counts warmed only on an
      // age-valid post-bust model, never a last-good fallback
      // (RED-810 M1).
      console.log(`[refresh] guide model warm: ${modelOutcome.warmed.length}/${CITIES.length} cities covered${modelOutcome.failed.length ? `; failed: ${modelOutcome.failed.join(', ')}` : ''}${modelOutcome.skipped.length ? `; skipped: ${modelOutcome.skipped.join(', ')}` : ''}`)
    })
  } catch (err) {
    console.error('[refresh] suburb totals warm failed', err instanceof Error ? err.message : err)
  }
}

async function noteVolume(
  name: string,
  outcome: { saved: number; continuation: boolean; more: boolean; sweepId?: string | null },
  error: string | null,
  logId: string | null,
) {
  const logs = await prisma.refreshLog.findMany({
    where: {
      status: sourceLogStatus(name),
      endedAt: { not: null },
      ...(logId ? { id: { not: logId } } : {}),
    },
    orderBy: { startedAt: 'desc' },
    take: 40,
    select: { eventsAdded: true, errors: true },
  })
  const history = logs.map((log) => sweepRunFromLog(log.eventsAdded, log.errors))
  const { signal, comparison } = sourceVolumeSignal(history, {
    events: outcome.saved,
    continuation: outcome.continuation,
    more: outcome.more,
    unmarked: false,
    sweepId: outcome.sweepId ?? null,
    failed: !!error && !isPartialRefresh(error),
    timedOut: isPartialRefresh(error),
  })
  if (!signal) {
    if (comparison.comparable) await retireVolumeFault(name)
    return
  }
  await recordQualityAlert({
    kind: signal === 'zero' ? 'ZERO_EVENTS' : 'VOLUME_DROP',
    source: name,
    detail: volumeDropDetail(name, signal, comparison),
  })
}

async function runPostSteps(startedAt = Date.now()) {
  const errors: string[] = []
  const elapsed = () => Date.now() - startedAt
  const qualityBudget = postStepBudget(elapsed())
  if (qualityBudget == null) errors.push('Quality pass: time budget reached')
  else {
    const quality = await runWithSourceBudget('Quality pass', qualityBudget, () => runQualityPass())
    if (quality.error) errors.push(`Quality pass: ${quality.error.message}`)
    else if (quality.timedOut) errors.push('Quality pass: time budget reached')
  }
  // The local import is not a post-step any more: it is its own cron
  // chunk (minute 25), so its walk can no longer hold this invocation.
  return errors
}

async function reportFullRunFaults(_logId: string, selected: number, sourceFailed: number, hard: string[]) {
  const { reportFault } = await import('@/lib/owner-alerts')
  if (selected === SOURCES.length && sourceFailed === SOURCES.length) {
    await reportFault({ area: 'Event refresh', key: 'refresh-all-failed', route: '/api/cron/refresh', title: 'Every listings source failed this run', detail: hard.join('\n') })
  }
}

/**
 * One cycle log, then the quality pass.
 * Source chunks have already saved listings. Record that outcome before post-steps
 * so a slow quality pass cannot leave the row `running` until the function is killed.
 * Completed even if a source failed or stopped at its time budget, as long as every
 * chunk finished and hard failures stayed a minority (assessRefreshCycle).
 */
async function finalizeCycle(): Promise<RefreshResult> {
  const since = new Date(Date.now() - REFRESH_CYCLE_WINDOW_MS)
  const logs = await prisma.refreshLog.findMany({
    where: { startedAt: { gte: since }, status: { startsWith: 'source:' } },
    select: { status: true, endedAt: true, errors: true, eventsAdded: true, startedAt: true },
  })
  const cycle = assessRefreshCycle(logs, SOURCE_NAMES)
  const sourceErrors: string[] = []
  for (const name of cycle.missing) sourceErrors.push(`${name}: chunk did not finish this cycle`)
  for (const name of [...cycle.failed, ...cycle.warned]) {
    const row = logs
      .filter((l) => l.status === sourceLogStatus(name) && l.endedAt)
      .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())[0]
    if (row?.errors) sourceErrors.push(row.errors)
  }
  const status = cycle.ok ? 'completed' : 'failed'
  // Record the cycle before post-steps. Listings are already saved by the source chunks.
  const log = await prisma.refreshLog.create({
    data: {
      status,
      endedAt: new Date(),
      eventsAdded: cycle.eventsAdded,
      errors: sourceErrors.length ? sourceErrors.join('; ') : null,
    },
  })
  console.log(`[refresh] cycle ${status}: ${cycle.eventsAdded} events, missing=${cycle.missing.length}, failed=${cycle.failed.length}, budget=${cycle.warned.length}`)
  // The cycle outcome is recorded, which is the finalize chunk's essential
  // work, so the heartbeat belongs here — not in the cron route after the
  // post-steps. A slow quality pass, retirement pass or image pass (or an
  // invocation killed during one) must not read as a finalize that never
  // finished: the watchdog only sees this heartbeat. The route still writes
  // its own heartbeat when the whole invocation returns.
  // Only an ok cycle stamps the success heartbeat: a
  // mostly-failed burst must age toward the 54-hour watchdog
  // and refresh-stale alerts, not read as healthy for two days
  // (chunkHeartbeatDue applies the same rule in the route).
  if (cycle.ok) {
    await writeHeartbeat('refresh-finalize').catch((err) => console.error('[refresh] finalize heartbeat failed', err instanceof Error ? err.message : err))
  } else if (cycle.failed.length * 2 > SOURCE_NAMES.length) {
    const { reportFault } = await import('@/lib/owner-alerts')
    await reportFault({ area: 'Event refresh', key: 'refresh-mostly-failed', route: '/api/cron/refresh', title: `Most listings sources failed this burst (${cycle.failed.length} of ${SOURCE_NAMES.length})`, detail: sourceErrors.join('\n') })
  }
  const postErrors = await runPostSteps()
  // Retirement reads the finished chunks back from the log ledger, so it runs
  // after the post-steps it must not starve. Its own budget keeps it inside
  // the finalize invocation; a failure here never fails the cycle.
  const retirement = await runWithSourceBudget('Retirement pass', RETIREMENT_PASS_BUDGET_MS, () => runRetirementPass())
  if (retirement.error) postErrors.push(`Retirement pass: ${retirement.error.message}`)
  else if (retirement.timedOut) postErrors.push('Retirement pass: time budget reached')
  // Link health runs after retirement for the same reason: it judges the
  // outbound URL itself (which retirement never fetches), its own budget
  // keeps it inside the invocation, and a failure here never fails the cycle.
  const linkHealth = await runWithSourceBudget('Link health pass', LINK_HEALTH_BUDGET_MS, () => runLinkHealthPass())
  if (linkHealth.error) postErrors.push(`Link health pass: ${linkHealth.error.message}`)
  else if (linkHealth.timedOut) postErrors.push('Link health pass: time budget reached')
  // Orphaned promoter image uploads are reaped here for the same reasons:
  // the pass only judges stored objects against live references (the
  // source chunks have already settled those rows by now), its own budget
  // keeps it inside the invocation, and a failure never fails the cycle.
  const orphans = await runWithSourceBudget('Event image orphan pass', EVENT_IMAGE_ORPHAN_BUDGET_MS, () => runEventImageOrphanPass())
  if (orphans.error) postErrors.push(`Event image orphan pass: ${orphans.error.message}`)
  else if (orphans.timedOut) postErrors.push('Event image orphan pass: time budget reached')
  if (postErrors.length) {
    await prisma.refreshLog.update({
      where: { id: log.id },
      data: { errors: [...postErrors, ...sourceErrors].join('; ') },
    }).catch((err) => console.error('[refresh] cycle error update failed', (err as { message?: string })?.message))
  }
  if (cycle.ok) {
    await boundedImagePass()
  }
  await invalidatePublicListings()
  // The suburb totals are not warmed here any more: the warm is its
  // own cron chunk (minute 29, after this invocation's latest
  // possible end), which invalidates again before it warms. This
  // invalidation stays because renders need the tag dropped hourly.
  return {
    eventsAdded: cycle.eventsAdded,
    errors: [...postErrors, ...sourceErrors],
    sourcesRun: SOURCE_NAMES.filter((name) => !cycle.missing.includes(name)),
    cycleOk: cycle.ok,
  }
}
