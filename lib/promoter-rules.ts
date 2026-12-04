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

export type OverviewStats = { live: number; held: number; views: number; clicks: number; fans: number; spend: number; heldSpend: number }

/**
 * While every Overview stat is zero the stats wall does not render and the
 * getting-started card leads instead; the wall returns the moment any one
 * figure is non-zero.
 */
export function overviewStatsAllZero(stats: OverviewStats): boolean {
  return stats.live === 0 && stats.held === 0 && stats.views === 0 && stats.clicks === 0 && stats.fans === 0 && stats.spend === 0 && stats.heldSpend === 0
}

/**
 * Campaign payment truth (Ruthless Audit v6 H1, completing the owner's
 * 2026-12-04 (b) decision — dashboard-only until paid). A campaign whose
 * paymentMode is "test" was confirmed while checkout was closed: nothing
 * was charged and nothing is public. It is HELD in the dashboard, never
 * "live", and its face value is not money invested. A campaign in any
 * other payment mode counts exactly as it always has.
 */
export type CampaignRow = { status: string; amountCents: number; paymentMode: string; endsAt?: string | null }
export type TierCampaignRow = CampaignRow & { id: string; tier: string }

/** Running right now: ACTIVE and its end time has not passed. */
export function campaignRunning(p: CampaignRow, now = new Date()): boolean {
  return p.status === 'ACTIVE' && !!p.endsAt && new Date(p.endsAt) > now
}

/** Running, but unpaid and unpublished: it sits in the dashboard only. */
export function heldCampaign(p: CampaignRow, now = new Date()): boolean {
  return campaignRunning(p, now) && p.paymentMode === 'test'
}

/** Running and paid: genuinely live on the public site. */
export function liveCampaign(p: CampaignRow, now = new Date()): boolean {
  return campaignRunning(p, now) && p.paymentMode !== 'test'
}

export type OverviewCampaignStats = { live: number; held: number; spend: number; heldSpend: number }

/**
 * The Overview campaign aggregates, split by the payment truth above:
 * - live counts running PAID tier campaigns only;
 * - held counts running test-mode tier campaigns separately;
 * - spend is money actually charged (promotions ACTIVE/EXPIRED, passes
 *   ACTIVE/CANCELLED, local ads ACTIVE/CANCELLED — the standing buckets),
 *   test-mode rows excluded;
 * - heldSpend is the face value of the held set itself — the very rows
 *   the held count counts — so the surface can name what sits in the
 *   dashboard as not charged, and the dollar line can never drift from
 *   the count beside it (Ruthless Audit v8 H1).
 */
export function overviewCampaignStats(
  promotions: TierCampaignRow[],
  passes: CampaignRow[],
  ads: CampaignRow[],
  tierKeys: readonly string[],
  now = new Date(),
): OverviewCampaignStats {
  const tierPromos = promotions.filter((p) => tierKeys.includes(p.tier))
  const charged = (rows: CampaignRow[], statuses: string[]) =>
    rows.filter((p) => statuses.includes(p.status) && p.paymentMode !== 'test').reduce((s, p) => s + p.amountCents, 0)
  // The held set, deduped by id exactly as the held count reads it. The
  // held-dollar line is the sum of THIS set and nothing else (Ruthless
  // Audit v8 H1): a cancelled local recommendation, an expired test
  // campaign, a test pass or a held add-on is not a campaign sitting in
  // the dashboard, and the previous sum of every uncharged billing row
  // overstated the line by exactly such a row ($431 rendered, $372 held).
  const heldRows = [...new Map(tierPromos.filter((p) => heldCampaign(p, now)).map((p) => [p.id, p] as const)).values()]
  return {
    live: new Set(tierPromos.filter((p) => liveCampaign(p, now)).map((p) => p.id)).size,
    held: heldRows.length,
    spend: charged(promotions, ['ACTIVE', 'EXPIRED']) + charged(passes, ['ACTIVE', 'CANCELLED']) + charged(ads, ['ACTIVE', 'CANCELLED']),
    heldSpend: heldRows.reduce((s, p) => s + p.amountCents, 0),
  }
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
