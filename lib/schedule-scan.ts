/**
 * Rotating-window maths for the SCHEDULE_CONFLICT scan
 * (lib/verification-pass.ts).
 *
 * The scan used to judge a fixed nearest-200 window on every pass —
 * the same rows re-judged forever, rows past the window never seen —
 * and it only ran when the shared quality budget happened to survive
 * to the end of the pass, so in the hourly path it effectively never
 * ran at all. The scan now walks the whole 21-day window in
 * (date, id) order, one page per pass, persisting its position in the
 * job watermark (job 'scheduleScan': cursorAt = last scanned row's
 * date, sweepId = last scanned row's id). A short page means the
 * window is exhausted and the walk wraps to the top.
 *
 * Pure: no database, no budget — the caller owns the I/O. The budget
 * independence is the point: runScheduleConflictScan must execute
 * even when the ambient source budget is exhausted.
 */

export const SCHEDULE_SCAN_PAGE = 200

export type ScheduleScanCursor = { date: Date; id: string }

/** The stored walk position, or null when the walk starts at the top. */
export function scheduleScanCursorFromMark(mark: { at: Date | string | null; sweepId: string | null } | null | undefined): ScheduleScanCursor | null {
  if (!mark?.at || !mark.sweepId) return null
  const date = mark.at instanceof Date ? mark.at : new Date(mark.at)
  if (Number.isNaN(date.getTime())) return null
  return { date, id: mark.sweepId }
}

/**
 * The event filter for one scan page: live, non-duplicate rows in the
 * [today, horizon] window, strictly after the cursor when one is set.
 */
export function scheduleScanWhere(cursor: ScheduleScanCursor | null, today: Date, horizon: Date) {
  return {
    date: { gte: today, lte: horizon },
    endDate: { not: null },
    duplicateOfId: null,
    deletedAt: null,
    ...(cursor
      ? { OR: [{ date: { gt: cursor.date } }, { date: cursor.date, id: { gt: cursor.id } }] }
      : {}),
  }
}

/**
 * Where the walk resumes after a page: after the page's last row when
 * the page was full, or null (wrap to the top) when it was short —
 * including empty — because the window has been fully walked.
 */
export function scheduleScanNextCursor<T extends { date: Date; id: string }>(pageRows: T[], pageSize: number = SCHEDULE_SCAN_PAGE): ScheduleScanCursor | null {
  if (pageRows.length < pageSize) return null
  const last = pageRows[pageRows.length - 1]
  return { date: last.date, id: last.id }
}
