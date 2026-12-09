/**
 * When a subscriber's next digest is due (B3, R-02/R-03).
 *
 * The weekly digest is the Thursday digest: the capture copy promises
 * "[City]'s weekend, every Thursday", so weekly subscribers are due on a
 * Thursday in Australia/Sydney — never on the anniversary of their sign-up.
 * Daily and monthly keep their elapsed-time cadence. A subscriber whose
 * interval has not elapsed is never due, whatever the weekday, so the
 * Thursday anchor cannot double-send after a legacy-cadence send.
 */

const DAY_MS = 86400e3

export const DIGEST_INTERVAL_MS: Record<string, number> = {
  daily: 22 * 3600e3,
  weekly: 6.5 * DAY_MS,
  monthly: 29 * DAY_MS,
}

/** Weekday name in Australia/Sydney for the given instant, e.g. "Thursday". */
export function sydneyWeekday(now: Date): string {
  return new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Sydney', weekday: 'long' }).format(now)
}

export function digestDue(
  frequency: string | null | undefined,
  lastDigestAt: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  const freq = frequency && DIGEST_INTERVAL_MS[frequency] ? frequency : 'weekly'
  if (lastDigestAt && now.getTime() - lastDigestAt.getTime() < DIGEST_INTERVAL_MS[freq]) return false
  if (freq === 'weekly' && sydneyWeekday(now) !== 'Thursday') return false
  return true
}

/**
 * True when a composition skip (a due subscriber the composer could not
 * build an issue for) is recent enough to pace the next attempt to the
 * subscriber's normal cadence. lastDigestAt is only ever stamped by an
 * issue actually sent, so without this a zero-signal subscriber on a
 * monthly frequency would be re-composed — and re-rowed as SKIPPED — on
 * every daily cron run instead of monthly. Weekly subscribers are
 * Thursday-gated and a skip a full week old never paces out the next
 * Thursday attempt (7d > the 6.5d interval), so staying due is preserved.
 */
export function compositionSkipPaces(
  frequency: string | null | undefined,
  lastSkipAt: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!lastSkipAt) return false
  const freq = frequency && DIGEST_INTERVAL_MS[frequency] ? frequency : 'weekly'
  return now.getTime() - lastSkipAt.getTime() < DIGEST_INTERVAL_MS[freq]
}
