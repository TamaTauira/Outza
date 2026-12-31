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
import { bindingUrlsMatch } from './spec'
import { prepareEventDisplay } from './display-store'

export interface BackfillReport {
  queued: number
  distinctUrls: number
  passthrough: number
  estimateFiles: number
  estimateBytes: number
}


/**
 * Ready-but-mismatched rows (RED 792 M2): width + manifest look
 * finished, but the manifest's sourceUrl is not the current
 * imageUrl — a replaced picture whose derivative never serves
 * and which the Prisma queue cannot express (no column-to-JSON
 * comparison). Raw SQL finds their ids; shouldBackfill judges
 * each in JS (normalised binding) before any work.
 */
type MismatchedRow = { id: string; imageUrl: string; sourceUrl: string | null }

async function mismatchedBindingPage(today: Date, take: number, skip: number): Promise<MismatchedRow[]> {
  // SQL errors propagate (RED 793 M4): a failed scan is not an
  // empty queue.
  return prisma.$queryRaw<MismatchedRow[]>`
    SELECT id, "imageUrl", "imageDisplay"->>'sourceUrl' AS "sourceUrl" FROM "Event"
    WHERE "imageUrl" IS NOT NULL
      AND "imageWidth" IS NOT NULL
      AND "imageDisplay" IS NOT NULL
      AND COALESCE("imageDisplay"->>'failed', '') <> 'true'
      AND COALESCE("imageDisplay"->>'pending', '') <> 'true'
      AND "imageDisplay"->>'sourceUrl' IS NOT NULL
      AND btrim("imageDisplay"->>'sourceUrl') <> btrim("imageUrl")
      AND (
        ("duplicateOfId" IS NULL AND date >= ${today})
        OR "imageUrl" LIKE ${'%' + HOME_PASSTHROUGH_HANDLE + '%'}
      )
    ORDER BY date ASC, id ASC
    LIMIT ${take} OFFSET ${skip}
  `
}

/**
 * Scan recovery (RED 793 M4): SQL btrim mismatch admits
 * normalised-equal spellings (fragment, query order, default
 * port, host case, credential spelling) that shouldBackfill
 * filters out — keep paging until the batch fills or the scan
 * bound is hit, so they cannot starve true mismatches.
 */
async function mismatchedBindingIds(today: Date, take: number, deadlineAt?: number): Promise<string[]> {
  const ids: string[] = []
  let scanned = 0
  while (ids.length < take && scanned < 2000) {
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) break
    const page = await mismatchedBindingPage(today, Math.max(take, 50), scanned)
    if (!page.length) break
    scanned += page.length
    for (const row of page) {
      if (!bindingUrlsMatch(row.sourceUrl, row.imageUrl) && ids.length < take) ids.push(row.id)
    }
    if (page.length < Math.max(take, 50)) break
  }
  return ids
}

async function mismatchedBindingCount(today: Date): Promise<number> {
  // Judged count (RED 793 M4): normalised-equal spellings are
  // not queued, however SQL spelled the mismatch.
  let count = 0
  let scanned = 0
  while (scanned < 10_000) {
    const page = await mismatchedBindingPage(today, 500, scanned)
    if (!page.length) break
    scanned += page.length
    count += page.filter((row) => !bindingUrlsMatch(row.sourceUrl, row.imageUrl)).length
    if (page.length < 500) break
  }
  return count
}

/** Count only. No downloads, no uploads, no row updates. */
export async function backfillReport(today: Date): Promise<BackfillReport> {
  const where = backfillWhere(today)
  const [queuedBase, mismatched, passthrough] = await Promise.all([
    prisma.event.count({ where }),
    mismatchedBindingCount(today),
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
        OR (
          "imageWidth" IS NOT NULL
          AND "imageDisplay"->>'sourceUrl' IS NOT NULL
          AND btrim("imageDisplay"->>'sourceUrl') <> btrim("imageUrl")
          AND COALESCE("imageDisplay"->>'pending', '') <> 'true'
        )
      )
      AND COALESCE("imageDisplay"->>'failed', '') <> 'true'
      AND (
        ("duplicateOfId" IS NULL AND date >= ${today})
        OR "imageUrl" LIKE ${'%' + HOME_PASSTHROUGH_HANDLE + '%'}
      )
  `
  const queued = queuedBase + mismatched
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
  // Scan recovery (RED 792 M2): a page whose rows all filter
  // out in shouldBackfill (bound-ready spellings the queue
  // admitted) must not starve the batch — keep scanning pages
  // until the batch fills or the queue is exhausted, bounded.
  const select = { id: true, imageUrl: true, imageWidth: true, imageDisplay: true, duplicateOfId: true, date: true } as const
  const todo: BackfillCandidate[] = []
  const seen = new Set<string>()
  const MAX_SCAN = 2000
  let scanned = 0
  while (todo.length < batch && scanned < MAX_SCAN && (deadlineMs === undefined || Date.now() - startedAt < deadlineMs)) {
    const rows = await prisma.event.findMany({
      where: backfillWhere(today),
      select,
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      skip: scanned,
      take: batch,
    })
    if (!rows.length) break
    scanned += rows.length
    for (const row of rows as BackfillCandidate[]) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      if (shouldBackfill(row, today) && todo.length < batch) todo.push(row)
    }
    if (rows.length < batch) break
  }
  if (todo.length < batch) {
    const ids = (await mismatchedBindingIds(today, batch, deadlineMs === undefined ? undefined : startedAt + deadlineMs)).filter((id) => !seen.has(id))
    if (ids.length) {
      const rows = await prisma.event.findMany({ where: { id: { in: ids } }, select })
      const byId = new Map((rows as BackfillCandidate[]).map((r) => [r.id, r]))
      for (const id of ids) {
        const row = byId.get(id)
        if (row && shouldBackfill(row, today) && todo.length < batch) todo.push(row)
      }
    }
  }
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
  const remaining = await prisma.event.count({ where: backfillWhere(today) }) + await mismatchedBindingCount(today)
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
