import { storageApplyTarget } from '../aws-config'
import { prisma } from '../prisma'
import {
  BACKFILL_BATCH,
  HOME_PASSTHROUGH_HANDLE,
  backfillWhere,
  batchAbortReason,
  shouldBackfill,
} from './display-backfill'
import type { BackfillOutcome } from './display-backfill'
import { estimateDisplayStorage } from './display-spec'
import { prepareEventDisplay } from './display-store'

export interface BackfillReport {
  queued: number
  distinctUrls: number
  passthrough: number
  estimateFiles: number
  estimateBytes: number
}

/** Count only. No downloads, no uploads, no row updates. */
export async function backfillReport(today: Date): Promise<BackfillReport> {
  const where = backfillWhere(today)
  const [queued, passthrough] = await Promise.all([
    prisma.event.count({ where }),
    prisma.event.count({ where: { AND: [where, { imageUrl: { contains: HOME_PASSTHROUGH_HANDLE } }] } }),
  ])
  const distinctRows = await prisma.$queryRaw<[{ n: number }]>`
    SELECT count(DISTINCT "imageUrl")::int AS n
    FROM "Event"
    WHERE "imageUrl" IS NOT NULL
      AND (
        "imageWidth" IS NULL
        OR "imageDisplay" IS NULL
        OR COALESCE("imageDisplay"->>'pending', '') = 'true'
        OR "imageDisplay"->>'sourceUrl' IS NULL
      )
      AND COALESCE("imageDisplay"->>'failed', '') <> 'true'
      AND (
        ("duplicateOfId" IS NULL AND date >= ${today})
        OR "imageUrl" LIKE ${'%' + HOME_PASSTHROUGH_HANDLE + '%'}
      )
  `
  const unique = Number(distinctRows[0]?.n ?? 0)
  const estimate = estimateDisplayStorage(unique)
  return {
    queued,
    distinctUrls: unique,
    passthrough,
    estimateFiles: estimate.files,
    estimateBytes: estimate.bytes,
  }
}

/** The columns one batch reads per queued row. */
export interface BackfillCandidate {
  id: string
  imageUrl: string | null
  imageWidth: number | null
  imageDisplay: unknown
  duplicateOfId: string | null
  date: Date | null
}

export interface BackfillRowOutcome {
  id: string
  outcome: BackfillOutcome
  host: string
}

export interface BackfillBatchHooks {
  /** Called once, after the fetch and filter, when at least one row will be processed. */
  onBatchStart?: (todoCount: number) => void
  /** Called as each row finishes, in processing order. */
  onOutcome?: (outcome: BackfillRowOutcome) => void
}

export type BackfillBatchResult =
  | { ok: false; message: string }
  | {
      ok: true
      bucket: string
      endpointHost: string
      processed: number
      stored: number
      skipped: number
      failed: number
      failedIds: string[]
      remaining: number
      aborted: string | null
      outcomes: BackfillRowOutcome[]
    }

/**
 * One bounded apply batch. The storage target is checked first and a
 * refusal returns before any write. Rows are processed sequentially;
 * `deadlineMs` (when given) stops the batch STARTING new rows — a row
 * already in flight runs to its own finish, and its writes are a single
 * atomic row update, so a caller killed by its platform time cap leaves
 * every row either done or still queued. A batch also stops early after
 * MAX_CONSECUTIVE_FAILURES failures in a row (see batchAbortReason).
 * Overlapping runs are safe: prepareEventDisplay re-reads each row and
 * skips it if a derivative is already stored, and its failure path never
 * overwrites a derivative another run stored meanwhile.
 */
export async function runBackfillBatch(
  today: Date,
  batch: number = BACKFILL_BATCH,
  deadlineMs?: number,
  hooks?: BackfillBatchHooks,
): Promise<BackfillBatchResult> {
  const target = storageApplyTarget()
  if (!target.ok) return { ok: false, message: target.message }
  const startedAt = Date.now()
  const rows = await prisma.event.findMany({
    where: backfillWhere(today),
    select: { id: true, imageUrl: true, imageWidth: true, imageDisplay: true, duplicateOfId: true, date: true },
    orderBy: [{ date: 'asc' }, { id: 'asc' }],
    take: batch,
  })
  const todo = rows.filter((row: BackfillCandidate) => shouldBackfill(row, today))
  let stored = 0
  let skipped = 0
  let failed = 0
  const failedIds: string[] = []
  const outcomes: BackfillRowOutcome[] = []
  let aborted: string | null = null
  if (todo.length) hooks?.onBatchStart?.(todo.length)
  for (const row of todo) {
    if (deadlineMs !== undefined && Date.now() - startedAt >= deadlineMs) {
      aborted = 'deadline'
      break
    }
    const outcome = await prepareEventDisplay(row.id, { force: true, evenIfLocked: true })
    if (outcome === 'stored') stored += 1
    else if (outcome === 'failed') {
      failed += 1
      failedIds.push(row.id)
    } else skipped += 1
    let host = ''
    try { host = row.imageUrl ? new URL(row.imageUrl).hostname : '' } catch { host = '' }
    const rowOutcome: BackfillRowOutcome = { id: row.id, outcome, host }
    outcomes.push(rowOutcome)
    hooks?.onOutcome?.(rowOutcome)
    aborted = batchAbortReason(outcomes)
    if (aborted) break
  }
  const remaining = await prisma.event.count({ where: backfillWhere(today) })
  return {
    ok: true,
    bucket: target.bucket,
    endpointHost: target.endpointHost,
    processed: outcomes.length,
    stored,
    skipped,
    failed,
    failedIds,
    remaining,
    aborted,
    outcomes,
  }
}
