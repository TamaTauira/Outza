'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { ChevronDown, ShieldCheck, Trash2 } from 'lucide-react'
import { Navbar } from '@/components/navbar'
import { DigestCapture } from '@/components/digest-capture'
import { LocalBrowse, localItemVenue, type LocalItem } from './local-browse'
import { useSaved } from '@/lib/saved'
import { CITY_NAMES, DEFAULT_CITY, cityDef } from '@/lib/cities'
import { readCity, readUserCity, resolveBoardCity, writeCity, writeUserCity } from '@/lib/city-pref'
import { LOCAL_SOURCES, fmtDay, fmtTime, localFeedSaveId, localPath } from '@/lib/local-shared'
import { clearRecentAsks, readSharedSearch, writeSharedSearch } from '@/lib/shared-search'
import { localTileFor } from '@/lib/local-tiles'
import { sectionByKey } from '@/lib/community-shared'
import { CommunitySubmitForm } from './community-submit-form'
import { cn } from '@/lib/utils'
import { holdScrollRestore } from '@/lib/scroll-memory'

type Item = LocalItem
type Mine = { id: string; title: string; suburb: string; status: string; expiresAt: string; reviewNote: string | null; startDate: string; startTime: string; endTime: string; schedule: string }
type MineCommunity = { id: string; title: string; suburb: string | null; city: string; communityKey: string | null; approvalState: string | null; status: string; href: string; manageable: boolean; verified: boolean }

const TAB_KEYS = ['browse', 'submit', 'mine', 'how'] as const

// The owner-change search guard below (E2E-30 parity with the board)
// keys on Local's OWN marker, not the board's 'outza-filter-owner':
// the two surfaces clear different stores, so each must fire on its
// own first observation of a new owner — a shared marker would let
// whichever surface fired first silently disarm the other's guard.
const LOCAL_OWNER_KEY = 'outza-local:owner'
// Every ?q= text seen in this tab's Local URLs, tagged with the
// owner it was applied under, and the set of texts the owner-change
// guard has cleared. Local's search lives in its URL, so a history
// entry written under a previous owner can carry the text back in on
// a Back traversal; the board never faces this (its search is not in
// its URL). The params effect refuses a ?q= that is tombstoned, or
// whose recorded owner is not the current one — text-scoped, so a
// fresh inbound link (never recorded, or recorded under the current
// owner) always applies. A text leaves the tombstone, and is
// re-tagged to the current owner, when the current person actually
// applies it as their own search.
const SEEN_SEARCH_KEY = 'outza-local:seen-search'
const CLEARED_SEARCH_KEY = 'outza-local:cleared-search'
// Sized far beyond any plausible tab history (the refusal checks the
// entry's exact string, so variants do not multiply entries); the
// oldest texts age out first if the bound is ever reached.
const SEARCH_SET_CAP = 200

function readSearchSet(key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(key) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch { return [] }
}

function writeSearchSet(key: string, values: string[]) {
  try { sessionStorage.setItem(key, JSON.stringify(values.slice(-SEARCH_SET_CAP))) } catch {}
}

function readClearedSearch(): string[] {
  return readSearchSet(CLEARED_SEARCH_KEY)
}

/** The ?q= texts this tab's Local URLs have carried, each tagged with the owner it was applied under. */
function readSeenSearch(): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(sessionStorage.getItem(SEEN_SEARCH_KEY) ?? '{}')
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [text, owner] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof owner === 'string') out[text] = owner
    }
    return out
  } catch { return {} }
}

function writeSeenSearch(map: Record<string, string>) {
  try {
    const entries = Object.entries(map).slice(-SEARCH_SET_CAP)
    sessionStorage.setItem(SEEN_SEARCH_KEY, JSON.stringify(Object.fromEntries(entries)))
  } catch {}
}

/** The type pick as stored in the URL: one key, or several comma-joined for a multi-select. Unknown keys drop out. */
function parseCategories(raw: string): string[] {
  return [...new Set(raw.split(',').map((s) => s.trim()).filter((k) => !!localTileFor(k)))]
}

function nowIn(tz: string) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date())
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? '00'
  return { date: `${g('year')}-${g('month')}-${g('day')}`, minutes: Number(g('hour')) * 60 + Number(g('minute')) }
}

export function LocalClient() {
  const router = useRouter()
  const params = useSearchParams()
  const { saved, isSaved, toggle } = useSaved()
  const { data: session, status: authStatus } = useSession() || {}
  const userId = authStatus === 'authenticated' ? (session?.user as { id?: string } | undefined)?.id ?? null : null
  const tabFromUrl = (TAB_KEYS.find((key) => key === params.get('tab')) ?? 'browse')
  const [tab, setTabState] = useState(tabFromUrl)
  const intendedTab = useRef<string | null>(null)
  const queryState = useRef({
    q: params.get('q') ?? '',
    category: parseCategories(params.get('category') ?? '').join(','),
    when: params.get('when') ?? 'weekend',
    suburb: params.get('suburb') ?? '',
    free: params.get('free') === '1' || params.get('free') === 'true',
    lgbti: params.get('lgbti') === '1' || params.get('lgbti') === 'true',
    from: params.get('from') ?? '',
    to: params.get('to') ?? '',
  })
  const pendingScroll = useRef(false)
  const writeLocal = (next: { tab?: string; q?: string; category?: string; when?: string; suburb?: string; free?: boolean; lgbti?: boolean; from?: string; to?: string }) => {
    const tabValue = next.tab ?? tab
    const qValue = next.q !== undefined ? next.q : queryState.current.q
    const cat = next.category !== undefined ? next.category : queryState.current.category
    const whenValue = next.when !== undefined ? next.when : queryState.current.when
    const suburbValue = next.suburb !== undefined ? next.suburb : queryState.current.suburb
    const freeValue = next.free !== undefined ? next.free : queryState.current.free
    const lgbtiValue = next.lgbti !== undefined ? next.lgbti : queryState.current.lgbti
    const fromValue = next.from !== undefined ? next.from : queryState.current.from
    const toValue = next.to !== undefined ? next.to : queryState.current.to
    queryState.current = { q: qValue, category: cat, when: whenValue, suburb: suburbValue, free: freeValue, lgbti: lgbtiValue, from: fromValue, to: toValue }
    intendedTab.current = tabValue
    setTabState((TAB_KEYS as readonly string[]).includes(tabValue) ? tabValue : 'browse')
    const sp = new URLSearchParams()
    if (tabValue && tabValue !== 'browse') sp.set('tab', tabValue)
    if (qValue) sp.set('q', qValue)
    if (cat) sp.set('category', cat)
    if (whenValue && whenValue !== 'weekend') sp.set('when', whenValue)
    if (suburbValue) sp.set('suburb', suburbValue)
    if (freeValue) sp.set('free', '1')
    if (lgbtiValue) sp.set('lgbti', '1')
    // Each end persists on its own, as the board's filter state carries
    // them: a half-entered range survives a reload, and clearing one end
    // of a set range must not wipe the other. The range only *applies*
    // once both ends are set (route + fetch both require the pair).
    if (fromValue) sp.set('from', fromValue)
    if (toValue) sp.set('to', toValue)
    const href = sp.toString() ? `/local?${sp}` : '/local'
    window.history.replaceState(window.history.state, '', href)
    router.replace(href, { scroll: false })
  }
  const setTab = (t: string) => writeLocal({ tab: t })

  const [city, setCityState] = useState(DEFAULT_CITY)
  // A pick writes both stores, exactly as the board's picker does: the
  // per-user pick outranks the device pick in the shared resolution, so
  // writing only the device key left a signed-in person's earlier pick
  // in charge — Local showed the new city while the board (and Ask,
  // which resolves from the same stores) kept the old one.
  const setCity = (c: string) => {
    setCityState(c)
    writeCity(c)
    writeUserCity((session?.user as { id?: string } | undefined)?.id ?? null, c)
  }
  const [loadError, setLoadError] = useState<{ key: string; message: string } | null>(null)
  const [categories, setCategoriesState] = useState<string[]>(() => parseCategories(params.get('category') ?? ''))
  const [suburb, setSuburbState] = useState(params.get('suburb') ?? '')
  const [isFree, setIsFreeState] = useState(params.get('free') === '1' || params.get('free') === 'true')
  const [isLGBTI, setIsLGBTIState] = useState(params.get('lgbti') === '1' || params.get('lgbti') === 'true')
  const [dateFrom, setDateFromState] = useState(params.get('from') ?? '')
  const [dateTo, setDateToState] = useState(params.get('to') ?? '')
  const [query, setQuery] = useState(params.get('q') ?? '')
  const [queryText, setQueryText] = useState(params.get('q') ?? '')
  // Whether the field's current text came from the person's own
  // hands (typing, or an explicit submit) rather than from the URL —
  // and under which owner those hands acted. Adoption (below) keys
  // on both: state initialised from the URL — the mount-time echo of
  // a previous owner's ?q= — is never an adoption, however long it
  // sits in the field; and an edit made under one owner is never
  // adopted under another, so an account change re-evaluating this
  // page's own effects cannot re-tag the outgoing owner's search to
  // the incoming one ahead of the guard.
  const searchEdited = useRef(false)
  const searchEditedBy = useRef<string | null>(null)
  const guardMountPass = useRef(true)
  const setQueryFromField = (value: string) => { searchEdited.current = true; searchEditedBy.current = userId ?? ''; setQuery(value) }
  // Applying a text as the current search adopts it: if the
  // owner-change guard tombstoned that exact text earlier in this
  // tab, the person has now claimed it as their own, so the URL may
  // carry it again — and the seen record re-tags it to them.
  const adoptSearchText = (value: string) => {
    if (!value) return
    const cleared = readClearedSearch()
    if (cleared.includes(value)) writeSearchSet(CLEARED_SEARCH_KEY, cleared.filter((t) => t !== value))
    if (authStatus !== 'loading') {
      const seen = readSeenSearch()
      if (seen[value] !== (userId ?? '')) { seen[value] = userId ?? ''; writeSeenSearch(seen) }
    }
  }
  useEffect(() => { if (searchEdited.current && searchEditedBy.current === (userId ?? '')) adoptSearchText(queryText) }, [queryText, authStatus, userId])
  const [when, setWhenState] = useState(params.get('when') ?? 'weekend')
  const [data, setData] = useState<{ key: string; items: Item[]; counts: Record<string, number>; suburbs: string[] } | null>(null)
  // The Area facet's choices live outside the per-request view state:
  // the view empties on every refetch, and the facet must not vanish
  // from the open panel each time another filter changes.
  const [suburbs, setSuburbs] = useState<string[]>([])
  // …but the cached list belongs to one city: a city switch (picker or
  // the geo default) clears it, so a thin city's panel never offers the
  // previous city's suburbs.
  useEffect(() => { setSuburbs([]) }, [city])
  const [mine, setMine] = useState<Mine[] | null>(null)
  const [mineCommunity, setMineCommunity] = useState<MineCommunity[]>([])
  const [now, setNow] = useState<{ date: string; minutes: number } | null>(null)
  const [closed, setClosed] = useState<Record<string, boolean>>({})
  const [more, setMore] = useState<Record<string, boolean>>({})
  const [hotKey, setHotKey] = useState<string | null>(null)
  const [howOpen, setHowOpen] = useState(params.get('tab') === 'how')
  const paramQ = params.get('q') ?? ''
  const paramCategory = params.get('category') ?? ''
  const paramWhen = params.get('when') ?? 'weekend'
  const paramSuburb = params.get('suburb') ?? ''
  const paramFree = params.get('free') === '1' || params.get('free') === 'true'
  const paramLGBTI = params.get('lgbti') === '1' || params.get('lgbti') === 'true'
  const paramFrom = params.get('from') ?? ''
  const paramTo = params.get('to') ?? ''

  useEffect(() => {
    const currentOwner = userId ?? ''
    const seen = readSeenSearch()
    const seenTag = paramQ ? seen[paramQ] : undefined
    // A ?q= is refused — applied as '' — when it is not the current
    // owner's to apply: the guard has cleared that exact text, or the
    // text stands recorded under a different owner. Text-scoped both
    // ways: a fresh inbound link, never recorded or recorded under
    // the current owner, always applies. The tombstone leg is not
    // gated on the session having loaded (fail closed); the tag leg
    // is, because the current owner is not known until it has.
    const tagMismatch = authStatus !== 'loading' && seenTag !== undefined && seenTag !== currentOwner
    // The one exception: a text the current person has themselves
    // typed and let apply in this mount is theirs, however it was
    // recorded before — adopt it instead of refusing it.
    const ownApplied = searchEdited.current && searchEditedBy.current === currentOwner && !!paramQ && queryText === paramQ
    if (ownApplied) adoptSearchText(paramQ)
    const refused = !!paramQ && !ownApplied && (tagMismatch || readClearedSearch().includes(paramQ))
    // Record a text the first time this tab's Local URLs carry it,
    // tagged with the owner it is applied under. An existing tag is
    // never overwritten here — only adoption re-tags — so a previous
    // owner's text keeps its owner's name however often it is landed
    // on. Recording waits for the session: the tag must name the
    // owner the text was actually applied under. A tombstoned text
    // is not recorded: it stays refused on the tombstone leg alone.
    if (paramQ && authStatus !== 'loading' && seenTag === undefined && !readClearedSearch().includes(paramQ)) {
      seen[paramQ] = currentOwner
      writeSeenSearch(seen)
    }
    // The refusal is computed BEFORE the intendedTab early-return
    // below: a traversal landing during an in-flight writeLocal must
    // not smuggle the text past it (the write's own replace re-runs
    // this effect with the intended URL, where the strip completes).
    const fromUrl = TAB_KEYS.find((key) => key === params.get('tab')) ?? 'browse'
    if (intendedTab.current && fromUrl !== intendedTab.current) {
      if (refused) {
        // Disown the search only; the in-flight write's replace
        // re-runs this effect to finish the strip. A field the
        // person has already typed over is theirs — leave it, and
        // leave the ref the PR #668 sync effect maintains from it.
        if (query === paramQ) { setQuery(''); queryState.current.q = '' }
        if (queryText === paramQ) setQueryText('')
      }
      return
    }
    intendedTab.current = null
    setTabState(fromUrl)
    setCategoriesState(parseCategories(paramCategory))
    setSuburbState(paramSuburb)
    setIsFreeState(paramFree)
    setIsLGBTIState(paramLGBTI)
    setDateFromState(paramFrom)
    setDateToState(paramTo)
    // A refused text is not re-applied from the URL, and the entry's
    // own URL is cleaned in place, keeping every other parameter. A
    // field the person has already typed over keeps their text.
    const effectiveQ = refused ? (query !== paramQ ? query : '') : paramQ
    setQuery(effectiveQ)
    setQueryText(effectiveQ)
    setWhenState(paramWhen)
    queryState.current = { q: effectiveQ, category: parseCategories(paramCategory).join(','), when: paramWhen, suburb: paramSuburb, free: paramFree, lgbti: paramLGBTI, from: paramFrom, to: paramTo }
    if (refused) {
      const sp = new URLSearchParams(params.toString())
      sp.delete('q')
      const href = sp.toString() ? `/local?${sp}` : '/local'
      window.history.replaceState(window.history.state, '', href)
      router.replace(href, { scroll: false })
    }
    // authStatus/userId are deps on purpose: a landing first
    // processed while the session is still loading (every cold load)
    // must be re-evaluated against the resolved owner — the tag leg
    // and the recording above are loading-gated, so without the
    // re-run a disowned landing text would sit applied and
    // unrecorded for the whole mount.
  }, [paramQ, paramCategory, paramWhen, paramSuburb, paramFree, paramLGBTI, paramFrom, paramTo, params, authStatus, userId])

  // The board clears its search when the signed-in account changes
  // (E2E-30, home-client): one person's search text must never greet
  // the next account in the same tab. Local's search is the same text
  // through the same doors — the shared FilterBar, the shared store —
  // so the same guard belongs here, but keyed on Local's OWN owner
  // marker: the two surfaces clear different stores, so each must
  // fire on its own first observation of a new owner (a shared marker
  // would let whichever fired first disarm the other). Skip while the
  // session loads. On an owner change, record the new owner and clear
  // the field, the applied query and the shared store, plus Local's
  // own door, the ?q= its URL carries (every other parameter is
  // preserved), and tombstone every search text recorded under a
  // different owner, so no history entry can resurrect one. The
  // guard's first pass in a mount is the landing itself — the params
  // effect has already refused whatever in the landing URL was not
  // the current owner's, so that pass claims the marker and
  // tombstones without clearing the landing's own search; a change
  // observed under a mounted page gets the full clear. A first
  // observation in a tab only records the owner: there is no previous
  // owner's Local state to clear, and an inbound ?q= link the person
  // opened is theirs to see (the board's ingest-after-guard outcome).
  // Local's filters are URL state — shareable links by design — not
  // the device memory the board's filter clear belongs to, so they
  // are not the guard's business. Same-account activity never
  // re-fires it: the owner has not changed.
  useEffect(() => {
    if (authStatus === 'loading') return
    const owner = userId ?? ''
    // The guard's first processed pass in a mount is the landing
    // itself: every search state on screen arrived with this URL,
    // and the params effect above has already refused whatever in
    // it was not the current owner's. Clearing here as well would
    // eat a fresh inbound link the person opened (the board's guard
    // has the same net outcome — its ingestion runs after its
    // guard). Later passes are a session change under a mounted
    // page: the field then holds the previous owner's live text,
    // and the full clear applies.
    const isMountPass = guardMountPass.current
    guardMountPass.current = false
    let previous: string | null = null
    try { previous = sessionStorage.getItem(LOCAL_OWNER_KEY) } catch {}
    if (previous === null) { try { sessionStorage.setItem(LOCAL_OWNER_KEY, owner) } catch {} return }
    if (previous === owner) return
    try { sessionStorage.setItem(LOCAL_OWNER_KEY, owner) } catch {}
    const seenMap = readSeenSearch()
    const disowned = (text: string) => !!text && seenMap[text] !== owner
    const cleared = new Set(readClearedSearch())
    for (const [text, tag] of Object.entries(seenMap)) if (tag !== owner && text) cleared.add(text)
    // The landing's own text is the params effect's business, not
    // this merge's: on the mount pass it has just been recorded
    // under the resolved owner (or refused and stripped by it), and
    // an as-yet-unrecorded landing text must not be tombstoned here
    // for the sole reason that its recording was loading-deferred.
    for (const text of [query, queryText, paramQ, readSharedSearch()]) if (!(isMountPass && text === paramQ) && disowned(text)) cleared.add(text)
    writeSearchSet(CLEARED_SEARCH_KEY, [...cleared])
    searchEdited.current = false
    searchEditedBy.current = null
    if (!isMountPass) {
      setQuery('')
      setQueryText('')
      if (queryState.current.q || paramQ) writeLocal({ q: '' })
    }
    writeSharedSearch('')
    clearRecentAsks()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authStatus, userId])

  useEffect(() => {
    const tick = () => setNow(nowIn(cityDef(city).tz))
    tick()
    const t = setInterval(tick, 60_000)
    return () => clearInterval(t)
  }, [city])

  const cityResolvedFor = useRef<string | null>(null)
  useEffect(() => {
    const id = setTimeout(() => {
      const userId = (session?.user as { id?: string } | undefined)?.id ?? null
      const key = userId ?? 'guest'
      if (cityResolvedFor.current === key) return
      cityResolvedFor.current = key
      const device = readCity()
      const own = userId ? readUserCity(userId) : null
      // Same precedence as the board (resolveBoardCity): the person's own
      // pick, then this device's pick, then their account home city. Only a
      // signed-in person with nothing stored needs the /api/me round-trip
      // for the home-city rung; a stored pick settles it on its own.
      if (own !== null || device !== null || !userId) {
        const next = resolveBoardCity({ userCity: own, guestCity: device, homeCity: null, signedIn: !!userId })
        if (CITY_NAMES.includes(next)) setCityState(next)
        return
      }
      fetch('/api/me')
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          // The fetch was in flight a while. If the identity changed, or
          // the person has since made a pick of their own, that wins —
          // the home city only fills a gap that is still empty.
          if (cityResolvedFor.current !== key) return
          const deviceNow = readCity()
          const ownNow = readUserCity(userId)
          if (deviceNow !== null || ownNow !== null) {
            const picked = resolveBoardCity({ userCity: ownNow, guestCity: deviceNow, homeCity: null, signedIn: true })
            if (CITY_NAMES.includes(picked)) setCityState(picked)
            return
          }
          const home = j?.user?.homeCity
          const next = resolveBoardCity({ userCity: own, guestCity: device, homeCity: typeof home === 'string' ? home : null, signedIn: true })
          if (CITY_NAMES.includes(next)) {
            // Write the result back to the person's store, as the
            // board's resolution does: the home city came from the
            // network and exists in no store, so without this every
            // surface resolving from the stores (Ask included) falls
            // back to the default while Local shows the home city.
            // Only on a successful read, though: a failed read (the
            // chain collapses it to null) settles this visit on the
            // default but must never cement it as the person's pick —
            // the board's apply(null, false) rule.
            if (j !== null) writeUserCity(userId, next)
            setCityState(next)
          }
        })
        .catch(() => {})
    }, 0)
    return () => clearTimeout(id)
  }, [session?.user])

  useEffect(() => {
    const t = setTimeout(() => setQueryText(query), 250)
    return () => clearTimeout(t)
  }, [query])

  // The URL writer (writeLocal) reads the current query out of
  // queryState, but typing reaches only setQuery — without this sync
  // the ref keeps the last URL-written q (usually ''), so the next
  // filter write (a type chip, an area pick, a When pick, Reset)
  // rebuilds the URL without the live search and the params effect
  // then clears the field. The board keeps search independent of
  // every filter pick; Local's picks must not clear it either.
  useEffect(() => { queryState.current.q = query }, [query])

  const sentQuery = queryText.replace(/\s+/g, ' ').trim().slice(0, 200)
  const categoriesKey = categories.join(',')
  const requestKey = `${city}|${categoriesKey}|${when}|${suburb}|${isFree ? 1 : 0}|${isLGBTI ? 1 : 0}|${dateFrom}|${dateTo}|${sentQuery}`
  const requestRef = useRef(0)
  const [attempt, setAttempt] = useState(0)
  const [loadedStamp, setLoadedStamp] = useState<{ key: string; at: number } | null>(null)
  useEffect(() => {
    if (tab === 'submit' || tab === 'mine') return
    const key = requestKey
    const ticket = ++requestRef.current
    const ac = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => { timedOut = true; ac.abort() }, 8000)
    const release = holdScrollRestore('local-list')
    fetch(`/api/local?${new URLSearchParams({ city, category: categoriesKey, when, suburb, q: sentQuery, ...(isFree ? { free: '1' } : {}), ...(isLGBTI ? { lgbti: '1' } : {}), ...(dateFrom && dateTo ? { from: dateFrom, to: dateTo } : {}) })}`, { signal: ac.signal })
      .then((r) => r.json())
      .then((d) => {
        if (requestRef.current !== ticket) return
        if (d?.notice && !d?.items?.length) {
          setData(null)
          setLoadError({ key, message: 'Local list didn’t load. Try again in a tick.' })
          return
        }
        setData({ key, items: d?.items ?? [], counts: d?.counts ?? {}, suburbs: d?.suburbs ?? [] })
        if (Array.isArray(d?.suburbs) && d.suburbs.length) setSuburbs(d.suburbs)
        setLoadedStamp({ key, at: Date.now() })
        setLoadError(null)
      })
      .catch((e) => {
        console.error(e)
        if (requestRef.current !== ticket || (e?.name === 'AbortError' && !timedOut)) return
        setData(null)
        setLoadError({ key, message: timedOut || e?.name === 'AbortError' ? 'This is taking ages. Try again, or be the first to list something.' : 'Local list didn’t load. Try again in a tick.' })
      })
      .finally(() => { clearTimeout(timer); release() })
    return () => { clearTimeout(timer); ac.abort(); release() }
  }, [tab, city, categoriesKey, when, suburb, isFree, isLGBTI, dateFrom, dateTo, sentQuery, requestKey, attempt])

  const loadMine = useCallback(() => {
    fetch('/api/local?mine=1').then((r) => (r.ok ? r.json() : { listings: [] })).then((j) => { setMine(j.listings ?? []); setMineCommunity(j.community ?? []) }).catch((e) => { console.error(e); setMine([]); setMineCommunity([]) })
  }, [])
  useEffect(() => { if (session?.user) loadMine() }, [session?.user, loadMine])

  const view = data?.key === requestKey ? data : null
  const error = loadError?.key === requestKey ? loadError.message : null

  useEffect(() => {
    if (!pendingScroll.current || tab === 'submit' || tab === 'mine' || !view) return
    pendingScroll.current = false
    // A change made from inside the board itself (the header's category
    // chips, Reset) must not yank scroll or focus away from the control
    // the person just used — the jump is for arrivals from above the
    // board (the category tiles, the hero search).
    const boardSection = document.getElementById('local-board')
    if (boardSection && boardSection.contains(document.activeElement)) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const id = window.setTimeout(() => {
      const heading = document.getElementById('local-results')
      if (!(heading instanceof HTMLElement)) return
      heading.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' })
      heading.focus({ preventScroll: true })
    }, 60)
    return () => window.clearTimeout(id)
  }, [view, tab])

  useEffect(() => {
    if (tab !== 'how') return
    setHowOpen(true)
    const id = window.setTimeout(() => document.getElementById('local-how')?.scrollIntoView({ block: 'start' }), 60)
    return () => window.clearTimeout(id)
  }, [tab])

  const days = useMemo(() => {
    const m = new Map<string, Item[]>()
    view?.items.forEach((i) => m.set(i.date, [...(m.get(i.date) ?? []), i]))
    return [...m.entries()]
  }, [view])

  const remove = async (id: string) => {
    if (!confirm('Take this listing down? This removes every upcoming date.')) return
    const res = await fetch(`/api/local/${id}`, { method: 'DELETE' })
    if (res.ok) { toast.success('Listing removed'); loadMine() } else toast.error('Could not remove it')
  }

  const removeCommunity = async (id: string) => {
    if (!confirm('Take this listing down? It comes off the board straight away, and you can’t bring it back from here.')) return
    const res = await fetch('/api/community/manage/session', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventId: id, action: 'remove' }) })
    if (res.ok) { toast.success('Listing removed'); loadMine() } else toast.error('Could not remove it')
  }

  const save = (ev: Item) => toggle({
    id: localFeedSaveId(ev),
    title: ev.title,
    description: ev.blurb ?? null,
    date: ev.date,
    endDate: null,
    time: ev.time,
    endTime: ev.endTime ?? null,
    venueName: localItemVenue(ev).venueName,
    venueAddress: localItemVenue(ev).venueAddress,
    suburb: ev.suburb,
    category: sectionByKey(ev.section)?.short ?? 'Community',
    subTags: [],
    isLGBTI: false,
    isFree: ev.isFree,
    price: ev.price,
    ticketUrl: null,
    city: ev.city,
    href: ev.href || '/local',
    latitude: ev.lat ?? null,
    longitude: ev.lng ?? null,
    imageUrl: ev.imageUrl,
  }, 'local')

  return (
    <div className="min-h-screen bg-background">
      <Navbar savedCount={saved.length} />
      {/* Bottom padding is set inline on purpose: this main's calc padding (nav offset + 2.5rem = 119px on a phone) stacked with the footer's margin into a 159px dead band above the footer — the same stacked-spacing defect the home fix removed (screenshot pack, 2026-12-09). The gap now totals ~48px, matching home. */}
      <main className="vp-wrap vp-page-top min-w-0 px-4 pb-[calc(var(--vp-bottom-nav-offset)+2.5rem)] sm:px-6 lg:pb-8" style={{ paddingBottom: 8 }}>
        {(tab === 'browse' || tab === 'how') && (
          <>
          <LocalBrowse
            city={city}
            setCity={setCity}
            query={query}
            setQuery={setQueryFromField}
            applyQuery={(value) => {
              const next = value.replace(/\s+/g, ' ').trim().slice(0, 200)
              searchEdited.current = true
              searchEditedBy.current = userId ?? ''
              adoptSearchText(next)
              setQuery(next)
              setQueryText(next)
              pendingScroll.current = true
              writeLocal({ q: next, tab: 'browse' })
            }}
            appliedQuery={sentQuery}
            suburb={suburb}
            setSuburb={(value) => {
              setSuburbState(value)
              writeLocal({ suburb: value, tab: 'browse' })
            }}
            suburbs={suburbs}
            categories={categories}
            setCategories={(keys) => {
              setCategoriesState(keys)
              pendingScroll.current = true
              writeLocal({ category: keys.join(','), tab: 'browse' })
            }}
            when={when}
            setWhen={(w) => {
              setWhenState(w)
              writeLocal({ when: w, tab: 'browse' })
            }}
            isFree={isFree}
            isLGBTI={isLGBTI}
            onToggleFilter={(key, value) => {
              if (key === 'isFree') {
                setIsFreeState(value)
                writeLocal({ free: value, tab: 'browse' })
              } else {
                setIsLGBTIState(value)
                writeLocal({ lgbti: value, tab: 'browse' })
              }
            }}
            onResetFilters={() => {
              setCategoriesState([])
              setSuburbState('')
              setIsFreeState(false)
              setIsLGBTIState(false)
              setDateFromState('')
              setDateToState('')
              setWhenState('weekend')
              writeLocal({ category: '', suburb: '', free: false, lgbti: false, from: '', to: '', when: 'weekend', tab: 'browse' })
            }}
            dateFrom={dateFrom}
            dateTo={dateTo}
            onRange={(from, to) => {
              // A reversed pair is swapped into a valid range: the
              // route only honours from <= to, and the label must never
              // claim a range the results do not follow.
              const [f, t] = from && to && from > to ? [to, from] : [from, to]
              setDateFromState(f)
              setDateToState(t)
              writeLocal({ from: f, to: t, tab: 'browse' })
            }}
            onPreset={(key) => {
              const w = key === 'weekend' ? 'weekend' : key === 'week' ? '7' : '30'
              // Re-picking the active Week/Month preset toggles it off,
              // back to the resting weekend — the board's preset
              // toggle-off. The Weekend preset is the resting state
              // itself, so re-picking it simply clears any range.
              const next = w !== 'weekend' && when === w && !dateFrom && !dateTo ? 'weekend' : w
              setDateFromState('')
              setDateToState('')
              setWhenState(next)
              writeLocal({ when: next, from: '', to: '', tab: 'browse' })
            }}
            items={view ? view.items : null}
            error={error}
            onRetry={() => setAttempt((n) => n + 1)}
            days={days}
            today={now?.date ?? null}
            hotKey={hotKey}
            setHotKey={setHotKey}
            closed={closed}
            setClosed={setClosed}
            more={more}
            setMore={setMore}
            isSaved={isSaved}
            save={save}
            onList={() => setTab('submit')}
            onMine={() => setTab('mine')}
            onHow={() => {
              setHowOpen(true)
              if (tab === 'how') document.getElementById('local-how')?.scrollIntoView({ block: 'start' })
              else setTab('how')
            }}
            hasListings={!!session?.user && !!mine && mine.length + mineCommunity.length > 0}
            nowMinutes={now?.minutes ?? 0}
            updatedAt={loadedStamp && loadedStamp.key === requestKey ? loadedStamp.at : null}
          />
          <DigestCapture city={city} className="mt-10" />
          <section id="local-how" className="mt-10 scroll-mt-24 rounded-3xl border border-border bg-card">
            <button type="button" aria-expanded={howOpen} onClick={() => setHowOpen((open) => !open)} className="flex w-full items-center gap-3 px-5 py-4 text-left">
              <span className="font-display text-xl font-bold">How it works</span>
              <ChevronDown className={cn('ml-auto h-5 w-5 text-primary', !howOpen && '-rotate-90')} />
            </button>
            {howOpen && (
              <div className="grid gap-6 px-5 pb-6 lg:grid-cols-[1fr_1.2fr]">
                <div>
                  <h2 className="flex items-center gap-2 font-display text-h2"><ShieldCheck className="h-5 w-5 text-primary" />Listing rules</h2>
                  <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
                    <li>Public events and sales only. Birthday parties, private home gatherings and invitation-only functions are never listed.</li>
                    <li>Weekly, fortnightly and monthly events are created once and repeat automatically for up to six months. Renew any time.</li>
                    <li>Every listing expires automatically after its last date.</li>
                    <li>Each submission is checked for duplicates, a real address, spam and inappropriate content. Anything flagged is reviewed by a person before it goes live.</li>
                    <li>No photos are taken from other sites or social media. Listings imported from public event pages show the facts only and link to the original.</li>
                    <li>Your contact email is never shown publicly. Three visitor reports send a listing back for review.</li>
                    <li>New listings confirm with an email code. The street stays off the public page unless you opt in. School listings are suburb-only, and photos of children are not published.</li>
                    <li>After it is confirmed you get a manage link and a printable poster with a QR code.</li>
                    <li>No weapons, vapes, prescription medicines, adult services, scams or job and rental ads.</li>
                  </ul>
                </div>
                <div className="overflow-x-auto">
                  <h2 className="font-display text-h2">Where listings come from</h2>
                  <p className="mt-1 text-sm text-muted-foreground">We don’t scrape private social media events or republish anyone’s images without permission. Public listings show the facts only and always link back to the original page.</p>
                  <table className="mt-4 w-full text-sm">
                    <thead><tr className="text-left text-xs uppercase tracking-wider text-muted-foreground"><th className="pb-2 pr-3">Source</th><th className="pb-2 pr-3">Best for</th><th className="pb-2">Status</th></tr></thead>
                    <tbody>
                      {LOCAL_SOURCES.map((s) => (
                        <tr key={s.name} className="border-t border-border align-top">
                          <td className="py-2 pr-3 font-semibold">{s.url?.startsWith('http') ? <a href={s.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{s.name}</a> : s.name}</td>
                          <td className="py-2 pr-3 text-muted-foreground">{s.bestFor}</td>
                          <td className="py-2 text-muted-foreground">{s.status}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </section>
          </>
        )}

        {tab === 'submit' && (
          <div className="mt-6">
            <button type="button" onClick={() => setTab('browse')} className="text-sm font-semibold text-primary">Back to what’s nearby</button>
            <CommunitySubmitForm category={categories[0] ?? undefined} email={session?.user?.email ?? ''} defaultCity={city} />
          </div>
        )}

        {tab === 'mine' && (
          <section className="mt-8">
            <button type="button" onClick={() => setTab('browse')} className="text-sm font-semibold text-primary">Back to what’s nearby</button>
            {!session?.user ? (
              <div className="mx-auto max-w-md rounded-3xl border border-border bg-card px-6 py-10 text-center shadow-sm">
                <h2 className="font-display text-h2">Your listings live here.</h2>
                <p className="mt-2 text-sm text-muted-foreground">Sign in to see what you’ve added, or put something new on the noticeboard.</p>
                <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                  <Link href="/login?next=/local?tab=mine" className="inline-flex h-11 items-center rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground">Sign in</Link>
                  <button type="button" onClick={() => setTab('submit')} className="inline-flex h-11 items-center rounded-full border border-border px-5 text-sm font-semibold">Add yours</button>
                </div>
              </div>
            ) : !mine ? <p className="text-sm text-muted-foreground">Loading…</p> : !mine.length && !mineCommunity.length ? (
              <p className="text-sm text-muted-foreground">Nothing here yet. Be the trailblazer. <button onClick={() => setTab('submit')} className="text-primary underline">Add yours</button></p>
            ) : (
              <div className="grid gap-3 lg:grid-cols-2">
                {mineCommunity.map((l) => (
                  <div key={l.id} className="rounded-2xl bg-card p-5 shadow-sm">
                    <Link href={l.href} className="font-display font-bold hover:text-primary">{l.title}</Link>
                    <p className="text-sm text-muted-foreground">{[sectionByKey(l.communityKey)?.short, l.suburb, l.city].filter(Boolean).join(' · ')}</p>
                    <span className={cn('mt-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold', l.approvalState === 'APPROVED' ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900')}>
                      {l.approvalState === 'APPROVED' ? 'Live' : 'Being checked'}
                    </span>
                    {l.manageable ? (
                      <>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Link href={`/local/manage/session/${l.id}`} className="inline-flex h-11 items-center rounded-full bg-primary px-4 text-sm font-semibold text-primary-foreground">Edit listing</Link>
                          <button type="button" onClick={() => removeCommunity(l.id)} className="inline-flex h-11 items-center rounded-full border border-border px-4 text-sm font-semibold">Remove</button>
                        </div>
                        <p className="mt-2 text-xs text-muted-foreground">{l.verified ? 'The manage link we emailed you works too.' : 'Confirm it from the email we sent you — you’ll get a manage link too.'}</p>
                      </>
                    ) : (
                      <p className="mt-2 text-xs text-muted-foreground">{l.verified ? 'Verify your account email — then you can edit or remove it here.' : 'Confirm it from the email we sent you first — then you can edit or remove it here.'}</p>
                    )}
                  </div>
                ))}
                {mine.map((l) => (
                  <div key={l.id} className="flex items-start gap-4 rounded-2xl bg-card p-5 shadow-sm">
                    <div className="min-w-0 flex-1">
                      {l.status === 'APPROVED' ? <Link href={localPath(l)} className="font-display font-bold hover:text-primary">{l.title}</Link> : <p className="font-display font-bold">{l.title}</p>}
                      <p className="text-sm text-muted-foreground">{l.schedule} · from {fmtDay(l.startDate)} · {fmtTime(l.startTime)}–{fmtTime(l.endTime)} · {l.suburb}</p>
                      <p className="mt-1 text-xs text-muted-foreground">Shows until {new Date(l.expiresAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Australia/Sydney' })}</p>
                      <span className={cn('mt-2 inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold', l.status === 'APPROVED' ? 'bg-emerald-100 text-emerald-800' : l.status === 'PENDING' ? 'bg-amber-100 text-amber-900' : 'bg-red-100 text-red-800')}>
                        {l.status === 'APPROVED' ? 'Live' : l.status === 'PENDING' ? 'Being checked' : 'Not approved'}
                      </span>
                    </div>
                    <button onClick={() => remove(l.id)} className="text-muted-foreground hover:text-foreground" aria-label="Remove listing"><Trash2 className="h-4 w-4" /></button>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}
      </main>
    </div>
  )
}
