import { Prisma } from '@prisma/client'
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
  /** True when a scan bound cut the judged count short —
   * queued is then a lower bound, never silently exact. */
  truncated: boolean
}


/**
 * Ready-but-mismatched rows (RED 792 M2): width + manifest look
 * finished, but the manifest's sourceUrl is not the current
 * imageUrl — a replaced picture whose derivative never serves
 * and which the Prisma queue cannot express (no column-to-JSON
 * comparison). Raw SQL finds their ids; shouldBackfill judges
 * each in JS (normalised binding) before any work.
 */
type MismatchedRow = { id: string; imageUrl: string; sourceUrl: string | null; date: Date | string }

/**
 * Composed query (RED 797 M-d): Prisma.sql/Prisma.empty
 * fragments — $queryRaw returns a promise, not a composable
 * fragment, so interpolating it inside another $queryRaw was
 * never a valid composition. Exported for shape tests.
 */
export function mismatchedBindingQuery(
  today: Date,
  take: number,
  cursor: { date: Date | string; id: string } | null,
): Prisma.Sql {
  const cursorClause = cursor
    ? Prisma.sql`AND (date, id) > (${new Date(cursor.date)}, ${cursor.id})`
    : Prisma.empty
  return Prisma.sql`
    SELECT id, date, "imageUrl", "imageDisplay"->>'sourceUrl' AS "sourceUrl" FROM "Event"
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
      ${cursorClause}
    ORDER BY date ASC, id ASC
    LIMIT ${take}
  `
}

async function mismatchedBindingPage(
  today: Date,
  take: number,
  cursor: { date: Date | string; id: string } | null,
): Promise<MismatchedRow[]> {
  // Keyset paging (RED 795 M4): offset paging over a mutating
  // queue skips/repeats rows; (date, id) is the stable order.
  // SQL errors propagate (RED 793 M4): a failed scan is not an
  // empty queue.
  return prisma.$queryRaw<MismatchedRow[]>(mismatchedBindingQuery(today, take, cursor))
}

/**
 * Scan recovery (RED 793 M4): SQL btrim mismatch admits
 * normalised-equal spellings (fragment, query order, default
 * port, host case, credential spelling) that shouldBackfill
 * filters out — keep paging until the batch fills or the scan
 * bound is hit, so they cannot starve true mismatches.
 */
/**
 * Rotating scan start (RED 797 M-d): normalised-equal rows
 * never leave the SQL mismatch queue, so restarting every
 * scan at the head starves true mismatches beyond the 20k
 * bound forever. The old per-process cursor reset on every
 * serverless cold start. No durable store fits without a
 * schema change, so rotation is deterministic time-based:
 * the start date advances by a fixed stride each hour-window,
 * cycling through a 60-day horizon — cold starts in the same
 * window start at the same place, later windows start past
 * the normalised-equal head, and the scan wraps once with
 * dedupe and stops at its start cursor. Truncated stays
 * honest when the bound cuts a scan short.
 */
export function mismatchScanStart(now = new Date()): { date: Date; id: string } {
  const HOUR_MS = 3_600_000
  const WINDOWS = 24 * 14 // two-week cycle of hourly windows
  const slot = Math.floor(now.getTime() / HOUR_MS) % WINDOWS
  const horizonMs = 60 * 86_400_000
  const windowStart = Math.floor(now.getTime() / HOUR_MS) * HOUR_MS
  return { date: new Date(windowStart + (slot / WINDOWS) * horizonMs), id: '' }
}

export async function scanMismatchedBindingIds(
  take: number,
  fetchPage: (cursor: { date: Date | string; id: string } | null, pageSize: number) => Promise<MismatchedRow[]>,
  opts: { deadlineAt?: number; maxScan?: number; startCursor?: { date: Date | string; id: string } | null } = {},
): Promise<{ ids: string[]; truncated: boolean; nextCursor: { date: Date | string; id: string } | null }> {
  const ids: string[] = []
  const seenIds = new Set<string>()
  const maxScan = opts.maxScan ?? 20000
  let scanned = 0
  let cursor = opts.startCursor ?? null
  const startCursor = opts.startCursor ?? null
  let wrapped = false
  let truncated = false
  let reachedStart = false
  while (ids.length < take) {
    if (opts.deadlineAt !== undefined && Date.now() >= opts.deadlineAt) { truncated = true; break }
    if (scanned >= maxScan) { truncated = true; break }
    const pageSize = Math.max(take, 50)
    const page = await fetchPage(cursor, pageSize)
    if (!page.length) {
      if (cursor && !wrapped) { cursor = null; wrapped = true; continue }
      break
    }
    scanned += page.length
    cursor = { date: page[page.length - 1].date, id: page[page.length - 1].id }
    for (const row of page) {
      // Wrap-around dedupe + stop at the start cursor (RED 797
      // M-d): a wrapped scan never re-queues a row it already
      // judged, and stops once it reaches where it began.
      if (wrapped && startCursor) {
        const rowTime = new Date(row.date).getTime()
        const startTime = new Date(startCursor.date).getTime()
        if (rowTime > startTime || (rowTime === startTime && row.id > startCursor.id)) { reachedStart = true; break }
        if (rowTime === startTime && row.id === startCursor.id) reachedStart = true
      }
      if (!seenIds.has(row.id) && !bindingUrlsMatch(row.sourceUrl, row.imageUrl) && ids.length < take) {
        seenIds.add(row.id)
        ids.push(row.id)
      }
    }
    if (reachedStart) break
    if (page.length < pageSize) {
      if (!wrapped && opts.startCursor) { cursor = null; wrapped = true; continue }
      break
    }
  }
  return { ids, truncated, nextCursor: cursor }
}

async function mismatchedBindingIds(today: Date, take: number, deadlineAt?: number): Promise<{ ids: string[]; truncated: boolean }> {
  const out = await scanMismatchedBindingIds(
    take,
    (cursor, pageSize) => mismatchedBindingPage(today, pageSize, cursor),
    { deadlineAt, startCursor: mismatchScanStart() },
  )
  return { ids: out.ids, truncated: out.truncated }
}

async function mismatchedBindingCount(today: Date, deadlineAt?: number): Promise<{ count: number; truncated: boolean; distinctUrls: Set<string> }> {
  // Judged count (RED 793 M4): normalised-equal spellings are
  // not queued, however SQL spelled the mismatch. Keyset
  // paging with an explicit truncated signal at the bound
  // (RED 795 M4) instead of a silent 10,000-row cut.
  let count = 0
  const distinctUrls = new Set<string>()
  let scanned = 0
  let cursor: { date: Date | string; id: string } | null = null
  let truncated = false
  for (;;) {
    if (deadlineAt !== undefined && Date.now() >= deadlineAt) { truncated = true; break }
    if (scanned >= 100_000) { truncated = true; break }
    const page = await mismatchedBindingPage(today, 500, cursor)
    if (!page.length) break
    scanned += page.length
    cursor = { date: page[page.length - 1].date, id: page[page.length - 1].id }
    for (const row of page) {
      if (!bindingUrlsMatch(row.sourceUrl, row.imageUrl)) { count += 1; distinctUrls.add(row.imageUrl) }
    }
    if (page.length < 500) break
  }
  return { count, truncated, distinctUrls }
}

/** Count only. No downloads, no uploads, no row updates. */
export async function backfillReport(today: Date): Promise<BackfillReport> {
  const where = backfillWhere(today)
  const [queuedBase, mismatchedResult, passthrough] = await Promise.all([
    prisma.event.count({ where }),
    mismatchedBindingCount(today),
    prisma.event.count({ where: { AND: [where, { imageUrl: { contains: HOME_PASSTHROUGH_HANDLE } }] } }),
  ])
  // distinctUrls judges like queued does (RED 796 Low): the
  // SQL distinct set is the base queue only; ready-but-
  // mismatched urls join only when shouldBackfill's binding
  // judgement says they are truly mismatched — normalised-
  // equal spellings counted here before while queued
  // excluded them.
  const distinctRows = await prisma.$queryRaw<{ imageUrl: string }[]>`
    SELECT DISTINCT "imageUrl" AS "imageUrl"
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
    LIMIT 100001
  `
  const queued = queuedBase + mismatchedResult.count
  const distinctSet = new Set(distinctRows.map((row) => row.imageUrl))
  for (const url of mismatchedResult.distinctUrls) distinctSet.add(url)
  const unique = distinctSet.size
  const estimate = estimateDisplayStorage(unique)
  return {
    queued,
    distinctUrls: unique,
    passthrough,
    estimateFiles: estimate.files,
    estimateBytes: estimate.bytes,
    truncated: mismatchedResult.truncated || distinctRows.length > 100_000,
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
      remaining: number | null
      truncated: boolean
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
  const MAX_SCAN = 20000
  let scanned = 0
  let scanTruncated = false
  let cursor: { date: Date; id: string } | null = null
  while (todo.length < batch && (deadlineMs === undefined || Date.now() - startedAt < deadlineMs)) {
    if (scanned >= MAX_SCAN) { scanTruncated = true; break }
    const rows = await prisma.event.findMany({
      where: cursor
        ? { AND: [backfillWhere(today), { OR: [{ date: { gt: cursor.date } }, { date: cursor.date, id: { gt: cursor.id } }] }] }
        : backfillWhere(today),
      select,
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
      take: Math.max(batch, 50),
    })
    if (!rows.length) break
    scanned += rows.length
    const lastRow = rows[rows.length - 1] as BackfillCandidate
    if (lastRow.date) cursor = { date: lastRow.date, id: lastRow.id }
    for (const row of rows as BackfillCandidate[]) {
      if (seen.has(row.id)) continue
      seen.add(row.id)
      if (shouldBackfill(row, today) && todo.length < batch) todo.push(row)
    }
    if (rows.length < Math.max(batch, 50)) break
  }
  if (todo.length < batch) {
    const mismatchedScan = await mismatchedBindingIds(today, batch, deadlineMs === undefined ? undefined : startedAt + deadlineMs)
    if (mismatchedScan.truncated) scanTruncated = true
    const ids = mismatchedScan.ids.filter((id) => !seen.has(id))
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
  // Remaining count respects the deadline (RED 795 M4): past
  // it, report null + truncated rather than running an
  // unbounded count inside a dying invocation.
  let remaining: number | null = null
  let remainingTruncated = scanTruncated
  if (deadlineMs === undefined || Date.now() - startedAt < deadlineMs) {
    const mismatchedRemaining = await mismatchedBindingCount(today, deadlineMs === undefined ? undefined : startedAt + deadlineMs)
    remaining = await prisma.event.count({ where: backfillWhere(today) }) + mismatchedRemaining.count
    remainingTruncated = remainingTruncated || mismatchedRemaining.truncated
  } else remainingTruncated = true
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
    truncated: remainingTruncated,
    aborted,
    outcomes,
  }
}
