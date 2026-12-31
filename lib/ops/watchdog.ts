/**
 * How often each cron is expected to finish. A miss of twice that
 * raises a fault, unless CRON_LATE_AFTER_MS names an explicit
 * limit. The refresh chunks and price-enrich run on the 48-hour
 * ingest cadence (lib/refresh-cadence) with a 54-hour limit —
 * cadence plus 6 hours grace — so a missed burst faults the same
 * morning, not two days later, and a healthy off day never fires.
 */
export const CRON_EVERY_MS: Record<string, number> = {
  intel: 24 * 60 * 60 * 1000,
  quality: 24 * 60 * 60 * 1000,
  watchlist: 24 * 60 * 60 * 1000,
  'trial-reminders': 24 * 60 * 60 * 1000,
  digest: 24 * 60 * 60 * 1000,
  'promoter-reports': 7 * 24 * 60 * 60 * 1000,
  'venue-monthly': 31 * 24 * 60 * 60 * 1000,
  'owner-alerts': 60 * 60 * 1000,
  sponsorships: 60 * 60 * 1000,
  'price-enrich': 48 * 60 * 60 * 1000,
  'ops-digest': 7 * 24 * 60 * 60 * 1000,
  'ops-resolve': 60 * 60 * 1000,
  synthetic: 60 * 60 * 1000,
  'refresh-ticketmaster': 48 * 60 * 60 * 1000,
  'refresh-frontier': 48 * 60 * 60 * 1000,
  'refresh-city-of-sydney': 48 * 60 * 60 * 1000,
  'refresh-humanitix': 48 * 60 * 60 * 1000,
  'refresh-moshtix': 48 * 60 * 60 * 1000,
  'refresh-oztix': 48 * 60 * 60 * 1000,
  'refresh-ticketek': 48 * 60 * 60 * 1000,
  'refresh-eventbrite': 48 * 60 * 60 * 1000,
  'refresh-popular-regulars': 48 * 60 * 60 * 1000,
  'refresh-brisbane': 48 * 60 * 60 * 1000,
  'refresh-finalize': 48 * 60 * 60 * 1000,
  'refresh-local-import': 48 * 60 * 60 * 1000,
  'refresh-totals-warm': 48 * 60 * 60 * 1000,
}

const INGEST_LATE_AFTER_MS = 54 * 60 * 60 * 1000
export const CRON_LATE_AFTER_MS: Record<string, number> = Object.fromEntries(
  Object.keys(CRON_EVERY_MS)
    .filter((name) => name.startsWith('refresh-') || name === 'price-enrich')
    .map((name) => [name, INGEST_LATE_AFTER_MS]),
)

export type Heartbeat = { name: string; at: number | null }

/** A cron with no heartbeat yet is not late. One that has run and then gone quiet is. */
export function lateHeartbeats(beats: Heartbeat[], now: number): { name: string; ageMs: number; limitMs: number; everyMs: number }[] {
  const byName = new Map(beats.map((beat) => [beat.name, beat.at]))
  const late = []
  for (const [name, every] of Object.entries(CRON_EVERY_MS)) {
    const at = byName.get(name)
    if (at == null) continue
    const ageMs = now - at
    const limitMs = CRON_LATE_AFTER_MS[name] ?? every * 2
    if (ageMs > limitMs) late.push({ name, ageMs, limitMs, everyMs: every })
  }
  return late
}
