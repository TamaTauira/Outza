/**
 * Standing display rules for the promoter surfaces (owner approval,
 * Ruthless Audit v2 C3 + C4, 2026-12-03). Pure helpers, pinned by
 * lib/promoter-rules.test.ts.
 */

/**
 * The /promoters "Most saved" callout names the top event only once it has
 * at least this many saves in the window. Below it the segment renders
 * nothing — no placeholder — and the honest aggregates stand alone.
 */
export const MOST_SAVED_MIN_SAVES = 25

export function visibleTopSaved<T extends { saves: number }>(topSaved: T | null | undefined): T | null {
  return topSaved && topSaved.saves >= MOST_SAVED_MIN_SAVES ? topSaved : null
}

export type OverviewStats = { live: number; views: number; clicks: number; fans: number; spend: number }

/**
 * While every Overview stat is zero the stats wall does not render and the
 * getting-started card leads instead; the wall returns the moment any one
 * figure is non-zero.
 */
export function overviewStatsAllZero(stats: OverviewStats): boolean {
  return stats.live === 0 && stats.views === 0 && stats.clicks === 0 && stats.fans === 0 && stats.spend === 0
}

/**
 * One week of first-party audience counts, as measured by the supply
 * snapshot (app/promoters/supply.ts): unique AudienceDay visitors and
 * SavedEvent rows, this Sydney week and the week before it.
 */
export type AudienceWeek = {
  browsers: number
  saves: number
  browsersPrevWeek: number
  savesPrevWeek: number
  savedEvents: number
}

/** Week-on-week change as a whole percent. Null when there is no honest base. */
export function weeklyTrendPct(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0) return null
  return Math.round(((current - previous) / previous) * 100)
}

/**
 * The audience proof line for /promoters and /pricing (audit v4 H7): the
 * true weekly browsers and saves, the average saves per saved event, and
 * the saves trend when last week gives it a base. Built only from counts
 * the product records; null when there is no snapshot to build from.
 */
export function audienceProofLine(audience: AudienceWeek | null | undefined): string | null {
  if (!audience) return null
  const parts = [
    `${audience.browsers.toLocaleString('en-AU')} ${audience.browsers === 1 ? 'person' : 'people'} browsing this week`,
    `${audience.saves.toLocaleString('en-AU')} ${audience.saves === 1 ? 'event' : 'events'} saved this week`,
  ]
  if (audience.savedEvents > 0) {
    const avg = Math.round((audience.saves / audience.savedEvents) * 10) / 10
    parts.push(`an average of ${avg.toLocaleString('en-AU')} ${avg === 1 ? 'save' : 'saves'} per saved event`)
  }
  const trend = weeklyTrendPct(audience.saves, audience.savesPrevWeek)
  if (trend !== null && trend !== 0) {
    parts.push(`saves ${trend > 0 ? 'up' : 'down'} ${Math.abs(trend)}% on the week before`)
  }
  return parts.join(' · ')
}
