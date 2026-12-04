/**
 * Server-side gating for the promoter dashboard payload (audit v4 H5,
 * fix round 2).
 *
 * The unlock rule here is the reach loader's rule — the codebase's own
 * standard, applied server-side by both existing loaders:
 * `loadPromoterReach` in lib/organiser-reach-load.ts nulls the private
 * metrics for events outside its `privateIds` set, and `performanceView`
 * in lib/organiser-analytics.ts nulls views/ticketClicks unless its
 * `unlocked` input is true. An event is unlocked when Promoter Pro is on
 * for the account (or the caller is an admin), or the event is paid for:
 * a Campaign in ACTIVE/EXPIRED/PAUSED, or a Promotion in ACTIVE/EXPIRED.
 *
 * This is deliberately NOT the dashboard client's narrower display helper
 * `unlockedFor` (Pro or an ACTIVE/EXPIRED promotion only — it knows
 * nothing about Campaigns, because the payload never carried them). The
 * payload is the trust boundary, so the payload uses the loaders' wider,
 * server-side rule; the client display gate can only ever hide more.
 */

export type PromoterEventCounterInput = {
  id: string
  views: number
  ticketClicks: number
  promotions?: ReadonlyArray<{ status: string }> | null
}

export type PromoterEventUnlock = {
  /** Promoter Pro on for the account, or an admin caller (the reach loader's `pro`). */
  pro: boolean
  /** Event ids with a Campaign in ACTIVE/EXPIRED/PAUSED (the reach loader's campaign set). */
  campaignEventIds: ReadonlySet<string>
}

const PROMOTION_UNLOCK_STATUSES: ReadonlySet<string> = new Set(['ACTIVE', 'EXPIRED'])

/** True when the event's gated counters may leave the server for this promoter. */
export function promoterEventUnlocked(event: PromoterEventCounterInput, unlock: PromoterEventUnlock): boolean {
  if (unlock.pro) return true
  if (unlock.campaignEventIds.has(event.id)) return true
  return !!event.promotions?.some((p) => PROMOTION_UNLOCK_STATUSES.has(p.status))
}

/**
 * The /api/promoter/events payload mapping: gated counters are emitted as
 * null for events that are not unlocked, exactly as the reach loader emits
 * them. Saves, reactions and everything else pass through untouched.
 */
export function gatePromoterEventCounters<T extends PromoterEventCounterInput>(
  events: readonly T[],
  unlock: PromoterEventUnlock,
): Array<Omit<T, 'views' | 'ticketClicks'> & { views: number | null; ticketClicks: number | null }> {
  return events.map((event) => {
    if (promoterEventUnlocked(event, unlock)) return event
    return { ...event, views: null, ticketClicks: null }
  })
}
