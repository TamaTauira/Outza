'use client'

import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { isBoardPage, isListPage, shouldFinishPreserve, shouldFinishRestore } from '@/lib/scroll-restore'

// Remembers where people were on a page (and what they had open) so Back
// lands them on the same spot, even when the list renders in afterwards.

const POS_PREFIX = 'outza-scroll:'
const STATE_PREFIX = 'outza-ui:'
const PREV_PREFIX = 'outza-prev:'
const LIST_KEY = 'outza-last-list'
const DEPTH_PREFIX = 'outza-list-depth:'

function initialNavIsHistory() {
  if (typeof window === 'undefined') return false
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    return !!nav && (nav.type === 'back_forward' || nav.type === 'reload')
  } catch { return false }
}

let historyNav = initialNavIsHistory()
let installed = false
let restoring = false
let cancelRestore: (() => void) | null = null
let pendingReturn = false
let pendingTarget: number | null = null
let pendingKey: string | null = null
let suppressSave = false
const holds = new Set<string>()

export interface SoftNavigation {
  /** pathname + search of the page landed on. */
  key: string
  /**
   * True for a history traversal (Back/Forward) and for an in-app return
   * (returnToEvents/returnToPage), where remembered state owns the page.
   * False for a fresh navigation, whose URL is the newest explicit intent.
   */
  history: boolean
}
const navListeners = new Set<(nav: SoftNavigation) => void>()

/**
 * Subscribe to within-document navigations — link taps, router pushes,
 * page-changing replaces, Back/Forward — as the history patches in
 * installScrollMemory observe them. Returns the unsubscribe function.
 * Listeners run synchronously inside the navigation, so a subscriber
 * reads the landed page's URL from window.location as usual.
 */
export function onSoftNavigate(cb: (nav: SoftNavigation) => void): () => void {
  navListeners.add(cb)
  return () => { navListeners.delete(cb) }
}

function emitNav(history: boolean) {
  if (!navListeners.size) return
  const nav: SoftNavigation = { key: pageKey(), history }
  for (const cb of [...navListeners]) { try { cb(nav) } catch {} }
}

const pageKey = () => window.location.pathname + window.location.search

function readPos(key: string): number | null {
  try {
    const v = sessionStorage.getItem(POS_PREFIX + key)
    return v === null ? null : Number(v)
  } catch { return null }
}
function writePos(key: string, y: number) {
  try {
    sessionStorage.setItem(POS_PREFIX + key, String(Math.round(y)))
    if (isListPage(key)) sessionStorage.setItem(LIST_KEY, key)
  } catch {}
}

export function readListDepth(key = typeof window === 'undefined' ? '' : pageKey()): number {
  try {
    const v = Number(sessionStorage.getItem(DEPTH_PREFIX + key))
    return Number.isFinite(v) && v > 1 ? Math.floor(v) : 1
  } catch { return 1 }
}
export function writeListDepth(depth: number, key = pageKey()) {
  try { sessionStorage.setItem(DEPTH_PREFIX + key, String(Math.max(1, Math.floor(depth)))) } catch {}
}

/**
 * Pause settling until a list (or the rails above it) has rendered.
 * Releasing the last hold retries a restore that timed out while the page was still short.
 */
export function holdScrollRestore(id: string) {
  holds.add(id)
  let released = false
  return () => {
    if (released) return
    released = true
    holds.delete(id)
    if (holds.size === 0 && pendingTarget != null && pendingKey === pageKey() && !restoring) restoreTo(pendingTarget)
  }
}

function scrollingElement() {
  return (document.scrollingElement as HTMLElement | null) ?? document.documentElement
}

function readY() {
  const el = scrollingElement()
  return Math.max(window.scrollY || 0, el.scrollTop || 0, document.body?.scrollTop || 0)
}

/** Window, documentElement and body. iOS Safari honours different ones after a back swipe. */
function writeY(y: number) {
  const el = scrollingElement()
  try { window.scrollTo(0, y) } catch {}
  el.scrollTop = y
  if (document.body && document.body !== el) document.body.scrollTop = y
}

/**
 * In-app back. If this page was opened from a list (board, local, saved, itinerary, a city
 * landing), this is a real Back so that list's scroll position returns. Otherwise open the
 * last events board we were on — only a board, and only its path: the last list a tab
 * scrolled can be /saved or /map with hours-old parameters, and neither is where a
 * "Back to events" link should land.
 */
export function returnToEvents(router: { back: () => void; push: (href: string, opts?: { scroll?: boolean }) => void }) {
  let prev: string | null = null
  let target = '/'
  try {
    prev = sessionStorage.getItem(PREV_PREFIX + pageKey())
    const lastList = sessionStorage.getItem(LIST_KEY)
    if (lastList && isBoardPage(lastList)) target = (lastList.split('?')[0] || '/').replace(/\/$/, '') || '/'
  } catch {}
  if (prev && isListPage(prev) && window.history.length > 1) {
    router.back()
    return
  }
  pendingReturn = true
  router.push(target, { scroll: false })
}

/** In-app back to a specific list, for example Local from a listing. */
export function returnToPage(router: { back: () => void; push: (href: string, opts?: { scroll?: boolean }) => void }, href: string) {
  let prev: string | null = null
  try { prev = sessionStorage.getItem(PREV_PREFIX + pageKey()) } catch {}
  const path = href.split('?')[0]
  const prevPath = (prev ?? '').split('?')[0]
  if (prev && window.history.length > 1 && (prev === href || prevPath === path)) {
    router.back()
    return
  }
  pendingReturn = true
  router.push(href, { scroll: false })
}

export function isHistoryNav() { return historyNav }

function fontsReady() {
  try { return !document.fonts || document.fonts.status === 'loaded' } catch { return true }
}

function restoreTo(target: number) {
  cancelRestore?.()
  cancelPreserve?.()
  if (!target || target < 1) { pendingTarget = null; pendingKey = null; return }
  // A restore belongs to the page it was started for. Without the key, a
  // board restore cancelled by a tab swap could be re-armed by a hold
  // release on the next page and pin that page at the board's position —
  // the /saved opens-at-the-bottom bug (E2E-29) through the back door.
  const key = pageKey()
  pendingTarget = target
  pendingKey = key
  restoring = true
  const started = performance.now()
  let lastHeight = 0
  let heightChangedAt = started
  let reachedAt = 0
  let frame = 0
  const stop = (commit: boolean) => {
    if (!restoring && commit) return
    restoring = false
    // The scroll event from scrollTo can land after this frame. Don't let it
    // replace a good saved position with the clamped one from a short page.
    suppressSave = true
    window.setTimeout(() => { suppressSave = false }, 200)
    cancelAnimationFrame(frame)
    window.removeEventListener('wheel', onUser, true)
    window.removeEventListener('touchmove', onUser, true)
    cancelRestore = null
    if (commit) {
      pendingTarget = null
      pendingKey = null
      writePos(key, readY())
    }
  }
  // A back swipe fires touchstart on the page it lands on. Only a real drag or wheel takes over.
  // Ignore those for a moment so the gesture that triggered Back does not cancel the restore.
  const onUser = () => { if (performance.now() - started < 450) return; stop(true) }
  cancelRestore = () => stop(false)
  window.addEventListener('wheel', onUser, { capture: true, passive: true })
  window.addEventListener('touchmove', onUser, { capture: true, passive: true })
  const tick = () => {
    if (!restoring) return
    if (pageKey() !== key) { stop(false); return }
    const now = performance.now()
    const height = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0)
    if (height !== lastHeight) { lastHeight = height; heightChangedAt = now }
    const max = Math.max(0, height - window.innerHeight)
    const y = Math.min(target, max)
    if (Math.abs(readY() - y) > 1) writeY(y)
    if (max >= target - 1 && !reachedAt) reachedAt = now
    if (max < target - 1) reachedAt = 0
    const verdict = shouldFinishRestore({
      target,
      maxScroll: max,
      sinceHeightChange: now - heightChangedAt,
      sinceReached: reachedAt ? now - reachedAt : 0,
      holds: holds.size,
      elapsed: now - started,
      fontsReady: fontsReady(),
    })
    if (verdict === 'done') return stop(true)
    if (verdict === 'timeout') return stop(false)
    frame = requestAnimationFrame(tick)
  }
  frame = requestAnimationFrame(tick)
}

let cancelPreserve: (() => void) | null = null

/**
 * Keep the reader at `target` while an in-page commit re-lays out the
 * page under them — a filter Apply that swaps the feed for skeletons
 * and back (Local's refetch) or re-filters it in place (Discover).
 * Native scroll anchoring loses the position whenever the anchored
 * rows are replaced, so this pins it frame by frame until the layout
 * settles, with the restore loop's discipline: the reader's own
 * wheel, touch or scroll key takes over at once, a navigation (the
 * page key changing) ends it, and if the settled page no longer
 * reaches the position, the fallback element's top is the landing
 * instead of the clamped foot of a shorter page.
 */
let preserveGen = 0

export function preserveScrollThroughCommit(target: number, fallbackTop?: () => HTMLElement | null) {
  cancelPreserve?.()
  if (typeof window === 'undefined' || !target || target < 1) return
  // An in-page commit supersedes any navigation restore still settling:
  // the reader is here, acting on this page. A restore that timed out
  // or was cancelled leaves its target armed for the next hold release
  // to re-arm; the commit supersedes that too.
  cancelRestore?.()
  pendingTarget = null
  pendingKey = null
  const key = pageKey()
  const started = performance.now()
  // The pin's own writes (and the clamped positions the collapsing page
  // passes through) must not be saved as the reader's position: hold
  // the scroll listener's saves off until the loop ends, as restoreTo
  // does, and for a beat after.
  const gen = ++preserveGen
  suppressSave = true
  let lastHeight = 0
  let heightChangedAt = started
  let reachedAt = 0
  let frame = 0
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    cancelAnimationFrame(frame)
    window.removeEventListener('wheel', onUser, true)
    window.removeEventListener('touchmove', onUser, true)
    window.removeEventListener('keydown', onKey, true)
    if (cancelPreserve === stop) cancelPreserve = null
    // Record where the commit leaves the reader under this page's key:
    // the pin held the scroll listener's saves off throughout, so
    // without this a Back return to the just-applied URL would find
    // no saved position and start at the top. (A fallback landing in
    // the caller re-records over this with its own position.)
    if (pageKey() === key) writePos(key, readY())
    window.setTimeout(() => { if (preserveGen === gen) suppressSave = false }, 200)
  }
  // The tap that committed is already over; only a fresh gesture or a
  // scroll key counts as the reader taking over.
  const onUser = () => { if (performance.now() - started < 200) return; stop() }
  const onKey = (e: KeyboardEvent) => {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key)) onUser()
  }
  cancelPreserve = stop
  window.addEventListener('wheel', onUser, { capture: true, passive: true })
  window.addEventListener('touchmove', onUser, { capture: true, passive: true })
  window.addEventListener('keydown', onKey, true)
  const tick = () => {
    if (stopped) return
    if (pageKey() !== key) return stop()
    const now = performance.now()
    const height = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0)
    if (height !== lastHeight) { lastHeight = height; heightChangedAt = now }
    const max = Math.max(0, height - window.innerHeight)
    const y = Math.min(target, max)
    if (Math.abs(readY() - y) > 1) writeY(y)
    if (max >= target - 1) { if (!reachedAt) reachedAt = now } else reachedAt = 0
    const verdict = shouldFinishPreserve({
      target,
      maxScroll: max,
      sinceHeightChange: now - heightChangedAt,
      sinceReached: reachedAt ? now - reachedAt : 0,
      holds: holds.size,
      elapsed: now - started,
    })
    if (verdict === 'wait') { frame = requestAnimationFrame(tick); return }
    stop()
    if (verdict === 'fallback') {
      const el = fallbackTop?.()
      if (el) el.scrollIntoView({ block: 'start' })
      writePos(pageKey(), readY())
    }
  }
  frame = requestAnimationFrame(tick)
}

export function installScrollMemory() {
  if (installed || typeof window === 'undefined') return
  installed = true
  try { window.history.scrollRestoration = 'manual' } catch {}

  // A fresh document load (typed URL, bookmark, a link from another app or
  // an email) starts a new journey in this tab. `prev` entries recorded by
  // an earlier document describe a history this page may not even have —
  // the entry behind it can be another site entirely, and trusting the
  // stale record would send Back off the site. Within-document records
  // are the only trustworthy ones, so a navigate-type load drops them.
  // Reloads and back/forward loads keep them: the history behind those
  // really is the journey that recorded them.
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    if (nav && nav.type === 'navigate') {
      const stale: string[] = []
      for (let i = 0; i < sessionStorage.length; i++) {
        const k = sessionStorage.key(i)
        if (k && k.startsWith(PREV_PREFIX)) stale.push(k)
      }
      for (const k of stale) sessionStorage.removeItem(k)
    }
  } catch {}

  const restoreHere = () => {
    const y = readPos(pageKey())
    if (y !== null && !window.location.hash) restoreTo(y)
  }

  if (historyNav) restoreHere()
  if (isListPage(pageKey())) { try { sessionStorage.setItem(LIST_KEY, pageKey()) } catch {} }

  const origPush = window.history.pushState
  window.history.pushState = function (...args: Parameters<History['pushState']>) {
    cancelRestore?.()
    const from = pageKey()
    const result = origPush.apply(this, args)
    const to = pageKey()
    if (to !== from) {
      try { sessionStorage.setItem(PREV_PREFIX + to, from) } catch {}
    }
    if (pendingReturn) {
      pendingReturn = false
      historyNav = true
      const y = readPos(to)
      if (y !== null && !window.location.hash) restoreTo(y)
    } else {
      historyNav = false
      // A fresh navigation inherits nothing armed: a restore that timed out
      // on this page earlier in the visit must not re-arm when the user
      // later returns to the same URL fresh.
      if (to !== from) { pendingTarget = null; pendingKey = null }
    }
    if (to !== from) emitNav(historyNav)
    return result
  }

  window.addEventListener('popstate', () => {
    // A traversal means any armed return's push never landed (it is
    // consumed synchronously by the pushState patch when it does).
    pendingReturn = false
    historyNav = true
    const y = readPos(pageKey())
    cancelRestore?.()
    if (y !== null && !window.location.hash) restoreTo(y)
    // No remembered position for this page: a traversal should still start
    // at the top rather than inherit whatever offset the previous page
    // left clamped against this one's height (E2E-29, Back variant).
    else if (!window.location.hash) writeY(0)
    emitNav(true)
  })

  // A replace that changes the page (the legacy ?view= links forward this
  // way) is a fresh navigation, not a history return: the pushState patch
  // never sees it, so without this the history flag keeps whatever the
  // document load set and a following mount can skip its fresh-nav reset.
  const origReplace = window.history.replaceState
  window.history.replaceState = function (...args: Parameters<History['replaceState']>) {
    const from = pageKey()
    const result = origReplace.apply(this, args)
    const to = pageKey()
    if (to.split('?')[0] !== from.split('?')[0]) {
      cancelRestore?.()
      try { sessionStorage.setItem(PREV_PREFIX + to, from) } catch {}
      if (!pendingReturn) { pendingTarget = null; pendingKey = null; historyNav = false }
      emitNav(historyNav)
    } else if (to !== from) {
      // A replace that only corrects the query (the /search city
      // inheritance does this) is still an arrival worth reporting. It
      // keeps the standing history flag rather than claiming to be
      // fresh: a replace issued in the wake of a traversal must not
      // masquerade as a fresh navigation.
      emitNav(historyNav)
    }
    return result
  }

  // iOS Safari can restore a page from the back-forward cache without a fresh popstate,
  // and the collapsing browser chrome can drop the scroll offset a moment later.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted && !historyNav) return
    historyNav = true
    restoreHere()
  })
  window.visualViewport?.addEventListener('resize', () => {
    if (!restoring || pendingTarget == null || pendingKey !== pageKey()) return
    writeY(Math.min(pendingTarget, Math.max(0, scrollingElement().scrollHeight - window.innerHeight)))
  })

  let queued = false
  window.addEventListener('scroll', () => {
    if (restoring || suppressSave || queued) return
    queued = true
    const key = pageKey()
    requestAnimationFrame(() => {
      queued = false
      if (!restoring && key === pageKey()) writePos(key, readY())
    })
  }, { passive: true })
}

export function useBackState<T>(key: string, initial: T): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(initial)
  // 'init' skips the write that would replace a saved value with the default
  // before the restored value has been committed.
  const phase = useRef<'init' | 'live'>('init')
  useEffect(() => {
    if (isHistoryNav()) {
      try {
        const raw = sessionStorage.getItem(STATE_PREFIX + key)
        if (raw !== null) setValue(JSON.parse(raw) as T)
      } catch {}
    }
    phase.current = 'live'
  }, [key])
  useEffect(() => {
    if (phase.current !== 'live') return
    try { sessionStorage.setItem(STATE_PREFIX + key, JSON.stringify(value)) } catch {}
  }, [key, value])
  return [value, setValue]
}
