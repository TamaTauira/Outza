'use client'

import { useCallback, useEffect, useState } from 'react'
import { useSession } from 'next-auth/react'
import {
  COLLECTIONS_GUEST_KEY,
  collectionsPendingKey,
  collectionsStorageKey,
  mergeServerCollections,
  saneCollections,
} from '@/lib/collections-scope'
import { listenForOneReconnect, readJson } from '@/lib/client-fetch'

export type CollectionEvent = {
  id: string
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

export function encodeCollectionLink(collection: Pick<Collection, 'name' | 'events'>): string {
  const payload = { name: collection.name.slice(0, 80), events: collection.events.slice(0, 40) }
  return btoa(unescape(encodeURIComponent(JSON.stringify(payload)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function decodeCollectionLink(token: string): { name: string; events: CollectionEvent[] } | null {
  try {
    const padded = token.replace(/-/g, '+').replace(/_/g, '/')
    const json = decodeURIComponent(escape(atob(padded)))
    const parsed = JSON.parse(json) as { name?: string; events?: CollectionEvent[] }
    if (!parsed?.name || !Array.isArray(parsed.events)) return null
    const events = parsed.events.filter((event) => event && typeof event.id === 'string' && typeof event.title === 'string')
    return { name: String(parsed.name).slice(0, 80), events }
  } catch {
    return null
  }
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

function readList(key: string | null): Collection[] {
  if (!key) return []
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? '[]')
    return saneCollections<Collection>(list).map((c) => ({ ...c, updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : 0 }))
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
      upserts: saneCollections<Collection>(v?.upserts),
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

type PushResult = 'ok' | 'rejected' | 'offline'

async function postCollection(body: unknown): Promise<PushResult> {
  try {
    const res = await fetch('/api/me/collections', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (res.ok) return 'ok'
    // 503 is the route saying the server side is not ready (the table
    // lands separately) or a transient failure — the op stays queued.
    if (res.status === 503) return 'offline'
    return 'rejected'
  } catch {
    return 'offline'
  }
}

/**
 * Push the queued ops for one account. An op the server refuses for
 * good is retired (a later edit re-sends the whole collection anyway);
 * an op that could not reach a ready server stays queued. Whatever was
 * queued while a drain was running survives it: the remainder is merged
 * back over the live queue, and a newer edit of a just-pushed collection
 * (later updatedAt) is kept for the next drain.
 */
async function drainPending(userId: string): Promise<void> {
  const ops = readPending(userId)
  if (!ops.upserts.length && !ops.deletes.length) return
  const failedUpserts: Collection[] = []
  const failedDeletes: string[] = []
  const pushedUpserts = new Map<string, number>()
  const pushedDeletes = new Set<string>()
  for (const c of ops.upserts) {
    const r = await postCollection({ collection: c })
    if (r === 'offline') failedUpserts.push(c)
    else pushedUpserts.set(c.id, c.updatedAt)
  }
  for (const id of ops.deletes) {
    const r = await postCollection({ deleteId: id })
    if (r === 'offline') failedDeletes.push(id)
    else pushedDeletes.add(id)
  }
  const now = readPending(userId)
  const upserts = [...failedUpserts]
  for (const c of now.upserts) {
    const pushedAt = pushedUpserts.get(c.id)
    if ((pushedAt === undefined || c.updatedAt > pushedAt) && !upserts.some((x) => x.id === c.id)) upserts.push(c)
  }
  const deletes = [...failedDeletes]
  for (const id of now.deletes) {
    if (!pushedDeletes.has(id) && !deletes.includes(id)) deletes.push(id)
  }
  writePending(userId, { upserts: upserts.filter((c) => !deletes.includes(c.id)), deletes })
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
 * sync was in flight — is never overwritten by it.
 */
export function syncCollectionsWithAccount(userId: string): Promise<void> {
  const running = syncInFlight.get(userId)
  if (running) return running
  const run = enqueueAccountTask(userId, async () => {
    await drainPending(userId)
    const loaded = await readJson<{ collections: Collection[]; available?: boolean }>('/api/me/collections')
    if (!loaded.ok) {
      if (loaded.reason === 'network') collectionsSyncMissed = true
      return
    }
    if (loaded.data?.available === false) {
      // The server table has not landed yet. Keep the cache and queue.
      collectionsSyncMissed = true
      return
    }
    collectionsSyncMissed = false
    const pending = readPending(userId)
    const merged = mergeServerCollections(saneCollections<Collection>(loaded.data.collections), pending.upserts, pending.deletes)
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
    const sync = () => setCollections(readList(activeKey))
    sync()
    window.addEventListener(EVT, sync)
    window.addEventListener('storage', sync)
    let stopRetry: (() => void) | undefined
    if (userId) {
      void syncCollectionsWithAccount(userId)
      stopRetry = listenForOneReconnect(() => {
        void syncCollectionsWithAccount(userId)
      }, () => collectionsSyncMissed)
    }
    return () => {
      window.removeEventListener(EVT, sync)
      window.removeEventListener('storage', sync)
      stopRetry?.()
    }
  }, [activeKey, userId])

  const commit = useCallback(
    (next: Collection[], changed: Collection[], deletedIds: string[]) => {
      if (userId) {
        writeList(collectionsStorageKey(userId), next)
        queueOps(userId, changed, deletedIds)
        void enqueueAccountTask(userId, () => drainPending(userId))
      } else {
        writeList(COLLECTIONS_GUEST_KEY, next)
      }
    },
    [userId],
  )

  const create = useCallback(
    (name: string, events: CollectionEvent[] = []) => {
      const clean = name.trim().slice(0, 80)
      if (!clean) return null
      const key = userId ? collectionsStorageKey(userId) : COLLECTIONS_GUEST_KEY
      const next: Collection = { id: `col-${Date.now().toString(36)}`, name: clean, events, updatedAt: Date.now() }
      commit([next, ...readList(key)], [next], [])
      return next
    },
    [commit, userId],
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
