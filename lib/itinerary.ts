'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { isPastEvent } from '@/lib/seo'
import { GUEST_ITINERARY_KEY, ITINERARY_KEY_PREFIX, LEGACY_ITINERARY_KEY, guestItineraryLands, itineraryStorageKey } from '@/lib/itinerary-scope'
import { cleanItineraryItems, cleanTombstones, isTombstoned, mergeItineraryItems, mergeTombstones, sameItineraryItems, sameTombstones } from '@/lib/itinerary-sync'
import { readJson } from '@/lib/client-fetch'
import { suburbIsVenueName } from '@/lib/cities'

/** One stop in the visitor's itinerary: an VibePeep event or their own custom stop (dinner, meet-up…). */
export interface ItineraryItem {
  id: string // event id, or `custom-…`
  kind: 'event' | 'custom'
  title: string
  date: string // YYYY-MM-DD
  /** Last day of a multi-day / overnight run (YYYY-MM-DD), when the source gives one. Lets a genuine later-day 23:59 finish be told apart from the same-day end-of-day sentinel (F3). */
  endDate?: string | null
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
const proudKey = (userId: string) => `${ITINERARY_KEY_PREFIX}:user:${userId}:proud`

/** True once this account's itinerary has completed a server round-trip on this device. */
export function itineraryAccountSynced(userId: string | null | undefined): boolean {
  if (!userId) return false
  try { return localStorage.getItem(syncedKey(userId)) === '1' } catch { return false }
}

interface ItineraryMeta { lastSyncAt: number; tombstones: Record<string, number>; lifted: string[] }

function readMeta(userId: string): ItineraryMeta {
  try {
    const meta = JSON.parse(localStorage.getItem(metaKey(userId)) ?? 'null') as Partial<ItineraryMeta> | null
    return {
      lastSyncAt: typeof meta?.lastSyncAt === 'number' ? meta.lastSyncAt : 0,
      tombstones: cleanTombstones(meta?.tombstones),
      lifted: Array.isArray(meta?.lifted) ? meta.lifted.filter((id): id is string => typeof id === 'string').slice(0, 200) : [],
    }
  } catch { return { lastSyncAt: 0, tombstones: {}, lifted: [] } }
}

function writeMeta(userId: string, meta: ItineraryMeta) {
  try { localStorage.setItem(metaKey(userId), JSON.stringify(meta)) } catch {}
}

/**
 * The synced flag — and with it every "on your account" line in the
 * UI — is set only when the account demonstrably holds this device's
 * list: either the read-back matched it exactly, or the write-back
 * just succeeded. A read alone never sets it.
 */
function markSynced(userId: string, remoteUpdatedAt: number | null) {
  const meta = readMeta(userId)
  writeMeta(userId, { ...meta, lastSyncAt: remoteUpdatedAt ?? Date.now() })
  try { localStorage.setItem(syncedKey(userId), '1') } catch {}
  window.dispatchEvent(new Event(EVT))
  maybeProudToast(userId)
}

/* The R-40 proud moment, once per account on this device: the first
   add made while account storage is live says so, immediately. If the
   add came before storage was live (table not landed, offline), the
   first successful push afterwards says it instead. */
let armedProudUser: string | null = null

function proudShown(userId: string): boolean {
  try { return localStorage.getItem(proudKey(userId)) === '1' } catch { return false }
}

function maybeProudToast(userId: string) {
  if (armedProudUser !== userId || proudShown(userId)) return
  armedProudUser = null
  try { localStorage.setItem(proudKey(userId), '1') } catch {}
  toast.success('Saved to your account — it’ll be here on every device.')
}

function proudToastNow(userId: string) {
  if (proudShown(userId)) return
  try { localStorage.setItem(proudKey(userId), '1') } catch {}
  toast.success('Saved to your account — it’ll be here on every device.')
}

/** Record removals so a later union merge cannot resurrect them. */
function recordTombstones(userId: string, ids: string[]) {
  if (!ids.length) return
  const meta = readMeta(userId)
  const now = Date.now()
  const tombstones = { ...meta.tombstones }
  for (const id of ids) tombstones[id] = now
  writeMeta(userId, { ...meta, tombstones, lifted: meta.lifted.filter((liftedId) => !ids.includes(liftedId)) })
}

/**
 * A re-add lifts the stop's tombstone — locally at once, and on the
 * account at the next write (the id travels in the PUT's `lifted`
 * list and the route deletes the stored marker). Without the lift,
 * survival would depend on the removing and re-adding devices'
 * clocks agreeing, which they cannot be relied on to do.
 */
function liftTombstone(userId: string, id: string) {
  const meta = readMeta(userId)
  const tombstones = { ...meta.tombstones }
  delete tombstones[id]
  const lifted = meta.lifted.includes(id) ? meta.lifted : [...meta.lifted, id]
  writeMeta(userId, { ...meta, tombstones, lifted })
}

let pushTimer: ReturnType<typeof setTimeout> | null = null
let pushInFlight: Promise<void> | null = null

function schedulePush(userId: string) {
  if (pushTimer) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    pushTimer = null
    pushInFlight = pushItinerary(userId).finally(() => { pushInFlight = null })
    void pushInFlight
  }, 600)
}

/**
 * Land whatever is pending for the signed-in account, now. Called by
 * the sign-out helper BEFORE the session is torn down — afterwards
 * the account write would be refused (401/409) and the stops would
 * wait for the next sign-in on this device.
 */
export async function flushItinerarySync(): Promise<void> {
  // Await any in-flight push first — then re-check the timer: a
  // change made while that push was running arms a fresh one, and it
  // has to land before sign-out too.
  if (pushInFlight) await pushInFlight
  if (!pushTimer || !boundUser) return
  clearTimeout(pushTimer)
  pushTimer = null
  await pushItinerary(boundUser)
}

/**
 * Last-resort flush as the page goes away: a direct keepalive PUT of
 * this device's list (no read first — there is no time, and the next
 * reconcile on any device merges properly). The session cookie is
 * still valid at pagehide, unlike after a sign-out completes.
 */
function flushOnPageHide() {
  if (!pushTimer || !boundUser) return
  clearTimeout(pushTimer)
  pushTimer = null
  const userId = boundUser
  const key = itineraryStorageKey(userId)
  const meta = readMeta(userId)
  let label: string | null = null
  try { label = localStorage.getItem(`${key}:label`) } catch {}
  void putRemote(userId, prunePast(readKey(key)), label, meta.tombstones, meta.lifted)
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', flushOnPageHide)
}

interface RemoteItinerary { items: ItineraryItem[]; label: string | null; updatedAt: number | null; tombstones: Record<string, number> }

async function fetchRemote(userId: string): Promise<RemoteItinerary | null> {
  const loaded = await readJson<{ available?: boolean; items?: unknown; label?: string | null; updatedAt?: number | null; tombstones?: unknown }>(
    `/api/me/itinerary?owner=${encodeURIComponent(userId)}`,
  )
  if (!loaded.ok || loaded.data?.available === false) return null
  return {
    items: cleanItineraryItems(loaded.data.items) as ItineraryItem[],
    label: loaded.data.label ?? null,
    updatedAt: typeof loaded.data.updatedAt === 'number' ? loaded.data.updatedAt : null,
    tombstones: cleanTombstones(loaded.data.tombstones),
  }
}

/** Stops from days already gone are never shown; they leave the stored list at sync so it cannot grow without bound. */
function prunePast(list: ItineraryItem[]): ItineraryItem[] {
  const d = new Date()
  d.setDate(d.getDate() - 2)
  const cutoff = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return list.filter((item) => !item.date || item.date >= cutoff)
}

async function putRemote(userId: string, items: ItineraryItem[], label: string | null, tombstones: Record<string, number>, lifted: string[]): Promise<number | null> {
  try {
    const res = await fetch('/api/me/itinerary', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({ ownerId: userId, items, label, tombstones, lifted }),
    })
    if (!res.ok) return null
    const payload = (await res.json().catch(() => null)) as { updatedAt?: number } | null
    return typeof payload?.updatedAt === 'number' ? payload.updatedAt : Date.now()
  } catch {
    return null
  }
}

/**
 * The one reconcile path, used at bind and after every change:
 * read the account copy, union-merge it with this device's (with
 * tombstones, so removals survive), write the merge back locally,
 * and PUT it when the account is behind. Only a completed reconcile
 * marks the account synced. Writes to another account's key are
 * impossible here — every key is derived from the userId argument,
 * and the route's owner guard refuses a mismatched session.
 */
async function reconcileItinerary(userId: string): Promise<void> {
  const remote = await fetchRemote(userId)
  if (!remote) return
  const key = itineraryStorageKey(userId)
  const meta = readMeta(userId)
  const tombstones = mergeTombstones(meta.tombstones, remote.tombstones)
  const remoteNewer = (remote.updatedAt ?? 0) > meta.lastSyncAt
  const merged = prunePast(mergeItineraryItems(readKey(key), remote.items, { remoteNewer, tombstones }))
  writeKey(key, merged)
  let localLabel: string | null = null
  try {
    localLabel = localStorage.getItem(`${key}:label`)
    if (remoteNewer && remote.label && remote.label !== localLabel) {
      localStorage.setItem(`${key}:label`, remote.label)
      localLabel = remote.label
    }
  } catch {}
  writeMeta(userId, { lastSyncAt: meta.lastSyncAt, tombstones, lifted: meta.lifted })
  const remoteVisible = remote.items.filter((item) => !isTombstoned(item, tombstones))
  const behind = !sameItineraryItems(merged, remoteVisible)
    || localLabel !== remote.label
    || !sameTombstones(tombstones, remote.tombstones)
    || meta.lifted.length > 0
  if (!behind) {
    // The account already reflects every lift: the queue is done.
    if (meta.lifted.length) writeMeta(userId, { ...readMeta(userId), lifted: [] })
    markSynced(userId, remote.updatedAt)
    return
  }
  const storedAt = await putRemote(userId, merged, localLabel, tombstones, meta.lifted)
  if (storedAt != null) {
    writeMeta(userId, { ...readMeta(userId), lifted: [] })
    markSynced(userId, storedAt)
  }
}

/** Push after a local change: a full reconcile, so a write from this device merges with the account copy instead of overwriting it. */
async function pushItinerary(userId: string): Promise<void> {
  await reconcileItinerary(userId)
}

export async function syncItineraryWithAccount(userId: string): Promise<void> {
  await reconcileItinerary(userId)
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
  // No flush here: by the time a sign-out reaches this bind, the
  // session cookie is already gone and an account write would be
  // refused. Pending pushes are landed BEFORE teardown instead —
  // flushItinerarySync from the sign-out helper, and flushOnPageHide
  // when the page goes away.
  if (armedProudUser && armedProudUser !== userId) armedProudUser = null
  boundUser = userId
  try { localStorage.removeItem(LEGACY_ITINERARY_KEY) } catch {}
  if (!userId) {
    window.dispatchEvent(new Event(EVT))
    return
  }
  // Every consumer re-reads on this event; without it, a signed-in
  // visitor whose guest bucket is empty (and whose account sync has
  // not landed a write) keeps the guest state — the page would tell
  // them to sign in while they are signed in.
  window.dispatchEvent(new Event(EVT))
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

/** Minutes of a clock string, parsed the way minutesOf in lib/listing-window
 *  parses it: a "HH:MM" prefix, hour at most 23, minute at most 59 — so
 *  "24:00" is not a clock, and "23:59:00" reads as minute 1439. */
const clockMin = (t: string | null | undefined): number | null => {
  const m = t?.trim().match(/^(\d{1,2}):(\d{2})/)
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

/** Whole days from the stop's date to its end date, or 0 when there is no later end date. */
const endSpanDays = (item: Pick<ItineraryItem, 'date' | 'endDate'>): number => {
  const from = item.date?.slice(0, 10) ?? ''
  const to = item.endDate?.slice(0, 10) ?? ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to <= from) return 0
  const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000)
  return Number.isFinite(span) && span > 0 ? span : 0
}

/**
 * The end time a surface may print for a stop, or null when the source
 * published none (H6). This helper and resolveSchedule /
 * hasPublishedEndTime in lib/listing-window must agree on every shape:
 * a missing or malformed end is unpublished; a same-day 23:59 end is
 * the end-of-day sentinel platforms stamp on listings that state no
 * finish (tested by minute — 1439 — so "23:59:00" is the sentinel too,
 * and "24:00" is not a clock at all); and an end that is not after its
 * start is a bogus end, unpublished — unless it is a genuine overnight
 * finish in the window resolveSchedule accepts (an evening start
 * running to 08:00 or earlier, or an end exactly one minute before the
 * start). A later end date changes the reading exactly as it does
 * there: a 23:59 finish on a later day is a real closing time and
 * stays published (F3), while a backwards clock over a span of more
 * than one day is bogus. Neither an unpublished end may drive a
 * printed duration or a plan finish.
 */
export function publishedEndTime(item: Pick<ItineraryItem, 'time' | 'endTime'> & Partial<Pick<ItineraryItem, 'date' | 'endDate'>>): string | null {
  const end = item.endTime?.trim() ? item.endTime.trim() : null
  if (!end) return null
  const endMin = clockMin(end)
  if (endMin === null) return null
  const start = clockMin(item.time)
  const span = endSpanDays(item)
  if (span > 0) {
    // A later-day finish: published, except a clock that runs backwards
    // over a multi-day span, which resolveSchedule calls bogus too.
    // The exceptions evaluate in resolveSchedule's order — a backwards
    // clock that lands in the next-morning window, or one minute before
    // the start, is a genuine overnight finish even over a span > 1 day
    // (R2-F1), so the span>1 bogus rule applies only after them.
    if (start !== null && endMin <= start && span > 1) {
      const intoNextMorning = start >= 10 * 60 && endMin <= 8 * 60
      const almostDay = endMin === start - 1
      if (!intoNextMorning && !almostDay) return null
    }
    return end
  }
  if (endMin === 1439) return null
  if (start !== null && endMin <= start) {
    const intoNextMorning = start >= 10 * 60 && endMin <= 8 * 60
    const almostDay = endMin === start - 1
    if (!intoNextMorning && !almostDay) return null
  }
  return end
}

/** End minute of a stop FOR CLASH DETECTION ONLY; an end time earlier than the start means it runs past midnight.
 *  A stop with no end is assumed to occupy two hours so overlapping stops still warn — that
 *  estimate is internal arithmetic for the clash warning and is never printed as a duration or finish. */
const clashEndMin = (s: number, end: string | null) => {
  const e = toMin(end)
  if (e === null) return s + 120
  return e <= s ? e + 1440 : e
}

/** Latest PUBLISHED finish across stops as "HH:MM" (past-midnight ends wrap to clock time), or null when
 *  no stop has a published end. Stops whose end was never published (missing, or the 23:59 sentinel)
 *  are excluded — a finish is never synthesised for them (H6). A stop with only an end counts at that end. */
export function itineraryFinish(items: Array<Pick<ItineraryItem, 'time' | 'endTime'> & Partial<Pick<ItineraryItem, 'date' | 'endDate'>>>): string | null {
  let latest: number | null = null
  for (const item of items) {
    const published = publishedEndTime(item)
    if (published === null) continue
    const start = clockMin(item.time)
    const e = clockMin(published)
    if (e === null) continue
    const span = endSpanDays(item)
    const end = span > 0 ? e + span * 1440 : start !== null && e <= start ? e + 1440 : e
    if (latest === null || end > latest) latest = end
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
  const ae = clashEndMin(as, a.endTime), be = clashEndMin(bs, b.endTime)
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
  // False until the first sync below has landed: `items` starts as an
  // empty array, so consumers that must not act on a phantom empty
  // state (e.g. the seen-once planning explainer) gate on `loaded`.
  const [loaded, setLoaded] = useState(false)
  useEffect(() => {
    // Stops on days before today are never shown
    const sync = () => setItems(read().filter((i) => !i.date || !isPastEvent(i)))
    sync()
    setLoaded(true)
    window.addEventListener(EVT, sync)
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener(EVT, sync); window.removeEventListener('storage', sync) }
  }, [])

  const has = useCallback((id: string) => items.some((i) => i.id === id), [items])
  const add = useCallback((item: Omit<ItineraryItem, 'addedAt'>, surface?: string) => {
    const list = read()
    if (list.some((i) => i.id === item.id)) return
    // The proud moment (R-40), once per account: if account storage
    // is already live for this account, the first add says so on the
    // spot; if it isn't live yet, the first successful push after
    // this add says it (armedProudUser, fired from markSynced).
    if (boundUser) {
      liftTombstone(boundUser, item.id)
      if (itineraryAccountSynced(boundUser)) proudToastNow(boundUser)
      else armedProudUser = boundUser
    }
    write([...list, { ...item, addedAt: Date.now() }])
    if (item.kind === 'event') {
      fetch(`/api/events/${encodeURIComponent(item.id)}/signal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'ITINERARY', ...(surface ? { surface } : {}) }), keepalive: true })
        .catch((err) => console.error('Itinerary count failed:', err))
    }
  }, [])
  const remove = useCallback((id: string) => {
    if (boundUser) recordTombstones(boundUser, [id])
    write(read().filter((i) => i.id !== id))
  }, [])
  const update = useCallback((id: string, patch: Partial<ItineraryItem>) => write(read().map((i) => (i.id === id ? { ...i, ...patch } : i))), [])
  const clear = useCallback(() => {
    if (boundUser) recordTombstones(boundUser, read().map((i) => i.id))
    write([])
  }, [])

  return { items, has, add, remove, update, clear, loaded }
}

/** Builds an itinerary entry from an event as returned by the APIs. */
export function eventToItem(ev: { id: string; title: string; date: string; endDate?: string | Date | null; time?: string | null; endTime?: string | null; venueName?: string | null; venueAddress?: string | null; suburb?: string | null; city?: string | null; href?: string | null; latitude?: number | null; longitude?: number | null; lat?: number | null; lng?: number | null; imageUrl?: string | null }): Omit<ItineraryItem, 'addedAt'> {
  const lat = ev.lat ?? ev.latitude ?? null, lng = ev.lng ?? ev.longitude ?? null
  const place = [ev.venueName, ev.venueAddress, ev.suburb && !suburbIsVenueName(ev.suburb, ev.venueName) ? ev.suburb : null].filter(Boolean).join(', ') || null
  const endDate = ev.endDate ? String(ev.endDate).slice(0, 10) : null
  return {
    id: ev.id, kind: 'event', title: ev.title, date: String(ev.date).slice(0, 10), ...(endDate ? { endDate } : {}), time: ev.time ?? null, endTime: ev.endTime ?? null,
    venueName: ev.venueName ?? null, suburb: ev.suburb ?? null, note: null, ...(ev.href ? { href: ev.href } : {}),
    place, city: ev.city ?? null, ...(lat != null && lng != null ? { lat, lng } : {}),
    ...(ev.imageUrl?.trim() ? { imageUrl: ev.imageUrl.trim() } : {}),
  }
}
