// When an VibePeep Intelligence source is due. Pure so the stale-running and resume rules can be unit-tested.
import { isOpenImport } from './abs-plan'

/** A platform kill leaves status=running. After this, cron and admin may take the source back. */
export const STALE_RUNNING_MS = 20 * 60 * 1000

/** Vercel maxDuration for /api/cron/intel. The platform kills the isolate at this point and cannot save status. */
export const FUNCTION_LIMIT_MS = 300_000

/** Leave this much of the function limit for the status write after work stops. */
export const BUDGET_HEADROOM_MS = 60_000

/** Stop fetching, inserting and deleting at this point so the run can still be marked partial. */
export const IMPORT_BUDGET_MS = FUNCTION_LIMIT_MS - BUDGET_HEADROOM_MS

/** Don't start another chunk or cleanup batch when less than this remains. One batch has to finish or be abandoned inside the headroom. */
export const MIN_CHUNK_MS = 20_000

/** Follow-up calls of the same cron route after a partial import. Not a new schedule. */
export const IMPORT_RESUME_STEPS = 8

const CHUNKED_RESUME_KEYS = new Set(['abs_region', 'abs_seifa', 'tra', 'footfall'])

export const NATIONAL_COVERAGE = 'au-cities-v1'
export const NATIONAL_SOURCES = new Set(['abs_region', 'abs_seifa', 'abs_hsi', 'tra', 'footfall'])

export const STALE_RUNNING_ERROR = `Import was still marked running after ${STALE_RUNNING_MS / 60000} minutes, so it was marked failed and can be retried. The last good dataset is still being served.`

export function asConfig(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : {}
}

export function isStaleRunning(status: string, lastCheckedAt: Date | null, now = Date.now()) {
  if (status !== 'running') return false
  if (!lastCheckedAt) return true
  return now - lastCheckedAt.getTime() >= STALE_RUNNING_MS
}

export const STALE_JOB_ERROR = `Import job was still marked running after ${STALE_RUNNING_MS / 60000} minutes, so it was marked failed. The invocation ended before it could record an outcome. The last good dataset is still being served.`

/** A job row a killed invocation left `running`. A live invocation is bounded by the 300s function limit, far inside the stale window, so a job older than the window can never still be running. */
export function isStaleJob(startedAt: Date, now = Date.now()) {
  return now - startedAt.getTime() >= STALE_RUNNING_MS
}

export type DueSource = {
  key: string
  status: string
  lastCheckedAt: Date | null
  failCount: number
  config: unknown
  lastSuccessAt?: Date | null
}

/**
 * Weekly and monthly sources are not due just because cron fired.
 * A source left `running` past the stale window, a `partial` chunked import, or `retryNow` is due immediately.
 * A fresh `running` row is skipped so a live invocation is not started twice.
 */
export function sourceIsDue(s: DueSource, scheduleHours: number, now = Date.now()) {
  const cfg = asConfig(s.config)
  if (s.status === 'running' && !isStaleRunning(s.status, s.lastCheckedAt, now)) return false
  if (s.status === 'partial' || cfg.retryNow === true) return true
  if ((s.status === 'failed' || s.status === 'running') && isOpenImport(cfg.import)) return true
  if (isStaleRunning(s.status, s.lastCheckedAt, now)) return true
  const last = s.lastCheckedAt ? s.lastCheckedAt.getTime() : 0
  const interval = s.status === 'failed' ? Math.min(scheduleHours, s.failCount >= 3 ? 6 : 1) : scheduleHours
  const staleCoverage = NATIONAL_SOURCES.has(s.key) && cfg.coverage !== NATIONAL_COVERAGE
  // A national source that has never succeeded (region is the one still timing out) is always due.
  if (staleCoverage || (NATIONAL_SOURCES.has(s.key) && s.lastSuccessAt == null)) return true
  return now - last >= interval * 3_600_000
}

/** Chunked ABS work that has not succeeded yet runs before the daily sources, so the time budget is spent on it. */
export function sourceRunRank(s: DueSource) {
  const cfg = asConfig(s.config)
  const crowd = s.key === 'tra' || s.key === 'footfall'
  if (crowd && (s.status === 'partial' || s.lastSuccessAt == null || cfg.retryNow === true || isOpenImport(cfg.import))) return -1
  const abs = s.key === 'abs_region' || s.key === 'abs_seifa'
  const urgent = abs && (s.status === 'partial' || s.status === 'failed' || s.status === 'running' || s.lastSuccessAt == null || cfg.retryNow === true || isOpenImport(cfg.import))
  if (urgent) return 0
  if (abs) return 2
  return 1
}

export function compareSourceRun(a: DueSource, b: DueSource) {
  return sourceRunRank(a) - sourceRunRank(b) || a.key.localeCompare(b.key)
}

export function sliceHasTime(deadline: number, now = Date.now(), slice = MIN_CHUNK_MS) {
  return deadline - now >= slice
}

/** A chunked import that stopped for the budget should continue on the next call of this route, up to a small cap. */
export function shouldResumeImport(statuses: Record<string, string>, step: number) {
  if (step >= IMPORT_RESUME_STEPS) return false
  return Object.entries(statuses).some(([key, status]) => status === 'partial' && CHUNKED_RESUME_KEYS.has(key))
}

export function resumeStep(header: string | null) {
  const n = Number(header)
  if (!Number.isFinite(n) || n <= 0) return 0
  return Math.min(Math.floor(n), IMPORT_RESUME_STEPS)
}
