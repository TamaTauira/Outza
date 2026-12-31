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
import { redactSchoolNames, titleHeldBack } from '@/lib/community-shared'
import { decodeCollectionLink as decodeLink, encodeCollectionLink as encodeLink, sanitiseCollectionLinkEvent } from '@/lib/collection-link'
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

type PendingOps = { upserts: Collection[]; deletes: string[] }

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
    return {
      upserts: saneCollections<Collection>(v?.upserts).map(stamp),
      deletes: Array.isArray(v?.deletes) ? v.deletes.filter((x): x is string => typeof x === 'string') : [],
    }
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
  for (const c of changed) {
    ops.upserts = [...ops.upserts.filter((x) => x.id !== c.id), c]
    ops.deletes = ops.deletes.filter((id) => id !== c.id)
  }
  for (const id of deletedIds) {
    ops.upserts = ops.upserts.filter((x) => x.id !== id)
    if (!ops.deletes.includes(id)) ops.deletes.push(id)
  }
  writePending(userId, ops)
}

type ServerState =
  | { state: 'ok'; collections: Collection[]; truncated?: boolean; incomplete?: boolean }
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
  // Page through a large account (RED 793 H3): truncated means
  // another page exists, not a wedge. Bounded at 100 pages.
  const all: Collection[] = []
  let incomplete = false
  let offset: number | null = 0
  for (let page = 0; page < 100 && offset !== null; page++) {
    const loaded: Awaited<ReturnType<typeof readJson<{ collections: Collection[]; available?: boolean; truncated?: boolean; incomplete?: boolean; nextOffset?: number | null }>>> = await readJson<{ collections: Collection[]; available?: boolean; truncated?: boolean; incomplete?: boolean; nextOffset?: number | null }>(
      `/api/me/collections?owner=${encodeURIComponent(userId)}&offset=${offset}`)
    if (!loaded.ok) {
      if (loaded.reason === 'http' && loaded.status === 409) return { state: 'stale' }
      if (loaded.reason === 'network') return { state: 'offline' }
      return { state: 'unavailable' }
    }
    if (loaded.data?.available === false) return { state: 'unavailable' }
    all.push(...saneCollections<Collection>(loaded.data.collections).map(stamp))
    incomplete = incomplete || loaded.data.incomplete === true
    offset = loaded.data.truncated === true && typeof loaded.data.nextOffset === 'number' ? loaded.data.nextOffset : null
  }
  return { state: 'ok', collections: all, truncated: offset !== null, incomplete }
}

type PushResult = 'ok' | 'retry' | 'stale'

async function postCollection(userId: string, body: Record<string, unknown>): Promise<PushResult> {
  try {
    const res = await fetch('/api/me/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, ownerId: userId }),
    })
    if (res.ok) return 'ok'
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
  const ops = readPending(userId)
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
  const liveUpserts = ops.upserts.filter((c) => !stale.has(c.id) && (!partialRead || serverTs.has(c.id)))

  const failedUpserts: Collection[] = []
  const failedDeletes: string[] = []
  const pushedUpserts = new Map<string, { at: number; json: string }>()
  const pushedDeletes = new Set<string>()
  let aborted = false
  for (const c of liveUpserts) {
    if (aborted) {
      failedUpserts.push(c)
      continue
    }
    const r = await postCollection(userId, { collection: c })
    if (r === 'stale') {
      aborted = true
      failedUpserts.push(c)
      continue
    }
    if (r === 'retry') failedUpserts.push(c)
    else pushedUpserts.set(c.id, { at: c.updatedAt, json: JSON.stringify(c) })
  }
  for (const id of ops.deletes) {
    if (aborted) {
      failedDeletes.push(id)
      continue
    }
    const r = await postCollection(userId, { deleteId: id })
    if (r === 'stale') {
      aborted = true
      failedDeletes.push(id)
      continue
    }
    if (r === 'retry') failedDeletes.push(id)
    else pushedDeletes.add(id)
  }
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
    const retired = !!pushed && (c.updatedAt < pushed.at || (c.updatedAt === pushed.at && JSON.stringify(c) === pushed.json))
    if (!retired) upserts.push(c)
  }
  // A failed op the fresh queue no longer holds at all (cleared by
  // another tab's drain, say) still survives via its snapshot.
  for (const c of failedUpserts) {
    if (stillStale(c)) continue
    if (!now.upserts.some((x) => x.id === c.id) && !upserts.some((x) => x.id === c.id)) upserts.push(c)
  }
  const deletes = [...failedDeletes]
  for (const id of now.deletes) {
    if (!pushedDeletes.has(id) && !deletes.includes(id)) deletes.push(id)
  }
  writePending(userId, { upserts: upserts.filter((c) => !deletes.includes(c.id)), deletes })
  return true
}

// Pushes and syncs for one account run one at a time, in call order.
const accountChains = new Map<string, Promise<void>>()
function enqueueAccountTask(userId: string, task: () => Promise<void>): Promise<void> {
  const prev = accountChains.get(userId) ?? Promise.resolve()
  const next = prev.then(task, task)
  accountChains.set(userId, next)
  void next.finally(() => {
    if (accountChains.get(userId) === next) accountChains.delete(userId)
  })
  return next
}

let collectionsSyncMissed = false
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
    if (server.state !== 'ok' || server.truncated) {
      // Offline/unavailable, or paging exhausted: keep the
      // device cache and queue. An incomplete (malformed-tail)
      // list still syncs — aligning the cache is the recovery
      // path out of the wedge (RED 793 H3), pending ops merge
      // over it below.
      collectionsSyncMissed = true
      return
    }
    collectionsSyncMissed = false
    const pending = readPending(userId)
    const merged = mergeServerCollections(server.collections, pending.upserts, pending.deletes)
    writeList(collectionsStorageKey(userId), merged)
  })
  syncInFlight.set(userId, run)
  void run.finally(() => {
    if (syncInFlight.get(userId) === run) syncInFlight.delete(userId)
  })
  return run
}

export function useCollections() {
  const { data, status } = useSession()
  const userId = status === 'authenticated' ? (data?.user?.id ?? null) : null
  const [collections, setCollections] = useState<Collection[]>([])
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
      void judgeGuest(raw).then((result) => {
        judging = false
        if (!live) return
        // Commit race (RED 793 H4): an edit landed while judging
        // — the judged answer is stale, discard it whole and
        // re-judge the current stored list.
        if (JSON.stringify(readList(activeKey)) !== rawJson) {
          judgeQueued = false
          syncGuest()
          return
        }
        if (result) {
          // Purge raw (RED 793 H4): the judged copy (dropped
          // events tombstoned in place) always replaces the
          // stored raw snapshots, so a school title/street does
          // not sit in localStorage being re-judged every load.
          lastJudgedJson = JSON.stringify(result.judged)
          writeList(activeKey, result.judged)
          setCollections(result.judged as Collection[])
        } else setCollections([])
        if (judgeQueued) { judgeQueued = false; syncGuest() }
      })
    }
    const sync = () => {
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
    (next: Collection[], changed: Collection[], deletedIds: string[]) => {
      // Until the session resolves, no write may happen at all: with
      // userId still null a write would land in the guest list, where
      // a signed-in person's collection would sit visible to the next
      // guest on this browser and never reach their account.
      if (status === 'loading') return
      // Guest commit never paints raw snapshots (RED 792 H4):
      // the stored list judges through the judge door first
      // (writeList's change event drives syncGuest), so a raw
      // school title/venue in a just-added snapshot is never
      // rendered unjudged, even for one frame.
      if (userId) setCollections(next)
      if (userId) {
        writeList(collectionsStorageKey(userId), next)
        queueOps(userId, changed, deletedIds)
        void enqueueAccountTask(userId, async () => {
          if (!(await drainPending(userId))) collectionsSyncMissed = true
        })
      } else {
        writeList(COLLECTIONS_GUEST_KEY, next)
      }
    },
    [status, userId],
  )

  const create = useCallback(
    (name: string, events: CollectionEvent[] = []) => {
      if (status === 'loading') return null
      const clean = name.trim().slice(0, 80)
      if (!clean) return null
      const key = userId ? collectionsStorageKey(userId) : COLLECTIONS_GUEST_KEY
      const next: Collection = {
        id: `col-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`}`,
        name: clean, events, updatedAt: Date.now(),
      }
      commit([next, ...readList(key)], [next], [])
      // The return value is paintable by callers (toast): never
      // hand back a held-back or school name raw (RED 793 H4).
      return { ...next, name: titleHeldBack(clean) ? 'Collection' : redactSchoolNames(clean) }
    },
    [commit, status, userId],
  )

  const rename = useCallback(
    (id: string, name: string) => {
      const clean = name.trim().slice(0, 80)
      if (!clean) return
      const key = userId ? collectionsStorageKey(userId) : COLLECTIONS_GUEST_KEY
      const next = readList(key).map((item) => (item.id === id ? { ...item, name: clean, updatedAt: Date.now() } : item))
      const changed = next.find((item) => item.id === id)
      commit(next, changed ? [changed] : [], [])
    },
    [commit, userId],
  )

  const remove = useCallback(
    (id: string) => {
      const key = userId ? collectionsStorageKey(userId) : COLLECTIONS_GUEST_KEY
      commit(
        readList(key).filter((item) => item.id !== id),
        [],
        [id],
      )
    },
    [commit, userId],
  )

  const addEvent = useCallback(
    (id: string, event: CollectionEvent) => {
      const key = userId ? collectionsStorageKey(userId) : COLLECTIONS_GUEST_KEY
      const next = readList(key).map((item) => {
        if (item.id !== id || item.events.some((row) => row.id === event.id)) return item
        return { ...item, events: [...item.events, event], updatedAt: Date.now() }
      })
      const changed = next.find((item) => item.id === id && item.events.some((row) => row.id === event.id))
      commit(next, changed ? [changed] : [], [])
    },
    [commit, userId],
  )

  const moveEvent = useCallback(
    (fromId: string, toId: string, eventId: string) => {
      const key = userId ? collectionsStorageKey(userId) : COLLECTIONS_GUEST_KEY
      const list = readList(key)
      const from = list.find((item) => item.id === fromId)
      const event = from?.events.find((row) => row.id === eventId)
      if (!event) return
      const next = list.map((item) => {
        if (item.id === fromId) return { ...item, events: item.events.filter((row) => row.id !== eventId), updatedAt: Date.now() }
        if (item.id === toId && !item.events.some((row) => row.id === eventId)) return { ...item, events: [...item.events, event], updatedAt: Date.now() }
        return item
      })
      commit(
        next,
        next.filter((item) => item.id === fromId || item.id === toId),
        [],
      )
    },
    [commit, userId],
  )

  const removeEvent = useCallback(
    (id: string, eventId: string) => {
      const key = userId ? collectionsStorageKey(userId) : COLLECTIONS_GUEST_KEY
      const next = readList(key).map((item) => (item.id === id ? { ...item, events: item.events.filter((row) => row.id !== eventId), updatedAt: Date.now() } : item))
      const changed = next.find((item) => item.id === id)
      commit(next, changed ? [changed] : [], [])
    },
    [commit, userId],
  )

  return { collections, create, rename, remove, addEvent, moveEvent, removeEvent, signedIn: !!userId }
}
