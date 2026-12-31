/**
 * Ingest cadence while VibePeep is not live to the public (owner
 * decision, 1 Jan 2027): one source-refresh burst every 48 hours
 * instead of hourly. The burst keeps its shape — sources at
 * minutes :02-:20, finalize :23, local-import :25, totals-warm
 * :29, price-enrich :31 — inside one UTC hour, 20:00 UTC
 * (07:02 AEDT / 06:02 AEST the next Sydney day, fresh for the
 * Sydney day and done before the 21:22 UTC digest).
 *
 * Mechanism: the gated crons are scheduled daily at hour 20 in
 * vercel.json, and the routes gate on epoch day-parity before any
 * database touch or heartbeat write. Epoch parity spaces bursts
 * exactly 48 hours apart across month and year boundaries, which
 * a day-of-month `* /2` schedule cannot (after a 31-day month the
 * 31st and the 1st are both odd, so bursts land 24 hours apart).
 * An hourly schedule with a parity gate alone would run hourly
 * for 24 hours then quiet for 24 — not once per 48 hours.
 *
 * REVERT at the live-domain move: restore the tiered cadence —
 * majors (Ticketmaster, Humanitix, Moshtix) hourly 06:00-23:00
 * Sydney with overnight quiet; slow sources (Frontier, City of
 * Sydney, Oztix, Eventbrite, Brisbane) 2-3-hourly +
 * overnight-quiet; Popular regulars daily; Ticketek off until
 * licensed; finalize, local-import, totals-warm and price-enrich
 * tied to the source schedule. Restore the watchdog and
 * refresh-stale thresholds and the suburb-totals age bound to
 * their hourly values in the same change. Sydney overnight
 * windows cannot be held by fixed UTC schedules year-round
 * (AEDT/AEST drift) — gate by Sydney time in-route. See
 * docs/ops.md and the cost-decrease analysis (cron-yield.md).
 */

/** UTC hour the daily gated schedules fire; the burst minutes live inside it. */
export const INGEST_BURST_HOUR_UTC = 20

/** Expected spacing between bursts, for watchdog/health thresholds. */
export const INGEST_CADENCE_MS = 48 * 60 * 60 * 1000

/**
 * Health grace past the cadence: a missed or failed burst faults
 * 6 hours after it was due, never on a healthy off day (whose
 * oldest healthy heartbeat is ~48 hours).
 */
export const INGEST_STALE_AFTER_MS = INGEST_CADENCE_MS + 6 * 60 * 60 * 1000

const DAY_MS = 24 * 60 * 60 * 1000

/** Whole UTC days since the epoch containing `nowMs`. */
export function epochDay(nowMs: number): number {
  return Math.floor(nowMs / DAY_MS)
}

/**
 * True on a burst day: even epoch days run, odd epoch days skip.
 * Pure UTC arithmetic — month boundaries, leap years and Sydney
 * DST cannot shift the spacing.
 */
export function ingestBurstDue(nowMs: number): boolean {
  return epochDay(nowMs) % 2 === 0
}
