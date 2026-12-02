'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { isPastEvent } from '@/lib/seo'
import { GUEST_ITINERARY_KEY, ITINERARY_KEY_PREFIX, LEGACY_ITINERARY_KEY, guestItineraryLands, itineraryStorageKey } from '@/lib/itinerary-scope'
import { cleanItineraryItems, mergeItineraryItems, sameItineraryItems } from '@/lib/itinerary-sync'
import { readJson } from '@/lib/client-fetch'

/** One stop in the visitor's itinerary: an VibePeep event or their own custom stop (dinner, meet-up…). */
export interface ItineraryItem {
  id: string // event id, or `custom-…`
  kind: 'event' | 'custom'
  title: string
  date: string // YYYY-MM-DD
  time: string | null
  endTime: string | null
  venueName: string | null
  suburb: string | null
  note: string | null
  addedAt: number
  /** Detail link for non-board stops (e.g. VibePeep Local listings); defaults to the event page. */
  href?: string | null
  /** Full address / place text, used for maps and travel times. */
  place?: string | null
  city?: string | null
  lat?: number | null
  lng?: number | null
  /** Set once a location lookup failed, so it isn't retried on every visit. */
  geoFailed?: boolean
  /** Ids of stops the visitor said are fine to overlap with this one (they'll leave early / pop in). */
  okWith?: string[]
  /** Set when the stop came from a paid local recommendation (shown with a Sponsored label). */
  adId?: string | null
  /** Optional label for a custom stop. Events keep their own category. */
  stopCategory?: string | null
  /** Picture copied from the listing when the stop was added. */
  imageUrl?: string | null
  /** Manual order within a day. Absent until the visitor rearranges that day. */
  order?: number | null
}

const EVT = 'outza-itinerary-change'

let boundUser: string | null | undefined = undefined

function storageKey(): string {
  return itineraryStorageKey(boundUser ?? null)
}

function readKey(key: string): ItineraryItem[] {
  try {
    const list = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(list) ? list : []
  } catch {
    return []
  }
}

function writeKey(key: string, list: ItineraryItem[]) {
  try {
    localStorage.setItem(key, JSON.stringify(list))
    window.dispatchEvent(new Event(EVT))
  } catch (err) {
    console.error('Could not save itinerary:', err)
  }
}

function read(): ItineraryItem[] {
  return readKey(storageKey())
}

function write(list: ItineraryItem[]) {
  writeKey(storageKey(), list)
  if (boundUser) schedulePush(boundUser)
}

/* ------------------------------------------------------------------ */
/* Account sync (B10 / R-40). The device copy above stays the working  */
/* cache; the account row is the durable copy. Sync is best-effort:    */
/* while the server table has not landed, or the device is offline,    */
/* everything keeps working exactly as the device-only version did,    */
/* and the UI must not claim account storage until a round-trip has    */
/* actually succeeded (itineraryAccountSynced).                        */
/* ------------------------------------------------------------------ */

const syncedKey = (userId: string) => `${ITINERARY_KEY_PREFIX}:user:${userId}:synced`
const metaKey = (userId: string) => `${ITINERARY_KEY_PREFIX}:user:${userId}:meta`

/** True once this account's itinerary has completed a server round-trip on this device. */
export function itineraryAccountSynced(userId: string | null | undefined): boolean {
  if (!userId) return false
  try { return localStorage.getItem(syncedKey(userId)) === '1' } catch { return false }
}

function lastSyncAt(userId: string): number {
  try {
    const meta = JSON.parse(localStorage.getItem(metaKey(userId)) ?? 'null') as { lastSyncAt?: number } | null
    return typeof meta?.lastSyncAt === 'number' ? meta.lastSyncAt : 0
  } catch { return 0 }
}

function markSynced(userId: string, remoteUpdatedAt: number | null) {
  try {
    localStorage.setItem(syncedKey(userId), '1')
    localStorage.setItem(metaKey(userId), JSON.stringify({ lastSyncAt: remoteUpdatedAt ?? Date.now() }))
  } catch {}
  window.dispatchEvent(new Event(EVT))
}

let pushTimer: ReturnType<typeof setTimeout> | null = null
let armFirstSyncToast = false

function schedulePush(userId: string) {
  if (pushTimer) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => { void pushItinerary(userId) }, 600)
}

async function pushItinerary(userId: string): Promise<void> {
  if (boundUser !== userId) return
  const key = itineraryStorageKey(userId)
  const wasSynced = itineraryAccountSynced(userId)
  try {
    const res = await fetch('/api/me/itinerary', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ownerId: userId,
        items: readKey(key),
        label: (() => { try { return localStorage.getItem(`${key}:label`) } catch { return null } })(),
      }),
    })
    if (!res.ok) return
    const payload = (await res.json().catch(() => null)) as { updatedAt?: number } | null
    markSynced(userId, typeof payload?.updatedAt === 'number' ? payload.updatedAt : null)
    if (armFirstSyncToast && !wasSynced) {
      armFirstSyncToast = false
      toast.success('Saved to your account — it’ll be here on every device.')
    }
  } catch {
    // Offline or not landed yet: the device copy is intact and the
    // next change or sign-in retries.
  }
}

/**
 * Reconcile this device's copy with the account's: union by stop id
 * (lib/itinerary-sync), adopt the account's plan name when it is the
 * newer copy and this device has none of its own, then push back if
 * the merge gave the account anything it did not have.
 */
export async function syncItineraryWithAccount(userId: string): Promise<void> {
  const loaded = await readJson<{ available?: boolean; items?: unknown; label?: string | null; updatedAt?: number | null }>(
    `/api/me/itinerary?owner=${encodeURIComponent(userId)}`,
  )
  if (!loaded.ok) return
  if (loaded.data?.available === false) return
  if (boundUser !== userId) return
  const key = itineraryStorageKey(userId)
  const remote = cleanItineraryItems(loaded.data.items)
  const remoteUpdatedAt = typeof loaded.data.updatedAt === 'number' ? loaded.data.updatedAt : null
  const remoteNewer = (remoteUpdatedAt ?? 0) > lastSyncAt(userId)
  const local = readKey(key)
  const merged = mergeItineraryItems(local, remote, { remoteNewer })
  let labelChanged = false
  try {
    const localLabel = localStorage.getItem(`${key}:label`)
    if (remoteNewer && loaded.data.label && loaded.data.label !== localLabel) {
      localStorage.setItem(`${key}:label`, loaded.data.label)
      labelChanged = true
    }
  } catch {}
  writeKey(key, merged)
  markSynced(userId, remoteUpdatedAt)
  if (!sameItineraryItems(merged, remote) || labelChanged) void pushItinerary(userId)
}

/** Where this device's itinerary currently lives, for honest page copy. */
export function useItineraryStorage(): 'guest' | 'device' | 'account' {
  const [state, setState] = useState<'guest' | 'device' | 'account'>('guest')
  useEffect(() => {
    const sync = () => setState(!boundUser ? 'guest' : itineraryAccountSynced(boundUser) ? 'account' : 'device')
    sync()
    window.addEventListener(EVT, sync)
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener(EVT, sync); window.removeEventListener('storage', sync) }
  }, [])
  return state
}

/**
 * Point the device itinerary at this account. Signing in lands the
 * guest stops in the account (union; the guest bucket is emptied, like
 * guest saves) and syncs with the account row. Signing out clears
 * nothing — the account's plan is on the account. The old shared key
 * is dropped, not copied.
 */
export function bindItineraryUser(userId: string | null) {
  if (boundUser === userId) return
  const previous = boundUser
  boundUser = userId
  try { localStorage.removeItem(LEGACY_ITINERARY_KEY) } catch {}
  if (!userId) {
    window.dispatchEvent(new Event(EVT))
    return
  }
  if (guestItineraryLands(previous, userId)) {
    const guest = readKey(GUEST_ITINERARY_KEY)
    if (guest.length) {
      const key = itineraryStorageKey(userId)
      writeKey(key, mergeItineraryItems(readKey(key), guest, { remoteNewer: false }))
      try {
        const guestLabel = localStorage.getItem(`${GUEST_ITINERARY_KEY}:label`)
        if (guestLabel && !localStorage.getItem(`${key}:label`)) localStorage.setItem(`${key}:label`, guestLabel)
        localStorage.removeItem(`${GUEST_ITINERARY_KEY}:label`)
      } catch {}
      writeKey(GUEST_ITINERARY_KEY, [])
    }
  }
  void syncItineraryWithAccount(userId)
}

export const ITINERARY_NAME_LIMIT = 80

const labelKey = () => `${storageKey()}:label`

/** The name the visitor gave this plan. Empty means the page should derive one from the stops. */
export function useItineraryLabel() {
  const [label, setLabel] = useState('')
  useEffect(() => {
    const sync = () => {
      try { setLabel(localStorage.getItem(labelKey()) ?? '') } catch { setLabel('') }
    }
    sync()
    window.addEventListener(EVT, sync)
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener(EVT, sync); window.removeEventListener('storage', sync) }
  }, [])
  const save = useCallback((next: string) => {
    try {
      const clean = next.trim().slice(0, ITINERARY_NAME_LIMIT)
      if (clean) localStorage.setItem(labelKey(), clean)
      else localStorage.removeItem(labelKey())
      window.dispatchEvent(new Event(EVT))
      if (boundUser) schedulePush(boundUser)
    } catch (err) {
      console.error('Could not save itinerary name:', err)
    }
  }, [])
  return { label, save }
}

export const sortItinerary = (list: ItineraryItem[]) =>
  [...list].sort((a, b) => `${a.date} ${a.time ?? '99:99'}`.localeCompare(`${b.date} ${b.time ?? '99:99'}`))

const toMin = (t: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null)

/** Stops open for this long (markets, fairs, exhibitions) are drop-in windows, not fixed sessions. */
const OPEN_WINDOW_MIN = 180
/** A drop-in window still works if this much of it is free around the other stop. */
const MIN_VISIT_MIN = 60

/** End minute of a stop; an end time earlier than the start means it runs past midnight. */
const endMin = (s: number, end: string | null) => {
  const e = toMin(end)
  if (e === null) return s + 120
  return e <= s ? e + 1440 : e
}

/** Latest effective finish across stops as "HH:MM" (past-midnight ends wrap to clock time), or null when no stop is timed.
 *  A stop with a start but no end counts as running two hours (see endMin); a stop with only an end counts at that end. */
export function itineraryFinish(items: Array<Pick<ItineraryItem, 'time' | 'endTime'>>): string | null {
  let latest: number | null = null
  for (const item of items) {
    const start = toMin(item.time)
    const end = start !== null ? endMin(start, item.endTime) : toMin(item.endTime)
    if (end !== null && Number.isFinite(end) && (latest === null || end > latest)) latest = end
  }
  if (latest === null) return null
  const wrapped = latest % 1440
  return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`
}

/** Whether two stops' times genuinely conflict on the same day.
 *  Long drop-in windows (e.g. a market open 10:00–16:00) only clash when the other stop leaves too little free time to visit. */
function pairClashes(a: ItineraryItem, b: ItineraryItem): boolean {
  const as = toMin(a.time), bs = toMin(b.time)
  if (a.date !== b.date || as === null || bs === null) return false
  const ae = endMin(as, a.endTime), be = endMin(bs, b.endTime)
  if (!(as < be && bs < ae)) return false
  // Free time left in a window once the other stop is taken out of it (the longest gap before or after).
  const freeIn = (s: number, e: number, os: number, oe: number) => Math.max(Math.max(0, Math.min(e, os) - s), Math.max(0, e - Math.max(s, oe)))
  const aOpen = ae - as >= OPEN_WINDOW_MIN && freeIn(as, ae, bs, be) >= MIN_VISIT_MIN
  const bOpen = be - bs >= OPEN_WINDOW_MIN && freeIn(bs, be, as, ae) >= MIN_VISIT_MIN
  return !(aOpen || bOpen)
}

/** For each stop, the ids of other stops it overlaps with. Pairs the visitor dismissed (okWith) are left out. */
export function clashMap(list: ItineraryItem[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  const push = (k: string, v: string) => out.set(k, [...(out.get(k) ?? []), v])
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j]
    if (a.okWith?.includes(b.id) || b.okWith?.includes(a.id)) continue
    if (pairClashes(a, b)) { push(a.id, b.id); push(b.id, a.id) }
  }
  return out
}

/** The visitor's itinerary: on the account when signed in (this device holds the working copy), on this device for guests. Separate from saved favourites. */
export function useItinerary() {
  const [items, setItems] = useState<ItineraryItem[]>([])
  useEffect(() => {
    // Stops on days before today are never shown
    const sync = () => setItems(read().filter((i) => !i.date || !isPastEvent(i)))
    sync()
    window.addEventListener(EVT, sync)
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener(EVT, sync); window.removeEventListener('storage', sync) }
  }, [])

  const has = useCallback((id: string) => items.some((i) => i.id === id), [items])
  const add = useCallback((item: Omit<ItineraryItem, 'addedAt'>, surface?: string) => {
    const list = read()
    if (list.some((i) => i.id === item.id)) return
    // The first add that lands on the account gets the proud moment
    // (R-40): the toast fires when the push actually succeeds, never
    // before, so the claim is true when it is made.
    if (boundUser && !itineraryAccountSynced(boundUser)) armFirstSyncToast = true
    write([...list, { ...item, addedAt: Date.now() }])
    if (item.kind === 'event') {
      fetch(`/api/events/${encodeURIComponent(item.id)}/signal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'ITINERARY', ...(surface ? { surface } : {}) }), keepalive: true })
        .catch((err) => console.error('Itinerary count failed:', err))
    }
  }, [])
  const remove = useCallback((id: string) => write(read().filter((i) => i.id !== id)), [])
  const update = useCallback((id: string, patch: Partial<ItineraryItem>) => write(read().map((i) => (i.id === id ? { ...i, ...patch } : i))), [])
  const clear = useCallback(() => write([]), [])

  return { items, has, add, remove, update, clear }
}

/** Builds an itinerary entry from an event as returned by the APIs. */
export function eventToItem(ev: { id: string; title: string; date: string; time?: string | null; endTime?: string | null; venueName?: string | null; venueAddress?: string | null; suburb?: string | null; city?: string | null; href?: string | null; latitude?: number | null; longitude?: number | null; lat?: number | null; lng?: number | null; imageUrl?: string | null }): Omit<ItineraryItem, 'addedAt'> {
  const lat = ev.lat ?? ev.latitude ?? null, lng = ev.lng ?? ev.longitude ?? null
  const place = [ev.venueName, ev.venueAddress, ev.suburb].filter(Boolean).join(', ') || null
  return {
    id: ev.id, kind: 'event', title: ev.title, date: String(ev.date).slice(0, 10), time: ev.time ?? null, endTime: ev.endTime ?? null,
    venueName: ev.venueName ?? null, suburb: ev.suburb ?? null, note: null, ...(ev.href ? { href: ev.href } : {}),
    place, city: ev.city ?? null, ...(lat != null && lng != null ? { lat, lng } : {}),
    ...(ev.imageUrl ? { imageUrl: ev.imageUrl } : {}),
  }
}
