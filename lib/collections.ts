'use client'

import { useCallback, useEffect, useState } from 'react'
import { useSession } from 'next-auth/react'
import {
  COLLECTIONS_GUEST_KEY,
  collectionsPendingKey,
  collectionsStorageKey,
  mergeServerCollections,
  saneCollections,
  staleUpsertIds,
} from '@/lib/collections-scope'
import { listenForOneReconnect, readJson } from '@/lib/client-fetch'
import { judgeGuestCollections } from '@/lib/collections-judge'
import { redactSchoolNames, stripStreetAddresses, titleHeldBack } from '@/lib/community-shared'
import { decodeCollectionLink as decodeLink, encodeCollectionLink as encodeLink, sanitiseCollectionLinkEvent } from '@/lib/collection-link'
import { canonicalJson } from '@/lib/canonical-json'
export { snapshotStatusHeld } from '@/lib/collection-link'

export type CollectionEvent = {
  id: string
  status?: string | null
  hidden?: boolean
  duplicateOfId?: string | null
  title: string
  date: string
  time: string | null
  venueName: string
  suburb: string | null
  city?: string | null
  category?: string | null
  imageUrl?: string | null
  isFree?: boolean
  price?: string | null
  href?: string | null
}

export type Collection = {
  id: string
  name: string
  events: CollectionEvent[]
  updatedAt: number
  quarantined?: boolean
  storedEventCount?: number | null
}

const EVT = 'vibepeep-collections-change'

export function sanitiseCollectionEvent<T extends CollectionEvent>(event: T): T {
  return sanitiseCollectionLinkEvent(event)
}
export function encodeCollectionLink(collection: Pick<Collection, 'name' | 'events'>): string {
  return encodeLink(collection)
}
export function decodeCollectionLink(token: unknown): { name: string; events: CollectionEvent[] } | null {
  return decodeLink(token)
}

/**
 * Where a collection list lives depends on who is asking (E2E-38).
 * Guests keep the device list, exactly as before. A signed-in person
 * gets their account's list: a per-account device cache of the server
 * copy, synced through /api/me/collections. The device list is never
 * shown to an account and never uploaded to one — the leak that put
 * one person's collections on every later account in the same browser.
 */

type PendingDelete = { id: string; at: number }
type PendingOps = {
  upserts: Collection[]
  deletes: PendingDelete[]
  /** Quarantined-refusal attempts per collection id (RED 799
   * L2): bounded retry, then an honest sync-issue surface —
   * never a silent infinite 409 loop. */
  quarantineAttempts?: Record<string, number>
}

/** Cross-tab lock (RED 795 H4): queue read-modify-write, drain
 * reconciliation and guest judge write-back run under one Web
 * Lock where available, so two tabs cannot interleave them. */
async function withCollectionsLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? (navigator as { locks?: { request: (name: string, cb: () => Promise<T>) => Promise<T> } }).locks : undefined
  // No-lock fallback (declared, RED 796 M4): browsers without
  // Web Locks run the same read-modify-write unlocked — the
  // fresh-read updater still prevents stale-list overwrites
  // within a tab, but cross-tab atomicity is not claimed.
  if (!locks) return fn()
  let started = false
  try {
    return await locks.request('vibepeep-collections', async () => { started = true; return fn() })
  } catch (err) {
    if (!started) return fn()
    throw err
  }
}

/**
 * One atomic localStorage read-modify-write (RED 796 M4):
 * the updater runs on the FRESH list inside the cross-tab
 * lock, writes the list and queues pending ops in the same
 * critical section — a concurrent tab's create can no longer
 * be lost to a stale-list overwrite, and queueOps cannot be
 * clobbered between a drain's readPending/writePending.
 */
export async function applyCollectionsCommit(
  key: string,
  userId: string | null,
  updater: (list: Collection[]) => { next: Collection[]; changed: Collection[]; deletedIds: string[] } | null,
): Promise<Collection[] | null> {
  return withCollectionsLock(async () => {
    const outcome = updater(readList(key))
    if (!outcome) return null
    writeList(key, outcome.next)
    if (userId) queueOps(userId, outcome.changed, outcome.deletedIds)
    return outcome.next
  })
}
const validOpId = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,80}$/.test(id)
const validUpsert = (c: Collection) => validOpId(c.id) && !!c.name?.trim() && Array.isArray(c.events) && c.events.length <= 500
  && c.events.every((e) => e && typeof e.id === 'string' && /^[\w-]{1,120}$/.test(e.id) && typeof e.title === 'string'
    && /^\d{4}-\d{2}-\d{2}$/.test(e.date ?? '') && typeof e.venueName === 'string')

const stamp = (c: Collection): Collection => ({ ...c, updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : 0 })

function readList(key: string | null): Collection[] {
  if (!key) return []
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? '[]')
    return saneCollections<Collection>(list).map(stamp)
  } catch {
    return []
  }
}

function writeList(key: string | null, list: Collection[]) {
  if (!key) return
  try {
    localStorage.setItem(key, JSON.stringify(list))
    window.dispatchEvent(new Event(EVT))
  } catch {}
}

function readPending(userId: string): PendingOps {
  try {
    const v = JSON.parse(localStorage.getItem(collectionsPendingKey(userId)) ?? '{}') as { upserts?: unknown; deletes?: unknown }
    const rawDeletes = Array.isArray(v?.deletes) ? v.deletes : []
    // Legacy string deletes migrate once to versioned deletes
    // stamped at migration, then keep that stamp (RED 795 H3).
    const deletes: PendingDelete[] = rawDeletes.flatMap((x) => {
      if (typeof x === 'string') return [{ id: x, at: Date.now() }]
      if (x && typeof x === 'object' && typeof (x as PendingDelete).id === 'string') {
        return [{ id: (x as PendingDelete).id, at: typeof (x as PendingDelete).at === 'number' ? (x as PendingDelete).at : Date.now() }]
      }
      return []
    })
    const rawAttempts = (v as { quarantineAttempts?: unknown })?.quarantineAttempts
    const quarantineAttempts: Record<string, number> = {}
    if (rawAttempts && typeof rawAttempts === 'object') {
      for (const [id, n] of Object.entries(rawAttempts as Record<string, unknown>)) {
        if (validOpId(id) && typeof n === 'number' && Number.isFinite(n) && n > 0) quarantineAttempts[id] = Math.floor(n)
      }
    }
    const ops: PendingOps = { upserts: saneCollections<Collection>(v?.upserts).map(stamp), deletes, quarantineAttempts }
    if (rawDeletes.some((x) => typeof x === 'string')) writePending(userId, ops)
    return ops
  } catch {
    return { upserts: [], deletes: [] }
  }
}

function writePending(userId: string, ops: PendingOps) {
  try {
    localStorage.setItem(collectionsPendingKey(userId), JSON.stringify(ops))
  } catch {}
}

function queueOps(userId: string, changed: Collection[], deletedIds: string[]) {
  const ops = readPending(userId)
  // A fresh edit re-arms the bounded quarantine retry.
  for (const c of changed) if (ops.quarantineAttempts) delete ops.quarantineAttempts[c.id]
  for (const id of deletedIds) if (ops.quarantineAttempts) delete ops.quarantineAttempts[id]
  for (const c of changed) {
    ops.upserts = [...ops.upserts.filter((x) => x.id !== c.id), c]
    ops.deletes = ops.deletes.filter((d) => d.id !== c.id)
  }
  for (const id of deletedIds) {
    ops.upserts = ops.upserts.filter((x) => x.id !== id)
    ops.deletes = [...ops.deletes.filter((d) => d.id !== id), { id, at: Date.now() }]
  }
  writePending(userId, ops)
}

type ServerState =
  | { state: 'ok'; collections: Collection[]; truncated?: boolean; incomplete?: boolean; quarantined?: string[] }
  | { state: 'unavailable' }
  | { state: 'stale' }
  | { state: 'offline' }

/**
 * Reads the account's server list, naming the queue's owner. Cookies
 * are shared across tabs, so the session behind this request may no
 * longer be the account the queue belongs to; the route answers 409
 * then, and nothing is read or written under a stale owner.
 */
async function fetchServerCollections(userId: string): Promise<ServerState> {
  // Cursor paging with dedupe (RED 795 H3): keyset pages, ids
  // seen once, bounded at 400 pages so an account past 1,000
  // collections still syncs whole.
  const all: Collection[] = []
  const seen = new Set<string>()
  let incomplete = false
  const quarantined: string[] = []
  let cursor: string | null = null
  let truncated = false
  for (let page = 0; page < 400; page++) {
    const loaded: Awaited<ReturnType<typeof readJson<{ collections: Collection[]; available?: boolean; truncated?: boolean; incomplete?: boolean; quarantined?: string[]; nextCursor?: string | null }>>> = await readJson<{ collections: Collection[]; available?: boolean; truncated?: boolean; incomplete?: boolean; quarantined?: string[]; nextCursor?: string | null }>(
      `/api/me/collections?owner=${encodeURIComponent(userId)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)
    if (!loaded.ok) {
      if (loaded.reason === 'http' && loaded.status === 409) return { state: 'stale' }
      if (loaded.reason === 'network') return { state: 'offline' }
      return { state: 'unavailable' }
    }
    if (loaded.data?.available === false) return { state: 'unavailable' }
    for (const c of saneCollections<Collection>(loaded.data.collections).map(stamp)) {
      if (seen.has(c.id)) { incomplete = true; continue }
      seen.add(c.id)
      all.push(c)
    }
    incomplete = incomplete || loaded.data.incomplete === true
    for (const id of loaded.data.quarantined ?? []) if (!quarantined.includes(id)) quarantined.push(id)
    const next: string | null = loaded.data.truncated === true && typeof loaded.data.nextCursor === 'string' ? loaded.data.nextCursor : null
    if (loaded.data.truncated === true && (!next || next === cursor)) { truncated = true; break }
    cursor = next
    if (!cursor) break
    if (page === 399) truncated = true
  }
  return { state: 'ok', collections: all, truncated, incomplete, quarantined }
}

type PushResult = 'ok' | 'retry' | 'stale' | 'invalid' | 'quarantined' | 'merge_over_cap'

async function postCollection(userId: string, body: Record<string, unknown>): Promise<PushResult> {
  try {
    const res = await fetch('/api/me/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, ownerId: userId }),
    })
    if (res.ok) return 'ok'
    const data = await res.json().catch(() => null) as { code?: string; reason?: string; error?: string } | null
    // Permanently invalid / stale-version ops retire (RED 795
    // H3): retrying a long-id or malformed op forever wedges
    // the queue behind it.
    if (data?.code === 'invalid_collection' || data?.code === 'invalid_delete' || data?.code === 'stale_version') return 'invalid'
    // Quarantined refusal (RED 798 L3, RED 799 L2): distinct
    // result so the drain can repost once with the signal,
    // then count bounded attempts. Never retire the op —
    // retiring would silently drop the edit, and pushing it
    // un-signalled would drop the stored tail.
    if (data?.code === 'quarantined_truncated') {
      // Merge-over-cap is its own result (RED 801 L4): the
      // refusal reason rides the response, so the drain can
      // surface it immediately even when the quarantine only
      // appeared between the guard read and the post (the
      // un-signalled race path), instead of waiting out the
      // bounded retry limit.
      return data.reason === 'merge_over_cap' ? 'merge_over_cap' : 'quarantined'
    }
    if (res.status === 409) return 'stale'
    // Every other failure keeps the op queued. A refusal at this layer
    // is indistinguishable from a transient failure (an expired session
    // mid-drain answers 401; a proxy can answer 429/500), and retiring
    // the op would silently erase the collection at the next sync.
    // Whole-collection upserts make a kept op self-healing: it lands
    // on a later drain, or a newer edit supersedes it.
    return 'retry'
  } catch {
    return 'retry'
  }
}

/**
 * Push the queued ops for one account. First a guard read: if the live
 * session no longer belongs to this queue's owner (another tab signed
 * someone else in), nothing is pushed and nothing is read into this
 * account's cache. Upserts the server has already moved past — the
 * same account edited the collection on another device — are retired
 * rather than pushed over the newer version. Ops that fail stay
 * queued; whatever was queued while a drain was running survives it,
 * and a same-millisecond re-edit is kept when its content differs from
 * what was pushed.
 */
async function drainPending(userId: string): Promise<boolean> {
  // Narrowed critical section (RED 797 Low): the Web Lock is
  // held only to snapshot the queue and to reconcile it —
  // never across the network drain, so another tab's commit
  // is not blocked behind this tab's fetches. Safety: upserts
  // are whole-collection and idempotent, the server version
  // token is the bounded client stamp (a commit queued during
  // the drain carries a later stamp and wins its own drain),
  // and reconciliation re-reads the fresh queue under the lock
  // exactly as before.
  const ops = await withCollectionsLock(async () => readPending(userId))
  if (!ops.upserts.length && !ops.deletes.length) return true
  const server = await fetchServerCollections(userId)
  if (server.state !== 'ok') return false
  // Recovery path (RED 793 H3): even on a truncated/incomplete
  // guard read, deletes always drain (they need no staleness
  // proof) and upserts whose id the read did show drain with
  // staleness judged; unseen upserts stay queued.
  const partialRead = server.truncated === true || server.incomplete === true
  // Upserts the server has moved past are never pushed — a newer edit
  // from another device would be overwritten — and they are retired in
  // the reconciliation at the end, not by an early write here: an early
  // write from this pre-fetch snapshot would clobber anything queued
  // while the guard read was in flight.
  const serverTs = new Map(server.collections.map((c) => [c.id, c.updatedAt]))
  const stillStale = (c: Collection) => {
    const at = serverTs.get(c.id)
    return at !== undefined && c.updatedAt < at
  }
  const stale = new Set(staleUpsertIds(server.collections, ops.upserts))
  const liveUpserts = ops.upserts.filter((c) => validUpsert(c) && !stale.has(c.id) && (!partialRead || serverTs.has(c.id)))

  const failedUpserts: Collection[] = []
  const failedDeletes: PendingDelete[] = []
  const quarantineRefusals: string[] = []
  const attempts = { ...(ops.quarantineAttempts ?? {}) }
  const pushedUpserts = new Map<string, { at: number; json: string }>()
  const pushedDeletes = new Set<string>()
  let aborted = false
  for (const c of liveUpserts) {
    if (aborted) {
      failedUpserts.push(c)
      continue
    }
    // Bounded quarantine retry (RED 799 L2): an op at the
    // attempt limit stays queued and surfaced, not reposted
    // on every drain forever.
    if ((attempts[c.id] ?? 0) >= COLLECTIONS_QUARANTINE_RETRY_LIMIT) {
      noteSyncIssue(c.id)
      failedUpserts.push(c)
      continue
    }
    // Quarantine signal (RED 798 L3, derived RED 799 L2):
    // from the op's own flag OR the guard read's quarantined
    // list — an op queued before the quarantine was known
    // signals too, instead of 409ing on every retry. The
    // server merge-preserves the stored tail.
    const signalled = !!c.quarantined || (server.quarantined?.includes(c.id) ?? false)
    let r = await postCollection(userId, {
      collection: c,
      ...(signalled ? { quarantinedTruncated: true } : {}),
    })
    if ((r === 'quarantined' || r === 'merge_over_cap') && !signalled) {
      // Quarantine appeared between guard read and post:
      // repost once with the signal (merge-preserve is safe).
      r = await postCollection(userId, { collection: c, quarantinedTruncated: true })
    }
    if (r === 'stale') {
      aborted = true
      failedUpserts.push(c)
      continue
    }
    if (r === 'quarantined' || r === 'merge_over_cap') {
      quarantineRefusals.push(c.id)
      // Merge-over-cap refusal (RED 800 L-f, race path RED
      // 801 L4): the server will not write past the cap and
      // will not drop the tail silently, so retrying
      // unchanged can never land. Surface the sync issue
      // immediately — signalled or not, the reason on the
      // response is the evidence — prompting
      // acknowledgeQuarantine (drop tail) or trimming the
      // collection so the merge fits, not after the bounded
      // retry limit. The op stays queued either way.
      if (r === 'merge_over_cap') noteSyncIssue(c.id, 'merge_over_cap')
      failedUpserts.push(c)
    } else if (r === 'retry') failedUpserts.push(c)
    else {
      delete attempts[c.id]
      collectionsSyncIssues.delete(c.id)
      pushedUpserts.set(c.id, { at: c.updatedAt, json: canonicalJson(c) })
    }
  }
  for (const del of ops.deletes) {
    if (!validOpId(del.id)) continue // invalid op retires
    if (aborted) {
      failedDeletes.push(del)
      continue
    }
    const r = await postCollection(userId, { deleteId: del.id, deleteUpdatedAt: del.at })
    if (r === 'stale') {
      aborted = true
      failedDeletes.push(del)
      continue
    }
    if (r === 'retry' || r === 'quarantined' || r === 'merge_over_cap') failedDeletes.push(del)
    else pushedDeletes.add(del.id)
  }
  return withCollectionsLock(async () => reconcileDrained(userId, {
    serverTs, stillStale, failedUpserts, failedDeletes, pushedUpserts, pushedDeletes,
    quarantineRefusals, attempts,
  }))
}

async function reconcileDrained(userId: string, drain: {
  serverTs: Map<string, number>
  stillStale: (c: Collection) => boolean
  failedUpserts: Collection[]
  failedDeletes: PendingDelete[]
  pushedUpserts: Map<string, { at: number; json: string }>
  pushedDeletes: Set<string>
  quarantineRefusals: string[]
  attempts: Record<string, number>
}): Promise<boolean> {
  const { stillStale, failedUpserts, failedDeletes, pushedUpserts, pushedDeletes } = drain
  const now = readPending(userId)
  // Build the surviving queue from the FRESH queue, not from this
  // drain's snapshots: an edit of a collection whose push just failed
  // must survive as its newest version — seeding from the failed
  // snapshot would shadow it, and the older snapshot would then be
  // pushed over the newer edit on the next drain.
  const upserts: Collection[] = []
  for (const c of now.upserts) {
    // Retire stale ops here, against the fresh queue: an edit of the
    // same collection made during the drain carries a newer stamp and
    // is kept; the stale snapshot itself is dropped.
    if (stillStale(c)) continue
    const pushed = pushedUpserts.get(c.id)
    const retired = !!pushed && (c.updatedAt < pushed.at || (c.updatedAt === pushed.at && canonicalJson(c) === pushed.json))
    if (!retired) upserts.push(c)
  }
  // A failed op the fresh queue no longer holds at all (cleared by
  // another tab's drain, say) still survives via its snapshot.
  for (const c of failedUpserts) {
    if (stillStale(c)) continue
    if (!now.upserts.some((x) => x.id === c.id) && !upserts.some((x) => x.id === c.id)) upserts.push(c)
  }
  const deletes = [...failedDeletes]
  for (const del of now.deletes) {
    if (!validOpId(del.id)) continue
    if (!pushedDeletes.has(del.id) && !deletes.some((d) => d.id === del.id)) deletes.push(del)
  }
  const deleteIds = new Set(deletes.map((d) => d.id))
  const surviving = upserts.filter((c) => validUpsert(c) && !deleteIds.has(c.id))
  // Persist bounded-retry attempts against the FRESH queue
  // (RED 799 L2): refusals this drain increment, successes
  // clear, a fresh edit queued during the drain re-arms.
  const quarantineAttempts: Record<string, number> = { ...(now.quarantineAttempts ?? {}), ...drain.attempts }
  for (const id of drain.quarantineRefusals) {
    quarantineAttempts[id] = (quarantineAttempts[id] ?? 0) + 1
    if (quarantineAttempts[id] >= COLLECTIONS_QUARANTINE_RETRY_LIMIT) noteSyncIssue(id)
  }
  for (const id of Object.keys(quarantineAttempts)) {
    if (!surviving.some((c) => c.id === id)) delete quarantineAttempts[id]
  }
  writePending(userId, { upserts: surviving, deletes, quarantineAttempts })
  return true
}

// Pushes and syncs for one account run one at a time, in call order.
const accountChains = new Map<string, Promise<void>>()
function enqueueAccountTask(userId: string, task: () => Promise<void>): Promise<void> {
  const prev = accountChains.get(userId) ?? Promise.resolve()
  const next: Promise<void> = prev.then(task, task)
  accountChains.set(userId, next)
  void next.finally(() => {
    if (accountChains.get(userId) === next) accountChains.delete(userId)
  })
  return next
}

let collectionsSyncMissed = false
/** Honest sync-issue surface (RED 799 L2, RED 800 L-f):
 * collection ids whose queued edit hit the bounded
 * quarantine-retry limit, or whose signalled merge was
 * refused over-cap (acknowledge-or-trim prompt). The op
 * stays queued (never silently dropped); the hook exposes
 * this so a surface can tell the person, and a fresh edit
 * or acknowledgeQuarantine re-arms it. Declared: this set
 * is in-memory only — after a reload it is re-derived on
 * the next drain (attempts persist in the pending queue;
 * a signalled over-cap refusal re-surfaces immediately). */
const collectionsSyncIssues = new Set<string>()
export const COLLECTIONS_QUARANTINE_RETRY_LIMIT = 3
function noteSyncIssue(id: string, reason: 'retry_limit' | 'merge_over_cap' = 'retry_limit') {
  if (collectionsSyncIssues.has(id)) return
  collectionsSyncIssues.add(id)
  // Log accuracy (RED 801 L4): an immediate merge-over-cap
  // surface is not a 3-times refusal; say which happened.
  console.error(reason === 'merge_over_cap'
    ? `[collections] queued edit for ${id} refused: merge over cap; kept queued, needs acknowledgement or trimming`
    : `[collections] queued edit for ${id} refused as quarantined ${COLLECTIONS_QUARANTINE_RETRY_LIMIT} times; kept queued, needs acknowledgement or a fresh edit`)
  try { window.dispatchEvent(new Event(EVT)) } catch {}
}
const syncInFlight = new Map<string, Promise<void>>()

/**
 * Loads this account's collections from the server and replaces the
 * device cache, after pushing anything queued. Pending changes are
 * merged over the server list, so an edit made offline — or while this
 * sync was in flight — is never overwritten by it. If the live session
 * turns out to belong to someone else, the sync aborts without
 * touching either account's cache.
 */
export function syncCollectionsWithAccount(userId: string): Promise<void> {
  const running = syncInFlight.get(userId)
  if (running) return running
  const run = enqueueAccountTask(userId, async () => {
    if (!(await drainPending(userId))) collectionsSyncMissed = true
    const server = await fetchServerCollections(userId)
    if (server.state === 'stale') return
    if (server.state !== 'ok' || server.truncated || server.incomplete) {
      // Incomplete overwrite guard (RED 795 H3): a malformed/
      // truncated-tail page never replaces the device cache —
      // aligning to it would drop snapshots the server still
      // holds, and a later upsert from that cache would erase
      // them server-side. Deletes/upserts already drained.
      collectionsSyncMissed = true
      return
    }
    collectionsSyncMissed = false
    // Final merge + cache write under the cross-tab lock
    // (RED 796 M4), reading pending/local fresh inside it.
    // Quarantined collections (RED 796 H-C) keep the local
    // copy when it holds more events than the cleaned server
    // copy; the next edit's upsert repairs the server row.
    await withCollectionsLock(async () => {
      const pending = readPending(userId)
      const local = readList(collectionsStorageKey(userId))
      const localById = new Map(local.map((c) => [c.id, c]))
      const serverRows = server.collections.map((row) => {
        if (!server.quarantined?.includes(row.id)) return row
        const mine = localById.get(row.id)
        return mine && mine.events.length > row.events.length ? mine : row
      })
      const merged = mergeServerCollections(serverRows, pending.upserts, pending.deletes.map((d) => d.id))
      writeList(collectionsStorageKey(userId), merged)
    })
  })
  syncInFlight.set(userId, run)
  void run.finally(() => {
    if (syncInFlight.get(userId) === run) syncInFlight.delete(userId)
  })
  return run
}

/**
 * Acknowledge a quarantined collection's truncation (RED 799
 * L2 client caller): posts the device copy with the explicit
 * acknowledgement, so the server drops the stored tail /
 * malformed rows instead of merge-preserving them. This is
 * the deliberate, person-chosen counterpart to the default
 * merge-preserve; on success the queued op and its retry
 * attempts clear. Returns false when the post did not land
 * (op stays queued and surfaced). Declared (RED 800 L-f):
 * an acknowledge carrying a stamp the server has moved past
 * 409s stale like any upsert — the newer server version
 * wins and the acknowledge must be re-issued from a fresh
 * sync; it never force-drops a tail under a newer edit.
 */
export async function acknowledgeQuarantinedCollection(userId: string, collection: Collection): Promise<boolean> {
  const r = await postCollection(userId, {
    collection,
    acknowledgeQuarantinedTruncation: true,
  })
  if (r !== 'ok') return false
  collectionsSyncIssues.delete(collection.id)
  await withCollectionsLock(async () => {
    const ops = readPending(userId)
    ops.upserts = ops.upserts.filter((c) => c.id !== collection.id)
    if (ops.quarantineAttempts) delete ops.quarantineAttempts[collection.id]
    writePending(userId, ops)
  })
  return true
}

export function useCollections() {
  const { data, status } = useSession()
  const userId = status === 'authenticated' ? (data?.user?.id ?? null) : null
  const [collections, setCollections] = useState<Collection[]>([])
  const [syncIssues, setSyncIssues] = useState<string[]>([])
  // While the session is still resolving, show neither list: flashing
  // the device list at a signed-in person is the leak in miniature.
  const activeKey = status === 'loading' ? null : userId ? collectionsStorageKey(userId) : COLLECTIONS_GUEST_KEY

  useEffect(() => {
    if (!activeKey) {
      setCollections([])
      return
    }
    let live = true
    // Guest snapshots live-judge before render (RED 790 M4),
    // chunked under the judge door's total cap so overflow is
    // judged, never truncated away (RED 791 M4). Cleanup flips
    // `live` on unmount AND on sign-in (activeKey/userId change),
    // so a late guest response can never paint over, or write
    // into, the signed-in list.
    const judgeGuest = async (raw: Collection[]) => judgeGuestCollections(raw as never)
    let judging = false
    let judgeQueued = false
    let lastJudgedJson = ''
    const syncGuest = () => {
      const raw = readList(activeKey)
      const rawJson = JSON.stringify(raw)
      // Our own judged write dispatches the change event; do not
      // re-judge the list we just wrote (loop guard).
      if (JSON.stringify(raw) === lastJudgedJson) { if (live) setCollections(raw); return }
      if (!raw.length) { if (live) setCollections([]); return }
      if (judging) { judgeQueued = true; return }
      judging = true
      void judgeGuest(raw).then(async (result) => {
        judging = false
        if (!live) return
        // Cross-tab lock (RED 795 H4): recheck + write-back are
        // atomic against another tab's commit/judge purge.
        const outcome = await withCollectionsLock(async () => {
          if (JSON.stringify(readList(activeKey)) !== rawJson) return 'stale' as const
          if (!result) return 'unavailable' as const
          lastJudgedJson = JSON.stringify(result.judged)
          writeList(activeKey, result.judged)
          return 'written' as const
        })
        if (!live) return
        if (outcome === 'stale') { judgeQueued = false; syncGuest(); return }
        if (outcome === 'written' && result) setCollections(result.judged as Collection[])
        else setCollections([])
        if (judgeQueued) { judgeQueued = false; syncGuest() }
      })
    }
    const sync = () => {
      setSyncIssues([...collectionsSyncIssues])
      if (userId) setCollections(readList(activeKey))
      else syncGuest()
    }
    sync()
    window.addEventListener(EVT, sync)
    window.addEventListener('storage', sync)
    let stopRetry: (() => void) | undefined
    if (userId) {
      void syncCollectionsWithAccount(userId)
      stopRetry = listenForOneReconnect(() => {
        void syncCollectionsWithAccount(userId)
      }, () => collectionsSyncMissed)
    } else {
      stopRetry = listenForOneReconnect(() => syncGuest(), () => true)
    }
    return () => {
      live = false
      window.removeEventListener(EVT, sync)
      window.removeEventListener('storage', sync)
      stopRetry?.()
    }
  }, [activeKey, userId])

  const commit = useCallback(
    (updater: (list: Collection[]) => { next: Collection[]; changed: Collection[]; deletedIds: string[] } | null) => {
      // Until the session resolves, no write may happen at all: with
      // userId still null a write would land in the guest list, where
      // a signed-in person's collection would sit visible to the next
      // guest on this browser and never reach their account.
      if (status === 'loading') return
      // Every commit is a locked fresh-read read-modify-write
      // (RED 796 M4): the updater sees the list as it is inside
      // the lock, never a stale copy another tab has moved past.
      // Guest commit never paints raw snapshots (RED 792 H4):
      // the stored list judges through the judge door first
      // (writeList's change event drives syncGuest).
      const key = userId ? collectionsStorageKey(userId) : COLLECTIONS_GUEST_KEY
      if (!key) return
      void applyCollectionsCommit(key, userId, updater).then((next) => {
        if (userId && next) setCollections(next)
      })
      if (userId) {
        void enqueueAccountTask(userId, async () => {
          if (!(await drainPending(userId))) collectionsSyncMissed = true
        })
      }
    },
    [status, userId],
  )

  const create = useCallback(
    (name: string, events: CollectionEvent[] = []) => {
      if (status === 'loading') return null
      const clean = name.trim().slice(0, 80)
      if (!clean) return null
      const next: Collection = {
        id: `col-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`,
        name: clean, events, updatedAt: Date.now(),
      }
      commit((list) => ({ next: [next, ...list.filter((item) => item.id !== next.id)], changed: [next], deletedIds: [] }))
      // The return value is paintable by callers (toast): name
      // and events are judged before hand-back (RED 795 H4) —
      // held-back events tombstone, school/street text redacts.
      const judgedEvents = events.map((event) => {
        const cleanEvent = sanitiseCollectionEvent(event)
        if (titleHeldBack(cleanEvent.title) || cleanEvent.hidden || cleanEvent.duplicateOfId) {
          return { ...cleanEvent, title: 'Listing no longer available', venueName: '', suburb: null, imageUrl: null, price: null, href: null }
        }
        return {
          ...cleanEvent,
          title: redactSchoolNames(stripStreetAddresses(cleanEvent.title)),
          venueName: redactSchoolNames(stripStreetAddresses(cleanEvent.venueName)),
        }
      })
      return { ...next, events: judgedEvents, name: titleHeldBack(clean) ? 'Collection' : redactSchoolNames(clean) }
    },
    [commit, status, userId],
  )

  const rename = useCallback(
    (id: string, name: string) => {
      const clean = name.trim().slice(0, 80)
      if (!clean) return
      commit((list) => {
        const next = list.map((item) => (item.id === id ? { ...item, name: clean, updatedAt: Date.now() } : item))
        const changed = next.find((item) => item.id === id)
        return { next, changed: changed ? [changed] : [], deletedIds: [] }
      })
    },
    [commit, userId],
  )

  const remove = useCallback(
    (id: string) => {
      commit((list) => ({ next: list.filter((item) => item.id !== id), changed: [], deletedIds: [id] }))
    },
    [commit, userId],
  )

  const addEvent = useCallback(
    (id: string, event: CollectionEvent) => {
      commit((list) => {
        const next = list.map((item) => {
          if (item.id !== id || item.events.some((row) => row.id === event.id)) return item
          return { ...item, events: [...item.events, event], updatedAt: Date.now() }
        })
        const changed = next.find((item) => item.id === id && item.events.some((row) => row.id === event.id))
        return { next, changed: changed ? [changed] : [], deletedIds: [] }
      })
    },
    [commit, userId],
  )

  const moveEvent = useCallback(
    (fromId: string, toId: string, eventId: string) => {
      commit((list) => {
        const from = list.find((item) => item.id === fromId)
        const event = from?.events.find((row) => row.id === eventId)
        if (!event) return null
        const next = list.map((item) => {
          if (item.id === fromId) return { ...item, events: item.events.filter((row) => row.id !== eventId), updatedAt: Date.now() }
          if (item.id === toId && !item.events.some((row) => row.id === eventId)) return { ...item, events: [...item.events, event], updatedAt: Date.now() }
          return item
        })
        return { next, changed: next.filter((item) => item.id === fromId || item.id === toId), deletedIds: [] }
      })
    },
    [commit, userId],
  )

  const removeEvent = useCallback(
    (id: string, eventId: string) => {
      commit((list) => {
        const next = list.map((item) => (item.id === id ? { ...item, events: item.events.filter((row) => row.id !== eventId), updatedAt: Date.now() } : item))
        const changed = next.find((item) => item.id === id)
        return { next, changed: changed ? [changed] : [], deletedIds: [] }
      })
    },
    [commit, userId],
  )

  const acknowledgeQuarantine = useCallback(
    async (id: string) => {
      if (!userId) return false
      const mine = readList(collectionsStorageKey(userId)).find((c) => c.id === id)
      if (!mine) return false
      const ok = await acknowledgeQuarantinedCollection(userId, mine)
      if (ok) setSyncIssues([...collectionsSyncIssues])
      return ok
    },
    [userId],
  )

  return { collections, create, rename, remove, addEvent, moveEvent, removeEvent, signedIn: !!userId, syncIssues, acknowledgeQuarantine }
}
