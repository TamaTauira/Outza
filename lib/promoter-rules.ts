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
