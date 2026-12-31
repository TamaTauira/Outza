import type { Prisma } from '@prisma/client'
import { Prisma as PrismaNs } from '@prisma/client'
import { displayManifestBound, parseDisplayManifest } from './display-spec'

/** One apply pass. Re-run the script to continue; finished rows are left out. */
export const BACKFILL_BATCH = 50

/** What one row's resize attempt ended with (mirrors prepareEventDisplay's return). */
export type BackfillOutcome = 'stored' | 'skipped' | 'failed'

/**
 * A failed row is marked failed permanently, so a systemic problem (the
 * store unreachable, bad credentials, a source host down) must not be
 * allowed to burn a whole batch — or, driven by cron, the whole queue.
 * This many failures in a row stops the batch; the next run retries the
 * rows that were never started.
 */
export const MAX_CONSECUTIVE_FAILURES = 3

/** Why a batch stopped early, or null when it should run its course. */
export function batchAbortReason(outcomes: readonly { outcome: BackfillOutcome }[]): string | null {
  if (outcomes.length < MAX_CONSECUTIVE_FAILURES) return null
  const tail = outcomes.slice(-MAX_CONSECUTIVE_FAILURES)
  return tail.every((row) => row.outcome === 'failed') ? 'consecutive-failures' : null
}

/**
 * Home still requests this Humanitix original at full size because the optimiser
 * passes the PNG through. It stays in the queue even if the date or duplicate
 * rules would leave it out.
 */
export const HOME_PASSTHROUGH_HANDLE = '560de414-7075-47ee-968d-354c90a1c51c'

export interface BackfillArgs {
  apply: boolean
  batch: number
}

export function parseBackfillArgs(argv: string[]): BackfillArgs {
  let batch = BACKFILL_BATCH
  const at = argv.indexOf('--batch')
  if (at >= 0) {
    const n = Number(argv[at + 1])
    if (Number.isFinite(n) && n >= 1 && n <= 200) batch = Math.floor(n)
  }
  return { apply: argv.includes('--apply'), batch }
}

export function displayIsReady(row: { imageUrl?: string | null; imageWidth?: number | null; imageDisplay?: unknown }): boolean {
  const manifest = parseDisplayManifest(row.imageDisplay)
  return !!row.imageWidth && !!manifest && !manifest.pending && !manifest.failed && !!manifest.base && (manifest.widths?.length ?? 0) > 0 && displayManifestBound(manifest, row.imageUrl)
}

export function isHomePassthrough(url: string | null | undefined): boolean {
  return !!url && url.includes(HOME_PASSTHROUGH_HANDLE)
}

/** True when this row still needs a derivative and this run should try it. */
export function shouldBackfill(row: {
  imageUrl?: string | null
  imageWidth?: number | null
  imageDisplay?: unknown
  duplicateOfId?: string | null
  date?: Date | null
}, today: Date): boolean {
  if (!row.imageUrl || displayIsReady(row)) return false
  const manifest = parseDisplayManifest(row.imageDisplay)
  if (manifest?.failed) return false
  if (isHomePassthrough(row.imageUrl)) return true
  return !row.duplicateOfId && !!row.date && row.date >= today
}

/** Upcoming originals, plus the home Humanitix PNG wherever it sits. Failed tries stay out. */
export function backfillWhere(today: Date): Prisma.EventWhereInput {
  // Queue shape (RED 791 M2): no tautology arm. A row queues only
  // when it has no derivative yet (width/manifest absent), is
  // pending, or its manifest carries no source binding to rebind.
  // A ready bound row (width + sourceUrl) never queues, so a
  // batch ordered by date/id cannot starve behind finished rows.
  // A ready-but-mismatched binding cannot be expressed as a
  // column comparison in Prisma; shouldBackfill judges it for
  // rows the queue admits on another arm, and the width-null arm
  // is cleared by prepareEventDisplay on every store.
  const stillOpen = {
    imageUrl: { not: null },
    OR: [
      { imageWidth: null },
      { imageDisplay: { equals: PrismaNs.DbNull } },
      { imageDisplay: { path: ['pending'], equals: true } },
      { imageDisplay: { path: ['sourceUrl'], equals: PrismaNs.DbNull } },
    ],
    AND: [{ OR: [
      { imageDisplay: { equals: PrismaNs.DbNull } },
      { NOT: { imageDisplay: { path: ['failed'], equals: true } } },
    ] }],
  }
  return {
    AND: [
      stillOpen,
      {
        OR: [
          { duplicateOfId: null, date: { gte: today } },
          { imageUrl: { contains: HOME_PASSTHROUGH_HANDLE } },
        ],
      },
    ],
  }
}
