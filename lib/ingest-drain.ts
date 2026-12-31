/**
 * Drain chaining for the two ingest jobs whose per-invocation
 * caps used to be amortised by hourly runs: local-import (at
 * most 25 drafts per invocation, cursor-resumable) and
 * price-enrich (one ~90s budget of lookups per invocation).
 * Under the 48-hour ingest cadence (lib/refresh-cadence) a
 * capped invocation no longer resumes in an hour — it resumes
 * in 48 hours, so a 62-draft local-import window would take
 * three bursts (~6 days) and blank near-date prices would wait
 * two days. Both routes therefore self-chain: when an
 * invocation reports more work (`more`) and made progress, it
 * dispatches the next invocation immediately (force + cron
 * secret, the manual-chain pattern in lib/cron-refresh) until
 * the window/queue completes or the chain cap is reached.
 *
 * The caps bound the pathological case (a saturated database
 * where every invocation budget-stops): local-import chains at
 * most 32 extra invocations (32 x 25 drafts = 800 drafts past
 * the first batch, far beyond any observed window — the cited
 * historical window was 62 drafts); price-enrich at most 12
 * (~18 minutes of lookups from its 20:31 UTC start, done well
 * before the 21:22 UTC digest). A chain that hits its cap, or
 * a dispatch that fails, leaves the cursor/queue exactly where
 * the hourly design left it: resumable at the next burst, no
 * worse than before. Progress is required to chain, so a run
 * that could not move at all never hot-loops.
 */

/** Extra local-import invocations one burst may chain. */
export const LOCAL_IMPORT_DRAIN_MAX_CHAINS = 32

/** Extra price-enrich invocations one burst may chain. */
export const PRICE_ENRICH_DRAIN_MAX_CHAINS = 12

/**
 * Whether a finished invocation should dispatch its successor:
 * it reported more work, it made progress (a no-progress run
 * chaining would spin against the same wall), and the chain
 * depth carried in the dispatch URL is under the cap. Depth is
 * the number of chained invocations already run in this burst
 * (0 for the cron-fired first invocation).
 */
export function drainChainDue(input: { more: boolean; progress: boolean; depth: number; maxChains: number }): boolean {
  return input.more && input.progress && Number.isFinite(input.depth) && input.depth >= 0 && input.depth < input.maxChains
}

/** Chain depth from a dispatch URL's `drain` parameter; anything unusable is 0. */
export function drainDepth(raw: string | null): number {
  const n = Number(raw)
  return Number.isInteger(n) && n > 0 ? n : 0
}
