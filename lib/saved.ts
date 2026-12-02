'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { isPastEvent } from '@/lib/seo'
import { LEGACY_REMOVED_KEY, LEGACY_SAVED_KEY, isSavedEvent, keepDeviceLocalSaves, pendingStorageKey, saveRemovalRows, savedStorageKey, savesToUpload } from '@/lib/saved-scope'
import { listenForOneReconnect, readJson } from '@/lib/client-fetch'

export interface SavedEvent {
  id: string
  title: string
  description: string | null
  date: string
  endDate: string | null
  time: string | null
  endTime: string | null
  /** Set when the source listed no clock time. Ranking uses this with startsAt/endsAt. */
  allDay?: boolean
  startsAt?: string | null
  endsAt?: string | null
  venueName: string
  suburb: string | null
  category: string
  subTags: string[]
  isLGBTI: boolean
  isFree: boolean
  price: string | null
  priceMin?: number | null
  priceMax?: number | null
  venueAddress?: string | null
  ticketUrl: string | null
  updatedAt?: string
  city?: string
  latitude?: number | null
  longitude?: number | null
  promoTier?: string | null
  /** Ingest's series key (same title, venue and city). One saved occurrence stands for the whole run of a recurring event. */
  seriesKey?: string | null
  /** Paid placement. The row stays in time order; the label is the only change. */
  sponsored?: boolean
  friendsGoing?: string[]
  status?: string | null
  statusSource?: string | null
  source?: string | null
  verified?: boolean
  lastVerifiedAt?: string | null
  organiserUrl?: string | null
  confidenceLevel?: 'high' | 'medium' | 'low'
  /** Detail link for non-board items (e.g. VibePeep Local listings); defaults to the event page. */
  href?: string
  /** Local section key, set on Local board records so the map popup's picture resolves from the section's holding scene. */
  section?: string | null
  imageUrl?: string | null
  imageWidth?: number | null
  imageHeight?: number | null
  imageColor?: string | null
  imageBlur?: string | null
  imageDisplay?: unknown
}

const EVT = 'sydney-events-saved-change'

interface PendingSave { eventId: string; saved: boolean; snapshot?: SavedEvent; surface?: string }

function purgeLegacy() {
  try {
    localStorage.removeItem(LEGACY_SAVED_KEY)
    localStorage.removeItem(LEGACY_REMOVED_KEY)
  } catch {}
}

function readFor(userId: string): SavedEvent[] {
  const key = savedStorageKey(userId)
  if (!key) return []
  try {
    const raw = localStorage.getItem(key)
    const list = raw ? (JSON.parse(raw) as SavedEvent[]) : []
    if (!Array.isArray(list)) return []
    const seen = new Set<string>()
    return list.filter((s) => s && typeof s.id === 'string' && !seen.has(s.id) && !!seen.add(s.id))
  } catch {
    return []
  }
}

function readPending(userId: string): PendingSave[] {
  try {
    const v = JSON.parse(localStorage.getItem(pendingStorageKey(userId)) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => x && typeof x.eventId === 'string') : []
  } catch { return [] }
}

function writePending(userId: string, rows: PendingSave[]) {
  try { localStorage.setItem(pendingStorageKey(userId), JSON.stringify(rows.slice(-500))) } catch {}
}

function writeFor(userId: string, list: SavedEvent[]) {
  const key = savedStorageKey(userId)
  if (!key) return
  try {
    localStorage.setItem(key, JSON.stringify(list))
    window.dispatchEvent(new Event(EVT))
  } catch (err) {
    console.error('Could not save bookmarks:', err)
  }
}

function applyPending(list: SavedEvent[], pending: PendingSave[]): SavedEvent[] {
  let next = list
  for (const p of pending) {
    if (p.saved) {
      if (!next.some((e) => e.id === p.eventId) && p.snapshot) next = [...next, p.snapshot]
    } else {
      next = next.filter((e) => e.id !== p.eventId)
    }
  }
  return next
}

/** The signed-in account, if any. Toggles before this is set are not stored. */
let activeUserId: string | null = null
let savedSyncMissed = false
export function setSavedAccountLinked(v: boolean, userId?: string | null) {
  activeUserId = v ? (userId ?? null) : null
}

/** Record a whole removal pass as pending up front. The pushes below write
 * their own pending entry one at a time; without this, a sync landing
 * mid-pass would apply the server list (rows still saved there, no pending
 * entry yet) and resurrect a row this pass is about to delete. */
function markPendingRemovals(userId: string, rows: SavedEvent[], surface?: string) {
  const ids = new Set(rows.map((r) => r.id))
  const pending = readPending(userId).filter((p) => !ids.has(p.eventId))
  for (const row of rows) pending.push({ eventId: row.id, saved: false, snapshot: row, ...(surface ? { surface } : {}) })
  writePending(userId, pending)
}

function pushToAccount(userId: string, eventId: string, saved: boolean, snapshot?: SavedEvent, surface?: string): Promise<'ok' | 'rejected' | 'offline'> {
  const pending = readPending(userId).filter((p) => p.eventId !== eventId)
  pending.push({ eventId, saved, ...(snapshot ? { snapshot } : {}), ...(surface ? { surface } : {}) })
  writePending(userId, pending)
  const dropPending = () => writePending(userId, readPending(userId).filter((p) => p.eventId !== eventId))
  return fetch('/api/me/saved', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventId, saved, ...(surface ? { surface } : {}) }),
  }).then((r) => {
    if (!r.ok) {
      dropPending()
      return 'rejected' as const
    }
    dropPending()
    return 'ok' as const
  }).catch(() => 'offline' as const)
}

/**
 * Loads this account's saves from the server and replaces the device cache.
 * Does not upload another account's bookmarks. Pending toggles for this account are kept.
 */
export async function syncSavedWithAccount(userId?: string | null) {
  const id = userId ?? activeUserId
  if (!id) return
  purgeLegacy()
  try {
    const loaded = await readJson<{ events: SavedEvent[] }>('/api/me/saved')
    if (!loaded.ok) {
      if (loaded.reason === 'network') savedSyncMissed = true
      else if (loaded.reason !== 'abort') console.error('Saved sync failed:', loaded.status)
      return
    }
    savedSyncMissed = false
    const events = loaded.data.events
    const server = Array.isArray(events) ? events : []
    const pending = readPending(id)
    const uploadIds = savesToUpload(id, pending.map((p) => p.eventId))
    const kept = pending.filter((p) => uploadIds.includes(p.eventId))
    writeFor(id, applyPending(keepDeviceLocalSaves(server, readFor(id)), kept))
    for (const p of kept) {
      const res = await fetch('/api/me/saved', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventId: p.eventId, saved: p.saved, ...(p.surface ? { surface: p.surface } : {}) }),
      }).catch(() => null)
      if (res?.ok) writePending(id, readPending(id).filter((row) => row.eventId !== p.eventId))
    }
  } catch (err) {
    savedSyncMissed = true
    console.error('Saved sync failed:', err)
  }
}

/** This account's saved events. Signed out, the list and the badge stay empty. */
export function useSaved() {
  const router = useRouter()
  const { data, status } = useSession()
  const userId = status === 'authenticated' ? (data?.user?.id ?? null) : null
  const [saved, setSaved] = useState<SavedEvent[]>([])

  useEffect(() => {
    setSavedAccountLinked(!!userId, userId)
    if (!userId) {
      purgeLegacy()
      setSaved([])
      return
    }
    const sync = () => setSaved(readFor(userId).filter((s) => !isPastEvent(s)))
    sync()
    window.addEventListener(EVT, sync)
    window.addEventListener('storage', sync)
    const stopRetry = listenForOneReconnect(() => { void syncSavedWithAccount(userId) }, () => savedSyncMissed)
    return () => {
      window.removeEventListener(EVT, sync)
      window.removeEventListener('storage', sync)
      stopRetry()
    }
  }, [userId])

  const isSaved = useCallback((id: string, seriesKey?: string | null) => isSavedEvent(saved, id, seriesKey), [saved])

  const toggle = useCallback((ev: SavedEvent, surface?: string) => {
    if (status === 'loading') {
      toast('Still signing you in. Try save again in a moment.')
      return
    }
    if (!userId) {
      toast('Sign in to save events', {
        action: { label: 'Sign in', onClick: () => router.push(`/login?next=${encodeURIComponent(window.location.pathname)}`) },
      })
      return
    }
    const list = readFor(userId)
    // Saving is per occurrence, but a recurring series reads as one: when any
    // occurrence of this event's series is already saved, this toggle takes
    // the series back out instead of stacking another date (E2E-14).
    const removalRows = saveRemovalRows(list, ev)
    const exists = removalRows.length > 0
    const snapshot: SavedEvent = {
      id: ev.id, title: ev.title, description: ev.description, date: ev.date, endDate: ev.endDate,
      time: ev.time, endTime: ev.endTime, venueName: ev.venueName, suburb: ev.suburb, category: ev.category,
      subTags: ev.subTags ?? [], isLGBTI: ev.isLGBTI, isFree: ev.isFree, price: ev.price, ticketUrl: ev.ticketUrl,
      ...(ev.href ? { href: ev.href } : {}),
      ...(ev.city ? { city: ev.city } : {}),
      ...(ev.latitude != null ? { latitude: ev.latitude } : {}),
      ...(ev.longitude != null ? { longitude: ev.longitude } : {}),
      ...(ev.imageUrl ? { imageUrl: ev.imageUrl } : {}),
      ...(ev.priceMin != null ? { priceMin: ev.priceMin } : {}),
      ...(ev.priceMax != null ? { priceMax: ev.priceMax } : {}),
      ...(ev.venueAddress ? { venueAddress: ev.venueAddress } : {}),
      ...(ev.status ? { status: ev.status } : {}),
      ...(ev.statusSource ? { statusSource: ev.statusSource } : {}),
      ...(ev.source ? { source: ev.source } : {}),
      ...(ev.verified ? { verified: true } : {}),
      ...(ev.lastVerifiedAt ? { lastVerifiedAt: ev.lastVerifiedAt } : {}),
      ...(ev.organiserUrl ? { organiserUrl: ev.organiserUrl } : {}),
      ...(ev.seriesKey ? { seriesKey: ev.seriesKey } : {}),
    }
    writeFor(userId, exists ? list.filter((s) => !removalRows.some((r) => r.id === s.id)) : [...list, snapshot])
    if (!exists) {
      void pushToAccount(userId, ev.id, true, snapshot, surface).then((result) => {
        if (result === 'offline') {
          toast('Saved on this device. It will sync when you are back online.')
          return
        }
        if (result !== 'rejected') return
        const now = readFor(userId)
        writeFor(userId, now.filter((s) => s.id !== ev.id))
        toast.error('Could not save that')
      })
      return
    }
    // One removal can span several saved occurrences of a series; each is its
    // own account row, so each is pushed and, if refused, put back.
    markPendingRemovals(userId, removalRows, surface)
    void (async () => {
      let offline = false
      const rejected: SavedEvent[] = []
      for (const row of removalRows) {
        const result = await pushToAccount(userId, row.id, false, row, surface)
        if (result === 'offline') offline = true
        if (result === 'rejected') rejected.push(row)
      }
      // A refused removal is put back even when another row's push went
      // offline in the same pass; the offline note only stands on its own.
      if (rejected.length) {
        const now = readFor(userId)
        writeFor(userId, [...now, ...rejected.filter((r) => !now.some((s) => s.id === r.id))])
        toast.error('Could not update saved')
        return
      }
      if (offline) {
        toast('Saved on this device. It will sync when you are back online.')
      }
    })()
  }, [userId, status, router])

  return { saved, isSaved, toggle, signedIn: !!userId }
}
