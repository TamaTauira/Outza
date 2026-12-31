/**
 * Featured pool loading + last-good serve (RED 801 M2,
 * extracted and bounded precisely RED 802 L1/L3/P2).
 *
 * The featured loader carries the cheap status prefilter in
 * SQL and judges fetched rows in JS. Pool composition claim,
 * accurate as of RED 802: BOUNDED equivalence with the old
 * full-arm loader, not identity. When the JS-dead rows
 * crowding a pool's head fit inside the refill bound below,
 * the pool is exactly the full arm's pool in the same order
 * (unique id tiebreaker added RED 802, so tied rows order
 * deterministically instead of by unspecified DB order, and
 * skip-pagination cannot duplicate/omit a tied row). Two
 * deliberate composition improvements ride along: rows the
 * JS judgement holds (held-back titles, SQL-hidden status
 * spellings) and fail-open rows the full arm passed no
 * longer consume take slots, because refill replaces them.
 * Past the bound the pool serves short and logs rather than
 * scanning unbounded on a cold fill.
 *
 * Refill bound, precisely: at most FEATURED_POOL_PAGES (4)
 * pages per pool; page 1 wants take+16 rows, each later
 * page wants (take-kept)+16. Worst-case scanned rows when
 * every fetched row is JS-dead: 4 x (take+16) — organic
 * take 60 scans <=304, week take 40 <=224, image take 120
 * <=544, promotions take 300 <=1264, boosts take 40 <=224.
 * A short page (set exhausted) stops earlier. The bound is
 * kept at 4 pages to protect the cold fill (RED 801 M2
 * residual, graded acceptable): raising it only helps a
 * pool crowded by >244 JS-dead rows at its head (take 60),
 * at cold-latency cost on exactly the fills already slow.
 */
import { isCancelledStatus, isStatusSqlHidden, titleHeldBack } from '@/lib/community-shared'

export type JudgedRow = { title?: string | null; status?: string | null }

/**
 * Featured row judgement (RED 802 L2): cancelled and
 * held-back, plus the SQL arm's fail-closed set in JS
 * (isStatusSqlHidden) so featured holds CLINICAL /
 * CANAL_LOCK / FINAL   CALL / NOT   CANCELLED /
 * CANCELLATIONS exactly as board/stats/SEO hold them,
 * instead of surfacing them on the one surface that
 * dropped the arm for cold cost. POSTPONED/SOLD_OUT copies
 * still pass to price against a showing (board parity).
 */
export const featuredRowLive = (row: JudgedRow): boolean =>
  !isCancelledStatus(row.status) && !isStatusSqlHidden(row.status) && !titleHeldBack(row.title ?? '')

export const FEATURED_POOL_PAGES = 4
export const FEATURED_POOL_MARGIN = 16

/** Dedupe by id, first occurrence wins (RED 802 L1). */
export function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>()
  return rows.filter((row) => {
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  })
}

/**
 * Fetch one pool to its exact take under JS judgement: the
 * first page carries a small margin so a handful of
 * judged-out rows crowding the top needs no second query;
 * further pages refill in the same order until the take is
 * filled or the set is exhausted. Rows dedupe by id across
 * pages (RED 802 L1), so a tied-order duplicate can never
 * consume two slots. Bounded at FEATURED_POOL_PAGES pages;
 * past that the pool serves short and logs.
 */
export async function featuredPool<T>(
  fetchPage: (skip: number, take: number) => Promise<T[]>,
  take: number,
  live: (row: T) => boolean | Promise<boolean>,
  label = 'pool',
): Promise<T[]> {
  const kept: T[] = []
  const seen = new Set<string>()
  let skip = 0
  for (let page = 0; page < FEATURED_POOL_PAGES && kept.length < take; page++) {
    const want = take - kept.length + FEATURED_POOL_MARGIN
    const rows = await fetchPage(skip, want)
    skip += rows.length
    for (const row of rows) {
      const id = (row as { id?: unknown }).id
      if (typeof id === 'string') {
        if (seen.has(id)) continue
        seen.add(id)
      }
      if (await live(row)) kept.push(row)
    }
    if (rows.length < want) break
    if (page === FEATURED_POOL_PAGES - 1 && kept.length < take) {
      console.error(`[featured] ${label} refill bound reached: kept ${kept.length}/${take} after ${skip} rows`)
    }
  }
  return kept.slice(0, take)
}

/**
 * Promotions and boosts are independent reads; run them
 * together instead of serially on the cold fill (RED 801
 * M2). A boosts failure degrades to no boosts, never a
 * failed fill; a promotions failure still fails the fill
 * (last-good serve covers it).
 */
export async function loadSponsoredPools<P, B>(
  fetchPromos: () => Promise<P>,
  fetchBoosts: () => Promise<B[]>,
): Promise<[P, B[]]> {
  return Promise.all([
    fetchPromos(),
    fetchBoosts().catch((error) => {
      console.error('short boosts', error)
      return [] as B[]
    }),
  ])
}

/**
 * Last-good store (RED 801 M2, age-bounded RED 802 L3): a
 * body is servable stale for at most maxAgeMs after it was
 * produced, and the map evicts expired/oldest entries, so
 * a fill failing all day cannot serve the morning body
 * (ended events/campaigns) indefinitely.
 */
export const LAST_GOOD_MAX_AGE_MS = 30 * 60_000
export const LAST_GOOD_MAX_ENTRIES = 32

export class LastGoodStore<T> {
  private entries = new Map<string, { body: T; at: number }>()
  constructor(
    private maxAgeMs = LAST_GOOD_MAX_AGE_MS,
    private maxEntries = LAST_GOOD_MAX_ENTRIES,
  ) {}

  set(key: string, body: T, now = Date.now()): void {
    this.prune(now)
    this.entries.delete(key)
    this.entries.set(key, { body, at: now })
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value
      if (oldest === undefined) break
      this.entries.delete(oldest)
    }
  }

  get(key: string, now = Date.now()): T | null {
    const entry = this.entries.get(key)
    if (!entry) return null
    if (now - entry.at > this.maxAgeMs) {
      this.entries.delete(key)
      return null
    }
    return entry.body
  }

  private prune(now: number): void {
    for (const [key, entry] of this.entries) {
      if (now - entry.at > this.maxAgeMs) this.entries.delete(key)
    }
  }
}

export type FeaturedBody = { items: Record<string, unknown>[] }

/**
 * Serve orchestration (RED 802 L3/P2, behavioural-tested
 * with fake deps): a fresh fill stores last-good, records
 * sponsored impressions and serves public-cacheable; a
 * failed fill serves last-good within its age bound with
 * no-store headers (the edge must not cache the degraded
 * body past recovery) and records the same impressions, so
 * stale serves count toward campaign caps exactly as fresh
 * serves do. No last-good within bound rethrows for the
 * honest 500.
 */
export async function serveFeatured(deps: {
  load: () => Promise<FeaturedBody>
  store: LastGoodStore<FeaturedBody>
  key: string
  recordImpressions: (campaignIds: string[]) => Promise<void>
  now?: number
}): Promise<{ body: FeaturedBody; stale: boolean }> {
  const now = deps.now ?? Date.now()
  const record = async (body: FeaturedBody) => {
    const campaignIds = body.items
      .map((item) => item.campaignId)
      .filter((id): id is string => typeof id === 'string')
    if (campaignIds.length) await deps.recordImpressions(campaignIds)
  }
  try {
    const body = await deps.load()
    deps.store.set(deps.key, body, now)
    await record(body)
    return { body, stale: false }
  } catch (error) {
    const stale = deps.store.get(deps.key, now)
    if (!stale) throw error
    console.error('[featured] serving last-good body after fill failure', deps.key)
    await record(stale)
    return { body: stale, stale: true }
  }
}
