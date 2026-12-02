/**
 * Cursor paging for the reminder sender (lib/watch-mail.ts).
 *
 * sendDueReminders used to read the eligible accounts with a bare
 * `take: 200` and no ordering, so the same first 200 accounts were
 * re-read on every run and anyone past the cap was never reminded
 * (B3 red review, F9). This walker pages through the WHOLE eligible
 * set in id order — page size REMINDER_USER_PAGE — visiting every
 * account exactly once per run; the per-user send itself is deduped
 * by the WatchNotice rows the sender writes, so a full pass can
 * never double-send.
 *
 * Pure: the page fetcher is injected, so tests drive it with a fake
 * table. The fetcher must honour the cursor contract — rows with an
 * id greater than `afterId` (all rows when null), ascending by id,
 * at most `take` of them.
 */

export const REMINDER_USER_PAGE = 200

export type ReminderUserRow = { id: string; email: string }

export async function pageReminderUsers(
  fetchPage: (afterId: string | null, take: number) => Promise<ReminderUserRow[]>,
  onUser: (user: ReminderUserRow) => Promise<void>,
): Promise<number> {
  let visited = 0
  let afterId: string | null = null
  for (;;) {
    const rows = await fetchPage(afterId, REMINDER_USER_PAGE)
    if (!rows.length) break
    for (const row of rows) {
      await onUser(row)
      visited += 1
    }
    if (rows.length < REMINDER_USER_PAGE) break
    afterId = rows[rows.length - 1].id
  }
  return visited
}
