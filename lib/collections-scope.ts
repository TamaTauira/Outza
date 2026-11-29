/**
 * Collections are per account once signed in, the same rule saved
 * favourites follow (lib/saved-scope.ts). The device list belongs to
 * guests: it is never uploaded to an account and never shown to one.
 * A signed-in device cache is only ever a copy of that account's
 * server list, so a second device — or a second account on this one —
 * can neither see nor inherit somebody else's collections.
 */

export const COLLECTIONS_GUEST_KEY = 'vibepeep-collections-v1'
export const COLLECTIONS_KEY_PREFIX = 'vibepeep-collections-v1'
export const COLLECTIONS_PENDING_PREFIX = 'vibepeep-collections-pending-v1'

/** Storage key for one account's device cache. Null when signed out — guests use the device key. */
export function collectionsStorageKey(userId: string | null | undefined): string | null {
  if (!userId) return null
  return `${COLLECTIONS_KEY_PREFIX}:user:${userId}`
}

export function collectionsPendingKey(userId: string): string {
  return `${COLLECTIONS_PENDING_PREFIX}:user:${userId}`
}

export type CollectionShape = {
  id: string
  name: string
  events: unknown[]
  updatedAt: number
}

const ts = (c: CollectionShape): number => (typeof c.updatedAt === 'number' && Number.isFinite(c.updatedAt) ? c.updatedAt : 0)

/**
 * Keep only rows that look like collections. A row whose events are
 * missing or malformed is kept with an empty list rather than dropped —
 * that is what the pre-account client did with legacy device rows.
 */
export function saneCollections<T extends CollectionShape>(list: unknown): T[] {
  if (!Array.isArray(list)) return []
  const out: T[] = []
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const row = item as CollectionShape
    if (typeof row.id !== 'string' || typeof row.name !== 'string') continue
    out.push({ ...row, events: Array.isArray(row.events) ? row.events : [] } as T)
  }
  return out
}

/**
 * The list a signed-in device should show after a sync: the server list
 * with this account's not-yet-pushed changes applied over it. A pending
 * upsert wins over the server copy only when it is at least as new —
 * an edit queued offline must not overwrite a newer edit the same
 * account made on another device. A pending delete always removes its
 * row, and a collection the server has never seen keeps its local place
 * by recency. Newest activity first, as the panel shows.
 */
export function mergeServerCollections<T extends CollectionShape>(server: T[], pendingUpserts: T[], pendingDeletes: string[]): T[] {
  const deleted = new Set(pendingDeletes)
  const upsertById = new Map(pendingUpserts.map((c) => [c.id, c]))
  const seen = new Set<string>()
  const merged: T[] = []
  for (const row of server) {
    if (deleted.has(row.id)) continue
    const pending = upsertById.get(row.id)
    merged.push(pending && ts(pending) >= ts(row) ? pending : row)
    seen.add(row.id)
  }
  for (const row of pendingUpserts) {
    if (seen.has(row.id) || deleted.has(row.id)) continue
    merged.push(row)
    seen.add(row.id)
  }
  // Stable sort: equal timestamps keep the server's order.
  return merged
    .map((row, index) => ({ row, index }))
    .sort((a, b) => ts(b.row) - ts(a.row) || a.index - b.index)
    .map(({ row }) => row)
}

/**
 * Pending upserts the server has already moved past: the same account
 * edited the collection on another device after this device queued its
 * edit. Those ops are retired before a drain, so a stale whole-list
 * snapshot can never overwrite the newer server version.
 *
 * The two stamps are not the same clock: a pending upsert carries the
 * editing device's edit time, while the server row carries the
 * server's receipt time (Prisma @updatedAt). Receipt is never earlier
 * than the edit it stored, so comparisons are last-writer-wins by
 * arrival — a deliberate approximation, exact enough on devices whose
 * clocks are network-synced.
 */
export function staleUpsertIds<T extends CollectionShape>(server: T[], pendingUpserts: T[]): string[] {
  const serverTs = new Map(server.map((c) => [c.id, ts(c)]))
  return pendingUpserts.filter((c) => {
    const serverAt = serverTs.get(c.id)
    return serverAt !== undefined && ts(c) < serverAt
  }).map((c) => c.id)
}
