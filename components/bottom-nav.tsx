'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { Bookmark, House, Sparkles, User, Users } from 'lucide-react'
import { CalendarPlusIcon } from '@/components/calendar-plus-icon'
import { PeepIcon } from '@/components/peep-icon'
import { usePathname } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { AskSheet } from '@/components/ask-sheet'
import { DecorativeGlow } from '@/components/decorative-glow'
import { MenuSheet } from '@/components/menu-sheet'
import { isMarketingPath, navShouldHide, shouldPopSaved } from '@/lib/bottom-nav'
import { readCity, readUserCity, resolveBoardCity } from '@/lib/city-pref'
import { readSharedSearch } from '@/lib/shared-search'
import { useBottomInsetPublisher } from '@/components/use-bottom-inset-publisher'
import type { SearchHints } from '@/lib/search-hints'
import { navItem } from '@/lib/nav'
import './bottom-nav.css'

const LEFT = [
  { key: 'board', label: navItem('board').label, href: '/', Icon: PeepIcon },
  { key: 'local', label: navItem('local').label, href: '/local', Icon: House },
  { key: 'together', label: navItem('together').label, href: '/together', Icon: Users },
] as const

const RIGHT = [
  { key: 'itinerary', label: navItem('itinerary').label, href: '/itinerary', Icon: CalendarPlusIcon },
  { key: 'saved', label: navItem('saved').label, href: '/saved', Icon: Bookmark },
] as const

type TabKey = (typeof LEFT)[number]['key'] | (typeof RIGHT)[number]['key']

function tabCurrent(key: TabKey, pathname: string | null) {
  // The map is a mode of Discover now and has no tab of its own: on '/'
  // Explore is current in every Discover mode, map included.
  // The marketing routes wear this nav but are no consumer section:
  // no tab claims current there (audit v3 B11 red note 1).
  if (isMarketingPath(pathname)) return false
  if (pathname?.startsWith('/account')) return false
  if (key === 'local') return pathname?.startsWith('/local') ?? false
  if (key === 'together') return pathname?.startsWith('/together') ?? false
  if (key === 'itinerary') return pathname?.startsWith('/itinerary') ?? false
  if (pathname?.startsWith('/local') || pathname?.startsWith('/together') || pathname?.startsWith('/itinerary')) return false
  if (key === 'saved') return pathname === '/saved'
  if (pathname === '/saved') return false
  return key === 'board'
}

function buzz() {
  try {
    navigator.vibrate?.(10)
  } catch { /* unsupported */ }
}

function bounceIcon(target: EventTarget | null) {
  const icon = target instanceof Element ? target.querySelector('.vp-bottom-ico, .vp-ask-face') : null
  if (!(icon instanceof HTMLElement)) return
  icon.classList.remove('is-tapped')
  void icon.offsetWidth
  icon.classList.add('is-tapped')
}

function fieldFocused() {
  const el = document.activeElement
  if (!(el instanceof HTMLElement)) return false
  if (el.closest('.vp-bottom-nav, .vp-ask-sheet, .vp-menu-sheet, [role="dialog"]')) return true
  if (document.documentElement.classList.contains('vp-ask-open') || document.documentElement.classList.contains('vp-menu-open')) return true
  const tag = el.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
}

function sydneyToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
}

/**
 * The city Ask searches: the one the board is showing, resolved from the
 * same stored inputs the board itself resolves from (lib/city-pref) —
 * never scraped from the DOM. This used to read a native
 * select[aria-label="Choose a city"], but the picker is a button listbox
 * (a native select cannot show its two-line entries), so the scrape found
 * nothing on any page and every open fell back to Sydney while the board
 * showed the person's actual city. The account home city is the one
 * input not readable synchronously; it can only matter for a signed-in
 * person with no pick stored anywhere, and the board's own resolution
 * writes its result into their store when it lands — the same trade the
 * board's hero search already makes (resolveSearchCity in home-client).
 * An '' result is All of Australia, a real pick: the search API treats
 * it as no city filter, so Ask searches everywhere the board does.
 */
function pageCity(userId: string | null) {
  return resolveBoardCity({
    urlCity: new URLSearchParams(window.location.search).get('city'),
    userCity: userId ? readUserCity(userId) : null,
    homeCity: null,
    guestCity: readCity(),
    signedIn: !!userId,
  })
}

/** Fixed destination bar. Hidden from desktop and tablet landscape in CSS. */
export function BottomNav({ savedCount, ready = true }: { savedCount: number; ready?: boolean }) {
  const pathname = usePathname()
  const navRef = useRef<HTMLElement>(null)
  const [askOpen, setAskOpen] = useState(false)
  const [askRequest, setAskRequest] = useState<{ id: number; text: string; hints?: SearchHints; fillOnly?: boolean } | null>(null)
  const askButton = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [askCity, setAskCity] = useState('Sydney')
  const [askToday, setAskToday] = useState('')
  const { data: session, status } = useSession()
  const user = session?.user
  const signedIn = status === 'authenticated' && !!user
  const userId = status === 'authenticated' ? session?.user?.id ?? null : null
  // The Ask open handlers below include mount and event effects that
  // outlive any single render, so they read the current user id through
  // a ref, synced on every session change.
  const userIdRef = useRef<string | null>(null)
  useEffect(() => { userIdRef.current = userId }, [userId])
  const initial = (user?.name || user?.email || '?').charAt(0).toUpperCase()
  const isPromoter = user?.role === 'PROMOTER' || user?.role === 'ADMIN'
  const [pop, setPop] = useState(false)
  const prevCount = useRef<number | null>(null)
  const wasReady = useRef(false)

  useEffect(() => {
    if (!ready) return
    if (!wasReady.current) {
      wasReady.current = true
      prevCount.current = savedCount
      return
    }
    const grew = shouldPopSaved(prevCount.current, savedCount, true)
    prevCount.current = savedCount
    if (!grew) return
    setPop(true)
    const timer = window.setTimeout(() => setPop(false), 480)
    return () => window.clearTimeout(timer)
  }, [ready, savedCount])

  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ q?: string; hints?: SearchHints }>).detail
      const text = detail?.q?.trim() ?? ''
      setAskCity(pageCity(userIdRef.current))
      setAskToday(sydneyToday())
      if (text) setAskRequest({ id: Date.now(), text, hints: detail?.hints })
      else {
        // No explicit question: carry whatever is already typed in the
        // hero box / board search into the sheet verbatim (H3).
        const carried = readSharedSearch()
        if (carried.trim()) setAskRequest({ id: Date.now(), text: carried, fillOnly: true })
        else setAskRequest(null)
      }
      setAskOpen(true)
    }
    window.addEventListener('vp-open-ask', open)
    return () => window.removeEventListener('vp-open-ask', open)
  }, [])

  // The /ask route hands over through sessionStorage (R-50): it cannot
  // dispatch vp-open-ask itself, because it unmounts when its replace
  // to Explore commits and this listener only mounts with the board
  // chrome. Consume the flag once, and open the sheet here.
  // The flag carries a timestamp and is honoured only while fresh: if
  // the replace never committed, a later unrelated mount in this tab
  // must not resurrect a stale question.
  // Consumption waits for the session to settle: on a cold load the
  // session is still loading at first commit, when a signed-in person's
  // pick may live only in their per-user store — consuming as a guest
  // in that window would open the sheet on the wrong city, and the
  // snapshot is never corrected when the session lands. The board
  // gates its own city resolution on the settled session the same way.
  const handoverConsumed = useRef(false)
  useEffect(() => {
    if (status === 'loading' || handoverConsumed.current) return
    handoverConsumed.current = true
    const HANDOFF_TTL_MS = 30000
    let pending: string | null = null
    try {
      const raw = window.sessionStorage.getItem('vp-ask-open')
      if (raw !== null) {
        window.sessionStorage.removeItem('vp-ask-open')
        const parsed = JSON.parse(raw) as { q?: unknown; t?: unknown }
        if (typeof parsed?.q === 'string' && Date.now() - Number(parsed.t) < HANDOFF_TTL_MS) pending = parsed.q
      }
    } catch { /* storage unavailable: nothing to hand over */ }
    if (pending === null) return
    const text = pending.trim()
    setAskCity(pageCity(userIdRef.current))
    setAskToday(sydneyToday())
    if (text) setAskRequest({ id: Date.now(), text })
    else {
      const carried = readSharedSearch()
      if (carried.trim()) setAskRequest({ id: Date.now(), text: carried, fillOnly: true })
      else setAskRequest(null)
    }
    setAskOpen(true)
  }, [status])

  useEffect(() => {
    document.documentElement.classList.toggle('vp-ask-open', askOpen)
    document.documentElement.classList.toggle('vp-menu-open', menuOpen)
    return () => {
      document.documentElement.classList.remove('vp-ask-open')
      document.documentElement.classList.remove('vp-menu-open')
    }
  }, [askOpen, menuOpen])

  useEffect(() => {
    const nav = navRef.current
    if (!nav) return
    let last = window.scrollY
    let away = false
    const setAway = (next: boolean) => {
      if (next === away) return
      away = next
      nav.classList.toggle('is-away', next)
      document.documentElement.classList.toggle('vp-nav-away', next)
    }
    const onScroll = () => {
      const scrollY = window.scrollY
      const delta = scrollY - last
      last = scrollY
      const next = navShouldHide({
        scrollY,
        delta,
        viewportH: window.innerHeight,
        scrollH: document.documentElement.scrollHeight,
        locked: askOpen || menuOpen || fieldFocused(),
      })
      if (next != null) setAway(next)
    }
    const showIfLocked = () => {
      if (askOpen || menuOpen || fieldFocused()) setAway(false)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    document.addEventListener('focusin', showIfLocked)
    return () => {
      window.removeEventListener('scroll', onScroll)
      document.removeEventListener('focusin', showIfLocked)
      nav.classList.remove('is-away')
      document.documentElement.classList.remove('vp-nav-away')
    }
  }, [askOpen, menuOpen])

  // Publish the browser-chrome strip as --vp-bottom-inset while this bar
  // is on the page. Shared with the promoter tab bar.
  useBottomInsetPublisher(navRef)

  // H4 (Ruthless Audit v3): on event pages the Ask item renders without
  // the raised orb (see .vp-ask--in-bar in bottom-nav.css), so the event
  // page's sticky action bar is the only bar stacked above the nav. The
  // Ask sheet itself still opens from the same button.
  const isEventPage = pathname?.startsWith('/events/') ?? false

  const openAsk = () => {
    setAskCity(pageCity(userIdRef.current))
    setAskToday(sydneyToday())
    // H3: a query already typed in the hero box or the board search is
    // carried into the sheet verbatim — the three doors are one room.
    const carried = readSharedSearch()
    if (carried.trim()) setAskRequest({ id: Date.now(), text: carried, fillOnly: true })
    else setAskRequest(null)
    setAskOpen(true)
  }

  const tab = (item: (typeof LEFT)[number] | (typeof RIGHT)[number]) => {
    const current = tabCurrent(item.key, pathname)
    const name = item.key === 'saved' ? (savedCount > 0 ? `Saved, ${savedCount}` : 'Saved') : item.key === 'local' ? 'VibePeep Local' : item.key === 'together' ? 'VibePeep Together' : item.label === 'Itinerary' ? 'Itinerary' : item.label
    const { Icon } = item
    return (
      <Link
        key={item.key}
        href={item.href}
        aria-current={current ? 'page' : undefined}
        aria-label={name}
        className={item.key === 'itinerary' ? 'vp-bottom-tab vp-bottom-tab--itinerary' : 'vp-bottom-tab'}
        onPointerDown={(event) => {
          bounceIcon(event.currentTarget)
          buzz()
        }}
      >
        <span className="vp-bottom-ico">
          <Icon className="h-5 w-5" aria-hidden />
          {item.key === 'saved' && savedCount > 0 && (
            <span className={pop ? 'vp-bottom-count is-pop' : 'vp-bottom-count'} aria-hidden="true">{savedCount}</span>
          )}
        </span>
        <span className="vp-tab-label">{item.label}</span>
      </Link>
    )
  }

  return (
    <>
      <nav ref={navRef} className="vp-bottom-nav" aria-label="Primary">
        <DecorativeGlow />
        <div className="vp-bottom-nav-inner">
          {LEFT.map(tab)}
          <button
            ref={askButton}
            type="button"
            className={isEventPage ? 'vp-ask vp-ask--in-bar' : 'vp-ask'}
            aria-label="Ask: search in your own words"
            aria-expanded={askOpen}
            aria-controls="vp-ask-sheet"
            onPointerDown={(event) => {
              bounceIcon(event.currentTarget)
              buzz()
            }}
            onClick={openAsk}
          >
            <span className="vp-ask-face">
              <Sparkles className="h-6 w-6" aria-hidden />
            </span>
            <span className="vp-ask-label vp-tab-label">{navItem('ask').label}</span>
          </button>
          {RIGHT.map(tab)}
          <button
            type="button"
            className="vp-bottom-tab vp-menu"
            aria-current={pathname?.startsWith('/account') ? 'page' : undefined}
            aria-label={signedIn ? `Menu, ${user?.name || user?.email || 'account'}` : 'Menu'}
            aria-expanded={menuOpen}
            aria-controls="vp-menu-sheet"
            onPointerDown={(event) => {
              bounceIcon(event.currentTarget)
              buzz()
            }}
            onClick={() => setMenuOpen(true)}
          >
            <span className="vp-bottom-ico">
              {signedIn ? <span className="vp-menu-initial" aria-hidden>{initial}</span> : <User className="h-5 w-5" aria-hidden />}
            </span>
            <span className="vp-tab-label">{navItem('menu').label}</span>
          </button>
        </div>
      </nav>
      <AskSheet
        open={askOpen}
        onOpenChange={(open) => {
          setAskOpen(open)
          // A request lives only for the open that created it: clearing
          // it on close means a reopened sheet reflects the shared store
          // as it stands NOW — including "nothing", after the person
          // cleared the hero/board — instead of replaying a stale ask.
          if (!open) setAskRequest(null)
        }}
        city={askCity} today={askToday} queryRequest={askRequest} returnFocus={() => askButton.current?.focus()} />
      <MenuSheet
        open={menuOpen}
        onOpenChange={setMenuOpen}
        signedIn={signedIn}
        name={user?.name || user?.email || 'Account'}
        isPromoter={isPromoter}
        isAdmin={user?.role === 'ADMIN'}
      />
    </>
  )
}
