/**
 * Sitemap sizing + the in-memory stale-while-revalidate cache the
 * sitemap generators share. Pure (no database, no server-only
 * imports) so the bounds and cache behaviour are unit-testable.
 *
 * The scan bound must cover the whole public catalogue with
 * headroom: at 25 batches (50,000 rows scanned) the events
 * sitemap silently truncated a ~70k catalogue to 49,868 URLs
 * (outputs audit, 1 Jan 2027). The bound stays 120,000 rows and
 * the page cap matches: 60 pages x 2,000 URLs. Batches are
 * 10,000 rows (12 batches): the scan is sequential cursor
 * pagination, so batch size is the round-trip count — at 2,000
 * a ~70k catalogue paid 36 sequential statements, each carrying
 * the public title filter, and origin generation stretched past
 * 240s under contention (saturation fault, 1 Jan 2027).
 */
export const SITEMAP_PAGE_SIZE = 2000
export const SITEMAP_SCAN_BATCH = 10_000
export const SITEMAP_SCAN_MAX_BATCHES = 12
export const SITEMAP_SCAN_MAX_ROWS = SITEMAP_SCAN_BATCH * SITEMAP_SCAN_MAX_BATCHES
export const SITEMAP_MAX_PAGES = Math.ceil(SITEMAP_SCAN_MAX_ROWS / SITEMAP_PAGE_SIZE)

export interface SwrMemoryCache {
  get<T>(key: string, build: () => Promise<T>): Promise<T>
}

/**
 * Single-flight stale-while-revalidate memory cache.
 *
 * A fresh hit returns as-is. A stale hit returns the stale value
 * immediately and refreshes in the background (one refresh per
 * key at a time), so a crawler never waits on regeneration —
 * sitemap generation is a multi-second catalogue scan, and
 * blocking on it after every TTL expiry is what produced
 * FUNCTION_INVOCATION_TIMEOUT 504s under load. A miss builds
 * once, shared by every concurrent caller. A failed background
 * refresh keeps the stale value; a failed cold build propagates
 * and stores nothing.
 */
export function createSwrMemoryCache(ttlMs: number, now: () => number = Date.now, maxStaleMs: number = ttlMs): SwrMemoryCache {
  const entries = new Map<string, { at: number; value: unknown }>()
  const inflight = new Map<string, Promise<unknown>>()

  function refresh<T>(key: string, build: () => Promise<T>): Promise<T> {
    const pending = inflight.get(key) as Promise<T> | undefined
    if (pending) return pending
    const job = (async () => {
      const value = await build()
      entries.set(key, { at: now(), value })
      return value
    })()
    inflight.set(key, job)
    const clear = () => {
      if (inflight.get(key) === job) inflight.delete(key)
    }
    job.then(clear, clear)
    return job
  }

  return {
    get<T>(key: string, build: () => Promise<T>): Promise<T> {
      const hit = entries.get(key)
      if (hit) {
        const age = now() - hit.at
        if (age < ttlMs) return Promise.resolve(hit.value as T)
        if (age < ttlMs + maxStaleMs) {
          // Stale: serve now, refresh behind. The refresh's
          // rejection is swallowed here — the stale value stays
          // authoritative until a refresh succeeds or the stale
          // cap below is reached.
          refresh(key, build).catch(() => {})
          return Promise.resolve(hit.value as T)
        }
        // Past the stale cap the value is too old to serve: block
        // on a refresh, and let its failure propagate rather than
        // serving unboundedly stale data under fresh headers.
      }
      return refresh(key, build)
    },
  }
}
