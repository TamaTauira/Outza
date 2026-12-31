'use client'

import { useCallback, useEffect, useState } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { isPastEvent } from '@/lib/seo'
import { LEGACY_REMOVED_KEY, LEGACY_SAVED_KEY, guestSavesToLand, guestStorageKey, isRepeatToggle, isSavedEvent, joinAskDue, keepDeviceLocalSaves, pendingStorageKey, saveRemovalRows, savedStorageKey, savesToUpload } from '@/lib/saved-scope'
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
  statusSourceLabel?: string | null
  source?: string | null
  verified?: boolean
  lastVerifiedAt?: string | null
  organiserUrl?: string | null
  confidenceLevel?: 'high' | 'medium' | 'low'
  /** Detail link for non-board items (e.g. VibePeep Local listings); defaults to the event page. */
  href?: string
  /** Audit v5 H1: set on the tombstone the saved API returns when the
   * listing is no longer public — the record carries only the title
   * and timing, and the Saved page renders a "no longer listed" row
   * for it in its grouping. Other surfaces never render these: the
   * filtered `saved` list excludes them. */
  unlisted?: boolean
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

function readGuest(): SavedEvent[] {
  try {
    const raw = localStorage.getItem(guestStorageKey())
    const list = raw ? (JSON.parse(raw) as SavedEvent[]) : []
    if (!Array.isArray(list)) return []
    const seen = new Set<string>()
    return list.filter((s) => s && typeof s.id === 'string' && !seen.has(s.id) && !!seen.add(s.id))
  } catch {
    return []
  }
}

function writeGuest(list: SavedEvent[]) {
  try {
    localStorage.setItem(guestStorageKey(), JSON.stringify(list))
    window.dispatchEvent(new Event(EVT))
  } catch (err) {
    console.error('Could not save bookmarks:', err)
  }
}

function clearGuest() {
  try { localStorage.removeItem(guestStorageKey()) } catch {}
}

/** The stored snapshot one save keeps, whichever list it lands in. */
function snapshotOf(ev: SavedEvent): SavedEvent {
  return {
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
    ...(ev.statusSourceLabel ? { statusSourceLabel: ev.statusSourceLabel } : {}),
    ...(ev.source ? { source: ev.source } : {}),
    ...(ev.verified ? { verified: true } : {}),
    ...(ev.lastVerifiedAt ? { lastVerifiedAt: ev.lastVerifiedAt } : {}),
    ...(ev.organiserUrl ? { organiserUrl: ev.organiserUrl } : {}),
    ...(ev.seriesKey ? { seriesKey: ev.seriesKey } : {}),
    ...(ev.unlisted ? { unlisted: true } : {}),
  }
}

/** The join sheet (components/join-prompt.tsx) listens for this. */
export const JOIN_EVENT = 'vp-open-join'
const JOIN_ASK_KEY = 'vibepeep-join-ask-v1'

function joinAskAsked(): boolean {
  try { return localStorage.getItem(JOIN_ASK_KEY) === 'asked' } catch { return false }
}

/** Ask once, at the second device save. The flag is set before the sheet
 * opens, so a dismissed or ignored ask never repeats on later saves. */
function askJoin() {
  try { localStorage.setItem(JOIN_ASK_KEY, 'asked') } catch {}
  window.dispatchEvent(new CustomEvent(JOIN_EVENT, { detail: { next: window.location.pathname + window.location.search } }))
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

/**
 * Per-event reminder state (B10 / R-47): the account's day-before nudge
 * switch plus the events muted individually. The server is the truth
 * (the switch on the User row, mutes as REMINDER-OFF markers); this
 * device copy is a cache in the same shape as the saves themselves,
 * refreshed by every account sync and by every toggle.
 */
export interface ReminderState { globalOn: boolean; off: string[] }

const REMINDERS_KEY_PREFIX = 'sydney-events-saved-reminders-v1'
export const remindersStorageKey = (userId: string) => `${REMINDERS_KEY_PREFIX}:user:${userId}`

function readReminders(userId: string): ReminderState {
  try {
    const raw = JSON.parse(localStorage.getItem(remindersStorageKey(userId)) ?? 'null') as Partial<ReminderState> | null
    return { globalOn: raw?.globalOn === true, off: Array.isArray(raw?.off) ? raw.off.filter((x): x is string => typeof x === 'string') : [] }
  } catch {
    return { globalOn: false, off: [] }
  }
}

function writeReminders(userId: string, state: ReminderState) {
  try {
    localStorage.setItem(remindersStorageKey(userId), JSON.stringify(state))
    window.dispatchEvent(new Event(EVT))
  } catch (err) {
    console.error('Could not save reminder state:', err)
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
 * This device's signed-out (guest) saves land here, once, at sign-in.
 */
export async function syncSavedWithAccount(userId?: string | null) {
  const id = userId ?? activeUserId
  if (!id) return
  purgeLegacy()
  try {
    // The `?owner=` discriminator mirrors the itinerary read: it makes
    // this request's service-worker cache key account-specific, so a
    // cached response for one account can never be served to another
    // regardless of partition timing (red review, PR #663 — the first
    // sync otherwise raced the partition post and could persist the
    // previous account's cached saves into this account's store). The
    // route ignores the unknown query parameter; the session decides
    // whose saves are returned.
    const loaded = await readJson<{ events: SavedEvent[]; reminders?: ReminderState }>(`/api/me/saved?owner=${encodeURIComponent(id)}`)
    if (!loaded.ok) {
      if (loaded.reason === 'network') savedSyncMissed = true
      else if (loaded.reason !== 'abort') console.error('Saved sync failed:', loaded.status)
      return
    }
    savedSyncMissed = false
    if (loaded.data.reminders) {
      writeReminders(id, { globalOn: !!loaded.data.reminders.globalOn, off: Array.isArray(loaded.data.reminders.off) ? loaded.data.reminders.off : [] })
    }
    const events = loaded.data.events
    const server = Array.isArray(events) ? events : []
    const pending = readPending(id)
    // This device's signed-out saves land in the account that just signed
    // in: the ones it doesn't already hold (and that haven't already
    // happened) become pending saves and ride the one-at-a-time upload
    // below — never a bulk import. The guest bucket is emptied either way,
    // so a later, different account on this device starts from its own
    // saves only, and the join ask is re-armed for a future signed-out stint.
    const guest = readGuest()
    if (guest.length) {
      const landing = guestSavesToLand(guest.filter((g) => !isPastEvent(g)), server)
      const queued = new Set(pending.map((p) => p.eventId))
      for (const g of landing) {
        if (!queued.has(g.id)) pending.push({ eventId: g.id, saved: true, snapshot: g })
      }
      clearGuest()
      try { localStorage.removeItem(JOIN_ASK_KEY) } catch {}
    }
    // A toggle that landed while the fetch above was in flight has already
    // written its own pending entry; merge it in rather than clobber it.
    const fresh = readPending(id)
    const known = new Set(pending.map((p) => p.eventId))
    const allPending = [...pending, ...fresh.filter((p) => !known.has(p.eventId))]
    if (guest.length || allPending.length !== pending.length) writePending(id, allPending)
    const uploadIds = savesToUpload(id, allPending.map((p) => p.eventId))
    const kept = allPending.filter((p) => uploadIds.includes(p.eventId))
    writeFor(id, applyPending(keepDeviceLocalSaves(server, readFor(id)), kept))
    for (const p of kept) {
      const res = await fetch('/api/me/saved', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventId: p.eventId, saved: p.saved, ...(p.surface ? { surface: p.surface } : {}) }),
      }).catch(() => null)
      if (res?.ok) writePending(id, readPending(id).filter((row) => row.eventId !== p.eventId))
      else if (res?.status === 404) writePending(id, readPending(id).filter((row) => row.eventId !== p.eventId))
      else if (!res) savedSyncMissed = true
    }
  } catch (err) {
    savedSyncMissed = true
    console.error('Saved sync failed:', err)
  }
}

/**
 * When each event was last toggled, for the double-fire guard in
 * toggle (P1-006, isRepeatToggle in lib/saved-scope). Module-level so
 * every useSaved() mount — board row, card, peek, event page — shares
 * the one record: a double-fire that lands across two mounts of the
 * same event is still one tap. Keyed by account bucket + event id so
 * one account's tap never guards another's.
 */
const lastToggleAtByEvent = new Map<string, number>()

/** The signed-in account's saved events. Signed out, this device's guest saves. */
export function useSaved() {
  const { data, status } = useSession()
  const userId = status === 'authenticated' ? (data?.user?.id ?? null) : null
  const [saved, setSaved] = useState<SavedEvent[]>([])
  // Every save the account holds, past ones included (audit v4 H1):
  // `saved` above keeps its long-standing finished-event filter for the
  // many surfaces that read it (badges, personal rails, isSaved), while
  // the Saved page — the one surface that must show past saves, in
  // their own grouping — reads this unfiltered list and partitions it
  // itself (partitionSaved in lib/saved-scope).
  const [allSaved, setAllSaved] = useState<SavedEvent[]>([])
  // `loaded` is false until the first sync below has landed FOR THE
  // CURRENT userId: `saved` starts as an empty array, so consumers
  // that must not act on a phantom empty state (e.g. the seen-once
  // planning explainer) gate on it. Keying it to the synced userId
  // means an account switch re-arms it until that account's sync runs.
  const [syncedFor, setSyncedFor] = useState<string | null | undefined>(undefined)
  const loaded = syncedFor === userId
  const [reminders, setReminders] = useState<ReminderState>({ globalOn: false, off: [] })

  useEffect(() => {
    if (!userId) {
      setReminders({ globalOn: false, off: [] })
      return
    }
    const sync = () => setReminders(readReminders(userId))
    sync()
    window.addEventListener(EVT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(EVT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [userId])

  /** Whether this event's day-before nudge will actually fire: the account switch is on and this event is not muted. */
  const reminderOn = useCallback((ev: { id: string }) => reminders.globalOn && !reminders.off.includes(ev.id), [reminders])

  /**
   * Flip one event's reminder (B10 / R-47). Each step writes through
   * and updates the cache with what the server actually holds — no
   * wholesale rollback, so a half-completed flip never leaves the
   * cache disagreeing with the account.
   *
   * Turning off writes this event's mute only. Turning on clears the
   * mute; if the account switch itself is off, the toggle then turns
   * it on through /api/me (whose answer is authoritative — QA
   * accounts are held off there) and says plainly that the switch
   * covers every saved event, so a per-event tap never silently
   * re-enables the lot.
   */
  const toggleReminder = useCallback(async (ev: { id: string }) => {
    if (!userId) return
    const before = readReminders(userId)
    const on = before.globalOn && !before.off.includes(ev.id)
    const post = (reminder: boolean) => fetch('/api/me/saved', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventId: ev.id, reminder }),
    })
    if (on) {
      try {
        const res = await post(false)
        if (!res.ok) throw new Error(`reminder mute ${res.status}`)
        writeReminders(userId, { globalOn: before.globalOn, off: [...before.off, ev.id] })
      } catch (err) {
        console.error('Reminder toggle failed:', err)
        toast.error('Could not update the reminder')
      }
      return
    }
    let off = before.off
    try {
      const res = await post(true)
      if (!res.ok) throw new Error(`reminder unmute ${res.status}`)
      off = before.off.filter((id) => id !== ev.id)
      writeReminders(userId, { globalOn: before.globalOn, off })
    } catch (err) {
      console.error('Reminder toggle failed:', err)
      toast.error('Could not update the reminder')
      return
    }
    if (before.globalOn) return
    try {
      const res = await fetch('/api/me', {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reminderOptIn: true }),
      })
      if (!res.ok) throw new Error(`reminder switch ${res.status}`)
      const payload = (await res.json().catch(() => null)) as { user?: { reminderOptIn?: boolean } } | null
      const globalOn = payload?.user?.reminderOptIn === true
      writeReminders(userId, { globalOn, off })
      if (globalOn) toast('Reminders are on. That switch covers every saved event — turn it off any time in your account.')
      else toast('Reminders are off for your account, so this one stays off too.')
    } catch (err) {
      console.error('Reminder toggle failed:', err)
      toast.error('Could not update the reminder')
    }
  }, [userId])

  useEffect(() => {
    setSavedAccountLinked(!!userId, userId)
    if (!userId) {
      purgeLegacy()
      const syncGuest = () => { const all = readGuest(); setAllSaved(all); setSaved(all.filter((s) => !isPastEvent(s) && !s.unlisted)) }
      syncGuest()
      setSyncedFor(null)
      window.addEventListener(EVT, syncGuest)
      window.addEventListener('storage', syncGuest)
      return () => {
        window.removeEventListener(EVT, syncGuest)
        window.removeEventListener('storage', syncGuest)
      }
    }
    const sync = () => { const all = readFor(userId); setAllSaved(all); setSaved(all.filter((s) => !isPastEvent(s) && !s.unlisted)) }
    sync()
    setSyncedFor(userId)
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
    // Double-fire guard (P1-006): a repeat toggle of the same event
    // inside the guard window is the same tap arriving twice, and a
    // pure flip would silently undo the save it just made — ignore it.
    // The stamp is written only for a toggle that goes through, so a
    // deliberate tap once the window has passed always lands. This is
    // the saved path only: the itinerary has its own hook and is not
    // guarded here.
    const guardKey = `${userId ?? 'guest'}:${ev.id}`
    const toggleNow = Date.now()
    if (isRepeatToggle(lastToggleAtByEvent.get(guardKey), toggleNow)) return
    if (status === 'loading') {
      toast('Still signing you in. Try save again in a moment.')
      return
    }
    lastToggleAtByEvent.set(guardKey, toggleNow)
    if (!userId) {
      // Signed out, the save is kept on this device — never discarded. The
      // join ask comes at the second save; the saves land in the account
      // the moment one exists (syncSavedWithAccount).
      const guest = readGuest()
      const guestRemovals = saveRemovalRows(guest, ev)
      if (guestRemovals.length > 0) {
        writeGuest(guest.filter((s) => !guestRemovals.some((r) => r.id === s.id)))
        return
      }
      const nextGuest = [...guest, snapshotOf(ev)]
      writeGuest(nextGuest)
      if (joinAskDue(nextGuest.filter((s) => !isPastEvent(s)).length, joinAskAsked())) askJoin()
      return
    }
    const list = readFor(userId)
    // Saving is per occurrence, but a recurring series reads as one: when any
    // occurrence of this event's series is already saved, this toggle takes
    // the series back out instead of stacking another date (E2E-14).
    const removalRows = saveRemovalRows(list, ev)
    const exists = removalRows.length > 0
    const snapshot = snapshotOf(ev)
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
  }, [userId, status])

  return { saved, allSaved, isSaved, toggle, signedIn: !!userId, reminderOn, toggleReminder, loaded }
}
