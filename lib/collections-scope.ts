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

/** Keep only rows that look like collections (mirrors the client read filter). */
export function saneCollections<T extends CollectionShape>(list: unknown): T[] {
  if (!Array.isArray(list)) return []
  return list.filter(
    (item): item is T =>
      !!item &&
      typeof item === 'object' &&
      typeof (item as CollectionShape).id === 'string' &&
      typeof (item as CollectionShape).name === 'string' &&
      Array.isArray((item as CollectionShape).events),
  )
}

/**
 * The list a signed-in device should show after a sync: the server list
 * with this account's not-yet-pushed changes applied over it. A pending
 * upsert wins over the server copy of the same collection, a pending
 * delete removes it, and a collection the server has never seen keeps
 * its local place by recency. Newest activity first, as the panel shows.
 */
export function mergeServerCollections<T extends CollectionShape>(server: T[], pendingUpserts: T[], pendingDeletes: string[]): T[] {
  const deleted = new Set(pendingDeletes)
  const upsertById = new Map(pendingUpserts.map((c) => [c.id, c]))
  const seen = new Set<string>()
  const merged: T[] = []
  for (const row of server) {
    if (deleted.has(row.id)) continue
    merged.push(upsertById.get(row.id) ?? row)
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
    .sort((a, b) => b.row.updatedAt - a.row.updatedAt || a.index - b.index)
    .map(({ row }) => row)
}
