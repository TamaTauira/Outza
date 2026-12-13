'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import { usePathname, useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { Navbar, viewForPath } from '@/components/navbar';
import { FilterState } from '@/components/filter-panel';
import { EventList, type BoardSeed } from '@/components/event-list';
import { SavedBoard } from '@/components/saved-board';
import { CATEGORIES, filterAreasForCity, knownCategories, selectedSubTags, withCategories } from '@/lib/categories';
import { addDays, categoryIcon, listSpan, sydneyNow, type SydneyNow, type TimeWindow } from '@/lib/board';
import { mapWindowScope } from '@/lib/count-truth';
import { useSaved } from '@/lib/saved';
import { CalendarDays, ChevronDown, ChevronUp, LayoutGrid, LayoutList, MapPin, X } from 'lucide-react';
import { FilterBar, filterSegmentClass } from '@/components/filter-bar';
import { clearRecentAsks, writeSharedSearch } from '@/lib/shared-search';
import { BrowseHeader, BrowsePanel } from '@/components/browse-shell';
import { FilterMenuPanel, FilterSheet, PanelResetFooter, panelChipClass } from '@/components/filter-menu';
import { cn } from '@/lib/utils';
import { boardDisplayName, CITIES, cityDef, DEFAULT_CITY } from '@/lib/cities';
import { CityPicker } from '@/components/city-picker';
import { weekendRange } from '@/lib/seo';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { HomeRails } from '@/components/home-rails';
import { PersonalHome } from '@/components/personal-home';
import { FirstRunStrip } from '@/components/first-run-strip';
import { ViewToggle } from '@/components/view-toggle';
import { CategoryChip } from '@/components/filter-chips';
import { AiSearchBar, type AiSearchFilters } from '@/components/ai-search-bar';
import { HeroCard, cityHeroSrc } from '@/components/hero-card';
import { FeaturedTurnstile } from '@/components/featured-turnstile';
import { DigestCapture } from '@/components/digest-capture';
import { COPY } from '@/lib/copy';
import { formatTime } from '@/lib/format';
import { displayTitle } from '@/lib/display-public';
import { isHistoryNav, onSoftNavigate, preserveScrollThroughCommit, useBackState } from '@/lib/scroll-memory';
import { parseBoardUrlParams, shouldIngestOnNav } from '@/lib/board-url';
import { lineupView } from '@/lib/lineup-view';
import { readCity, readUserCity, resolveBoardCity, writeCity, writeUserCity } from '@/lib/city-pref';
import { clearGuestBoard, EMPTY_BOARD_FILTERS, isDefaultFilters, markRestoreRowSeen, readGuestBoard, restoreRowSeen, restoredSummary, writeGuestBoard } from '@/lib/board-restore';
import { armReconnect, createReconnectRetry, readJson } from '@/lib/client-fetch';
const MapView = dynamic(() => import('@/components/map-view').then((m) => m.MapView), {
  ssr: false,
  loading: () => <div className="flex h-full min-h-[50vh] items-center justify-center text-sm text-muted-foreground">Unfolding the map…</div>,
});

// The board's resting filter state lives in lib/board-restore,
// beside the guest device memory that restores it on a return visit
// (audit v3 H14) — one definition, so "restored" and "defaults" can
// never drift apart.
const EMPTY_FILTERS = EMPTY_BOARD_FILTERS;
const CAT_KEY = 'se-categories-v1';
const FILTER_OWNER = 'outza-filter-owner';
const DAYS_AHEAD = 30;

export function HomeClient({ initialNow, initialBoard = null }: { initialNow: SydneyNow; initialBoard?: BoardSeed | null }) {
  // Board (/) and Saved (/saved) are real addresses sharing this layout;
  // Map is a third in-page mode of the board — the /map address redirects
  // to /?view=map, which this page ingests and then cleans (see
  // applyUrlParams). City is shared. Category, date and area filters are
  // per view, so Music on the board does not filter the map.
  const router = useRouter();
  const view = viewForPath(usePathname()) ?? 'board';
  const goView = (v: 'board' | 'map' | 'saved') => router.push(v === 'board' ? '/' : v === 'map' ? '/?view=map' : `/${v}`);
  // Board choices are remembered so Back from an event returns to the same board and scroll spot.
  const [searchInput, setSearchInput] = useBackState('home:search', '');
  const [searchQuery, setSearchQuery] = useState('');
  const [lastRefresh, setLastRefresh] = useState<string | null>(null);
  // List and map share one filter set, one search and one date, so toggling views does not start again.
  const [filters, setFilters] = useBackState<FilterState>('home:filters', EMPTY_FILTERS);
  const [resultsView, setResultsViewState] = useState<'list' | 'board' | 'map'>('list');
  const [focusId, setFocusId] = useState<string | null>(null);
  const [askRequest, setAskRequest] = useState<{ id: number; text: string } | null>(null);
  const askSeq = useRef(0);
  const [now, setNow] = useState<SydneyNow | null>(initialNow);
  const [day, setDay] = useBackState<string | null>('home:day', initialNow.date);
  // Land on what's on now. Full day stays on the Today chip, and ended rows stay hidden until "Show ended".
  const [timeWindow, setTimeWindow] = useBackState<TimeWindow>('home:window-v2', 'now');
  const [windowPinned, setWindowPinned] = useState(false);
  // The board's "Show ended" toggle lives here, not inside the List
  // (audit v3 B02b): the List and the Map are two views of one board
  // state, and both state their totals on this toggle's basis via
  // lib/count-truth, so switching views can never swap the stated
  // total. Same back-state key the List used when it held the state
  // itself, so a remembered board restores the same toggle.
  const [showEnded, setShowEnded] = useBackState('board:showEnded', false);
  const [city, setCityState] = useState<string>(DEFAULT_CITY);
  // True once the client city resolution has run, or a pick has been made.
  // Until then, the surfaces that would show a city's events stay in their
  // loading state and the heading names no city, so the Sydney server seed
  // is never presented as the chosen city (E2E-13 fix-up).
  const [cityResolved, setCityResolved] = useState(false);
  const [catsHydrated, setCatsHydrated] = useState(false);
  // Back-state like the filters and search (E2E-36): a plain useState here
  // collapsed the expanded board on return, and the scroll restore then
  // clamped to the bottom of the short page.
  const [boardOpen, setBoardOpen] = useBackState('home:board-open', false);
  const [railIds, setRailIds] = useState<string[]>([]);
  const [spotlightIds, setSpotlightIds] = useState<string[]>([]);
  const [personalIds, setPersonalIds] = useState<string[]>([]);
  // Whether the personal rail ("Your kind of night") is on the page, as
  // reported by PersonalHome from the same fact that renders it; null
  // until it reports. The first-run strip stands down when the rail
  // already exists (owner ruling, P6 follow-up): its "we'll build Your
  // kind of night" line must never sit next to the built rail — and
  // while the fact is unknown the strip waits rather than painting a
  // contradiction it would then have to unmount.
  const [personalRail, setPersonalRail] = useState<boolean | null>(null);
  // The signed-out restore row's content (audit v3 H14): the city the
  // device remembered and the summary of the filters it restored, or
  // null when nothing was restored on this visit (or the row has been
  // cleared with its ×).
  const [restored, setRestored] = useState<{ city: string; summary: string[] } | null>(null);
  const [browseCount, setBrowseCount] = useState(0);
  // The board's first-screenful rail drop (P1-002), reported by
  // EventList and handed to the Map so its pill states the List's
  // rendered count. Held here because the List unmounts when the Map
  // shows — but the drop is a fact about the board state it was
  // drawn from, not about which surface is mounted, so each report
  // is stamped with the shape of that state and read only while the
  // shape still matches. The browse controls stay mounted in Map
  // view, so a category, suburb, price, search, date or window
  // change made there changes the shape and retires the stale drop
  // on the spot (fix round 2): the Map then counts the full current
  // scope, no stale id can hide a pin, and EventList re-reports a
  // fresh drop for the new state when the List remounts.
  const [dropReport, setDropReport] = useState<{ shape: string; ids: string[] }>({ shape: '', ids: [] });
  const boardShapeKey = [city, day ?? '', timeWindow, searchQuery, showEnded ? 'ended-shown' : 'ended-hidden', filters.category, (filters.categories ?? []).join(','), (filters.subTags ?? []).join(','), filters.suburb, filters.isFree ? 'free' : '', filters.isLGBTI ? 'lgbti' : '', filters.dateFrom, filters.dateTo, railIds.join(','), spotlightIds.join(','), personalIds.join(',')].join('|');
  const boardShapeRef = useRef(boardShapeKey);
  boardShapeRef.current = boardShapeKey;
  const reportBoardDrop = useCallback((ids: string[]) => setDropReport({ shape: boardShapeRef.current, ids }), []);
  const boardDropIds = dropReport.shape === boardShapeKey ? dropReport.ids : [];
  const [searchHints, setSearchHints] = useState<string[]>([]);
  const [calOpen, setCalOpen] = useState(false);
  // The panel below is mounted twice — a desktop mount and a phone
  // mount, one of them CSS-hidden at any width — and Radix renders
  // popover content through a portal, outside the hidden wrapper.
  // The two mounts must therefore never share one open state: with a
  // shared state both calendars open at once, the hidden mount's
  // anchored to a display:none trigger. One open state per mount.
  const [calOpenMobile, setCalOpenMobile] = useState(false);
  const [calMonth, setCalMonth] = useState<Date | undefined>(undefined);
  // The embedded filter menu: one panel for desktop and phone alike,
  // opened from the rail's Filters segment.
  const [panelOpen, setPanelOpen] = useState(false);
  const filtersBtnRef = useRef<HTMLButtonElement>(null);
  // Closing the panel dismisses any open calendar, so a stale open
  // can never greet the next panel open.
  useEffect(() => {
    if (!panelOpen) { setCalOpen(false); setCalOpenMobile(false); }
  }, [panelOpen]);
  // The panel's staged edits (owner direction, 2026-12-09): while the
  // panel is open, everything it holds — its own controls, the lead
  // row and calendar, and the category rail and styles row it shares
  // facets with — edits this snapshot, not the board. The board's
  // results, the Filters badge and the count keep describing the
  // committed state until the panel's Apply commits the snapshot and
  // closes the panel; closing the panel any other way drops the
  // snapshot, and the next open re-reads the committed state. Reset
  // inside the panel returns the snapshot to the resting default and
  // takes effect on Apply, like any other staged edit.
  const [staged, setStaged] = useState<{ filters: FilterState; day: string | null; timeWindow: TimeWindow; windowPinned: boolean } | null>(null);
  // The snapshot's base, as a VALUE key: the board's async landings
  // (session settle, the edge-area fetch, a guest restore, the
  // weekend repair) routinely rewrite the committed filters object
  // with identical values — withCategories mints a fresh object even
  // for an unchanged pick set — and an identity check would read
  // those as external changes and silently throw the session away.
  // Keyed on values, only a genuine external change re-bases.
  const stagedKeyOf = (f: FilterState, d: string | null, w: TimeWindow) => [f.category, (f.categories ?? []).join(','), (f.subTags ?? []).join(','), f.suburb, f.isFree ? '1' : '', f.isLGBTI ? '1' : '', f.dateFrom, f.dateTo, f.datePreset, d ?? '', w].join('|');
  const stagedBaseRef = useRef<string | null>(null);
  const openPanel = () => {
    stagedBaseRef.current = stagedKeyOf(filters, day, timeWindow);
    setStaged({ filters, day, timeWindow, windowPinned });
    setPanelOpen(true);
  };
  const closePanel = () => {
    stagedBaseRef.current = null;
    setStaged(null);
    setPanelOpen(false);
  };
  // A committed change that lands while the panel is open from
  // outside the panel session (a restored board, a hero search, the
  // weekend repair below) re-bases the snapshot onto it: the panel
  // never sits on state the board has already left behind.
  // Panel-session writes go to the snapshot, never to the committed
  // state, so they cannot trip this. Runs every render; the key
  // guard makes it a no-op unless the committed state actually moved.
  useEffect(() => {
    if (!staged || stagedBaseRef.current === null) return;
    const key = stagedKeyOf(filters, day, timeWindow);
    if (key === stagedBaseRef.current) return;
    stagedBaseRef.current = key;
    setStaged({ filters, day, timeWindow, windowPinned });
  });
  // If the viewport crosses the md breakpoint while a calendar is
  // open, close both: the open calendar's mount is now CSS-hidden
  // and its portal content would stay up, anchored to a
  // display:none trigger.
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onCross = () => { setCalOpen(false); setCalOpenMobile(false); };
    mq.addEventListener('change', onCross);
    return () => mq.removeEventListener('change', onCross);
  }, []);
  const { saved } = useSaved();
  const { data: session, status: authStatus } = useSession();
  const userId = authStatus === 'authenticated' ? session?.user?.id ?? null : null;
  // The personal rail's exclusions belong to the member who earned them:
  // on sign-out or an account change they clear, so the anonymous home
  // (and the next member's) is never filtered by someone else's picks.
  useEffect(() => { setPersonalIds([]); }, [userId]);
  // The rail's existence belongs to one member in one city the same
  // way: on an account or city change it is unknown again until
  // PersonalHome reports for the new pairing.
  useEffect(() => { setPersonalRail(null); }, [userId, city]);
  const boardRef = useRef<HTMLDivElement>(null);
  const cityTouched = useRef(false);
  const setCity = (c: string) => {
    cityTouched.current = true;
    setCityState(c);
    setCityResolved(true);
    writeCity(c);
    writeUserCity(userId, c);
    // Drop an area preset from the city we're leaving. Keep a free-text suburb Ask VibePeep set.
    const nextAreas = new Set(filterAreasForCity(c));
    const previousAreas = new Set(filterAreasForCity(city));
    const keep = (f: FilterState): FilterState => {
      if (!f.suburb || nextAreas.has(f.suburb) || !previousAreas.has(f.suburb)) return f;
      return { ...f, suburb: '' };
    };
    setFilters(keep);
  };
  const pinWindow = (w: TimeWindow) => { setWindowPinned(true); setTimeWindow(w); };

  // The hero search hands off to /search with a city parameter. Once the
  // board resolution has run, the bar uses the resolved city like every
  // other surface. In the brief window before that, a submission re-resolves
  // from the same stored inputs rather than carrying the Sydney server seed
  // (E2E-13 fix-up). The account home city is the one input not readable
  // synchronously; it can only matter for a signed-in person with no pick
  // stored anywhere, and resolution lands a beat later on the board itself.
  const resolveSearchCity = () => resolveBoardCity({
    urlCity: new URLSearchParams(window.location.search).get('city'),
    userCity: userId ? readUserCity(userId) : null,
    homeCity: null,
    guestCity: readCity(),
    signedIn: !!userId,
  });

  const filterUser = useRef<string | null | undefined>(undefined);
  // The live filter state, readable inside effects that must not
  // re-run when it changes (the guest restore below).
  const filtersRef = useRef(filters);
  useEffect(() => { filtersRef.current = filters; });
  useEffect(() => {
    if (authStatus === 'loading') return;
    const owner = userId ?? '';
    let previous = '';
    try { previous = sessionStorage.getItem(FILTER_OWNER) ?? ''; } catch {}
    if (previous !== owner) {
      setFilters(EMPTY_FILTERS);
      // The guest device memory (H14) is a shared store in the same
      // sense: an account arriving or leaving clears it, so a guest's
      // restored filters never greet a member, and a member's board
      // never becomes the next guest's "restored" state.
      setRestored(null);
      clearGuestBoard();
      // The board search is back-state too (E2E-30): without this, one
      // person's search text greets the next account in the same tab.
      // The debounced query is reset directly so the board does not
      // stay filtered by the previous account's search for a beat.
      setSearchInput('');
      setSearchQuery('');
      // The shared search store (H3) is the same text through another
      // door: it must not greet the next account either — and neither
      // may the device-local recent asks the Ask sheet shows.
      writeSharedSearch('');
      clearRecentAsks();
      try {
        sessionStorage.setItem(FILTER_OWNER, owner);
        sessionStorage.removeItem('outza-ui:home:filters');
        sessionStorage.removeItem('outza-ui:home:search');
        sessionStorage.removeItem('outza-ui:map:filters');
        localStorage.removeItem(CAT_KEY);
      } catch {}
    }
    if (userId) {
      try {
        const raw = localStorage.getItem(`${CAT_KEY}:user:${userId}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) setFilters((f) => withCategories(f, parsed));
        }
      } catch {}
    }
    setCatsHydrated(true);
  }, [authStatus, userId]);

  useEffect(() => {
    if (!catsHydrated || !userId) return;
    if (filterUser.current !== userId) { filterUser.current = userId; return; }
    const list = knownCategories(Array.isArray(filters.categories) ? filters.categories : filters.category ? [filters.category] : []);
    try { localStorage.setItem(`${CAT_KEY}:user:${userId}`, JSON.stringify(list)); } catch {}
  }, [catsHydrated, userId, filters.categories, filters.category]);

  useEffect(() => {
    if (authStatus === 'loading') return;
    if (cityTouched.current) {
      if (userId) writeUserCity(userId, city);
      setCityResolved(true);
      return;
    }
    let cancelled = false;
    const url = new URLSearchParams(window.location.search).get('city');
    const signedIn = !!userId;
    const userCity = signedIn ? readUserCity(userId) : null;
    const guestCity = readCity();
    const apply = (homeCity: string | null, persist = true) => {
      if (cancelled || cityTouched.current) return;
      const next = resolveBoardCity({
        urlCity: url,
        userCity,
        homeCity,
        guestCity,
        signedIn,
      });
      setCityState(next);
      setCityResolved(true);
      if (!persist) return;
      // Write the result back only to the store this resolution belongs to:
      // a signed-in person's resolution to their own key, a guest's to the
      // device key. The first version wrote both keys unconditionally, so a
      // fallback result (the edge IP default, or the account home city)
      // overwrote a stored device pick it had never read (E2E-13 fix-up).
      if (signedIn) writeUserCity(userId, next);
      else writeCity(next);
    };
    // The edge (IP) default only ever fills gaps. It is consulted solely when
    // nothing is stored, and its area only fills an empty area slot, so a
    // suburb or area the person (or a link) already chose always wins. Once
    // applied, the city is written back to the store the resolution belongs
    // to, so the default persists like a pick and never fights the person
    // on the next page; a later manual change overwrites it the same way.
    const applyEdgeArea = (area: unknown) => {
      if (typeof area !== 'string' || !area) return;
      setFilters((f) => (f.suburb ? f : { ...f, suburb: area }));
    };
    const urlChosen = url === '' || (!!url && CITIES.some((c) => c.name === url));
    // A stored device pick settles the board on its own: it outranks the
    // account home city, so there is no need to wait on /api/me for it.
    if (!signedIn || userCity !== null || guestCity !== null || urlChosen) {
      apply(null);
      if (!signedIn && guestCity === null && !url) {
        fetch('/api/edge-city').then((r) => r.json()).then((d) => {
          if (cancelled || cityTouched.current || typeof d?.city !== 'string' || !d.city) return
          setCityState(d.city)
          writeCity(d.city)
          applyEdgeArea(d?.area)
        }).catch(() => {})
      }
      return () => { cancelled = true; };
    }
    const retry = createReconnectRetry();
    const loadHome = () => {
      readJson<{ user?: { homeCity?: unknown } }>('/api/me').then((result) => {
        if (cancelled) return;
        if (!result.ok) {
          if (result.reason === 'network') armReconnect(retry, () => { if (!cancelled) loadHome(); });
          // A failed read settles the board for this visit but persists
          // nothing: a fallback must never be cemented as the person's pick.
          else apply(null, false);
          return;
        }
        const home = result.data?.user?.homeCity;
        if (typeof home === 'string') { apply(home); return; }
        // Signed in, but nothing stored anywhere: no device pick (this branch
        // only runs when there is none) and no account home city. Fall back
        // to the edge (IP) default before the plain Sydney default, like the
        // guest path. A ?city= link of any kind still wins outright.
        if (url) { apply(null); return; }
        fetch('/api/edge-city').then((r) => r.json()).then((d) => {
          if (cancelled || cityTouched.current) return;
          if (typeof d?.city === 'string' && d.city) {
            apply(d.city);
            applyEdgeArea(d?.area);
          } else {
            apply(null);
          }
        }).catch(() => { if (!cancelled) apply(null); });
      });
    };
    loadHome();
    return () => { cancelled = true; retry.stop(); };
  }, [authStatus, userId]);

  // The signed-out return visit (audit v3 H14): the device remembers
  // the last city (lib/city-pref, as always) and now the last filter
  // state too (lib/board-restore), and the board says so — the
  // restore row above the board names what came back, and its ×
  // clears the restored filters back to defaults. The row shows only
  // when state was actually restored: never on a first-ever visit
  // (no device memory exists yet) and never when what came back is
  // just the defaults. History navigations are not this: Back's
  // remembered state owns those landings, as before. Signed-in
  // members never touch any of it — their board is their account's,
  // and the owner-change reset above clears the guest memory the
  // moment an account signs in or out.
  const guestRestoreDone = useRef(false);
  const guestJustRestored = useRef(false);
  useEffect(() => {
    if (authStatus !== 'unauthenticated' || !cityResolved || guestRestoreDone.current) return;
    guestRestoreDone.current = true;
    if (isHistoryNav() || restoreRowSeen()) return;
    const memory = readGuestBoard();
    if (!memory) return;
    const filtersRestored = !isDefaultFilters(memory.filters);
    if (filtersRestored) {
      // A link's own parameters are the newest explicit intent: when
      // the board already carries picks (a ?category= hand-off), the
      // memory does not stomp them, and nothing counts as restored.
      if (!isDefaultFilters(filtersRef.current)) return;
      guestJustRestored.current = true;
      setFilters(memory.filters);
    }
    // The city counts as restored when the device pick itself — not
    // a ?city= link, not the edge default — is what the board
    // resolved to, and it is not the default city.
    const urlCity = new URLSearchParams(window.location.search).get('city');
    const devicePick = readCity();
    const cityRestored = !urlCity && devicePick !== null && devicePick === city && city !== DEFAULT_CITY;
    if (!filtersRestored && !cityRestored) return;
    setRestored({ city, summary: restoredSummary(memory.filters) });
    markRestoreRowSeen();
  }, [authStatus, cityResolved, city]);

  // The guest memory is written only while signed out, and only once
  // the restore above has had its read — a first write must never
  // clobber a stored record with the landing defaults before it is
  // read. The restore's own application is not written back either;
  // the next genuine change is.
  useEffect(() => {
    if (authStatus !== 'unauthenticated' || !guestRestoreDone.current) return;
    if (guestJustRestored.current) { guestJustRestored.current = false; return; }
    writeGuestBoard({ filters });
  }, [authStatus, filters]);

  // The board's URL parameters (?q=, ?category=, ?date=, …) applied to
  // board state — one path for a document load and for an in-app
  // navigation, so a link means the same thing however it is arrived at.
  // `withCity` is set only for in-app navigations: on load the city
  // resolution effect above owns the city (its precedence and its store
  // write-backs are E2E-13-sensitive) and does not re-run in-app, while a
  // ?city= link wins outright in both arrivals.
  const applyUrlParams = (search: string, withCity: boolean) => {
    const parsed = parseBoardUrlParams(search);
    // ?view=saved links forward to Saved's own address. ?view=map is the
    // map hand-off (the /map redirect lands here too): it engages the
    // in-page map mode, is remembered like the other modes, and the
    // parameter is then cleaned off the URL, keeping any others.
    if (parsed.view === 'saved') router.replace('/saved');
    if (parsed.view === 'map') {
      setResultsViewState('map');
      try { sessionStorage.setItem('vp-results-view', 'map'); } catch {}
      const rest = new URLSearchParams(search);
      rest.delete('view');
      const qs = rest.toString();
      router.replace(`${window.location.pathname}${qs ? `?${qs}` : ''}`, { scroll: false });
    }
    if (parsed.hasPatch) setFilters((f) => ({ ...f, ...parsed.patch }));
    if (parsed.day) setDay(parsed.day);
    if (parsed.q) setSearchInput(parsed.q);
    if (withCity && parsed.city !== null && parsed.city !== city) setCity(parsed.city);
  };
  // The navigation subscription below is registered once and must call
  // the current render's copy (it reads the live city), so it goes
  // through this ref, refreshed every commit.
  const applyUrlParamsRef = useRef(applyUrlParams);
  useEffect(() => { applyUrlParamsRef.current = applyUrlParams; });

  // The search string the board last ingested. Set on load and whenever
  // an in-app ingestion runs — never by a navigation that was skipped,
  // so the marker always names what the board has actually applied.
  const lastIngestedSearch = useRef<string | null>(null);

  // Live Sydney clock + the load-time URL ingestion.
  useEffect(() => {
    setNow(sydneyNow());
    const id = setInterval(() => setNow(sydneyNow()), 1000);
    lastIngestedSearch.current = window.location.search;
    try {
      const remembered = sessionStorage.getItem('vp-results-view');
      const rememberedView = lineupView(remembered);
      if (rememberedView !== 'list') setResultsViewState(rememberedView);
    } catch {}
    applyUrlParams(window.location.search, false);
    return () => clearInterval(id);
  }, []);

  // In-app links carrying board parameters (a followed venue's
  // /?city=…&q=…, guide links) navigate without remounting this
  // component — it lives in the layout the board views share — so the
  // load-time ingestion above never re-ran and the link's search or
  // city was silently dropped; PR #407 worked around it for one link
  // with a full-load anchor. Re-ingest on fresh in-app navigations to a
  // board address (shouldIngestOnNav excludes history traversals, where
  // Back's remembered state owns the board — PR #385 — and departures
  // from the board, whose parameters belong to the destination).
  useEffect(() => {
    return onSoftNavigate((nav) => {
      const search = window.location.search;
      if (!shouldIngestOnNav({ history: nav.history, key: nav.key, search, lastIngested: lastIngestedSearch.current })) return;
      // The listener runs inside the history write itself, mid-
      // navigation; applying state (and a possible ?view= replace)
      // re-entrantly there would race the navigation in flight. Apply
      // once it settles, and only if the page landed on is still this
      // navigation's address — the whole address, not just its search:
      // a same-search departure in between (the /search handoff
      // carries the same ?q=) must not be ingested into the board.
      // The marker advances only with the application, so a superseded
      // navigation leaves it naming what the board actually applied,
      // and a later link to the skipped search is still honoured.
      queueMicrotask(() => {
        if (window.location.pathname + window.location.search !== nav.key) return;
        lastIngestedSearch.current = search;
        applyUrlParamsRef.current(search, true);
      });
    });
  }, []);

  useEffect(() => {
    let live = true;
    const retry = createReconnectRetry();
    const load = () => {
      readJson<{ lastRefresh?: string | null }>(`/api/events/stats${city ? `?city=${encodeURIComponent(city)}` : ''}`).then((result) => {
        if (!live) return;
        if (!result.ok) {
          if (result.reason === 'network') armReconnect(retry, () => { if (live) load(); });
          return;
        }
        setLastRefresh(result.data?.lastRefresh ?? null);
      });
    };
    load();
    return () => { live = false; retry.stop(); };
  }, [city]);

  useEffect(() => {
    if (!cityResolved) return;
    const place = city || DEFAULT_CITY
    document.title = `What’s on in ${place}: events, gigs and things to do | VibePeep`
  }, [city, cityResolved]);

  // Debounce the search box
  useEffect(() => {
    const t = setTimeout(() => setSearchQuery(searchInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    const q = searchInput.trim()
    if (q.length < 2) { setSearchHints([]); return }
    const t = setTimeout(() => {
      const params = new URLSearchParams({ search: q, limit: '6' })
      if (city) params.set('city', city)
      fetch(`/api/events?${params}`).then((r) => r.json()).then((data) => {
        const titles = Array.isArray(data?.events) ? data.events.map((event: { title?: string }) => displayTitle(event.title ?? '')).filter(Boolean) : []
        setSearchHints([...new Set<string>(titles)].slice(0, 6))
      }).catch(() => setSearchHints([]))
    }, 250)
    return () => clearTimeout(t)
  }, [searchInput, city]);

  const today = now?.date ?? null;

  const days = useMemo(() => {
    if (!today) return [];
    const start = filters.dateFrom && filters.dateFrom > today ? filters.dateFrom : today;
    const out: string[] = [];
    let n = DAYS_AHEAD;
    if (day && day > start) {
      const gap = Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86400000);
      n = Math.max(n, gap + 1);
    }
    for (let i = 0; i < n; i++) {
      const d = addDays(start, i);
      if (filters.dateTo && d > filters.dateTo) break;
      out.push(d);
    }
    return out.length ? out : [start];
  }, [today, filters.dateFrom, filters.dateTo, day]);

  useEffect(() => {
    if (days.length && (!day || !days.includes(day))) setDay(days[0]);
  }, [days, day]);

  // The styles row's writes: while the panel session is open they land
  // on the staged snapshot (the row shares its facet with the panel),
  // otherwise they commit straight to the board, as they always have.
  const update = (p: Partial<FilterState>) => {
    if (staged) setStaged((s) => (s ? { ...s, filters: { ...s.filters, ...p } } : s));
    else setFilters((f) => ({ ...f, ...p }));
  };
  /** A category-rail write, staged while the panel session is open for the same reason. */
  const editFilters = (fn: (f: FilterState) => FilterState) => {
    if (staged) setStaged((s) => (s ? { ...s, filters: fn(s.filters) } : s));
    else setFilters(fn);
  };
  const picked = knownCategories(Array.isArray(filters.categories) ? filters.categories : filters.category ? [filters.category] : []);
  const selectedTags = selectedSubTags(filters);

  const rememberLineup = (next: 'list' | 'board' | 'map') => {
    setResultsViewState(next);
    try { sessionStorage.setItem('vp-results-view', next); } catch {}
  };
  const ask = (text: string) => {
    askSeq.current += 1;
    setAskRequest({ id: askSeq.current, text });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const nextWeek = today ? (() => {
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
    const untilMonday = dow === 0 ? 1 : 8 - dow;
    const monday = addDays(today, untilMonday);
    return { from: monday, to: addDays(monday, 6) };
  })() : null;
  const applyPlan = (key: 'today' | 'tonight' | 'tomorrow' | 'weekend' | 'next') => {
    if (!today) return;
    setWindowPinned(true);
    if (key === 'today') { setDay(today); setTimeWindow('all'); setFilters((f) => ({ ...f, dateFrom: '', dateTo: '', datePreset: '' })); }
    if (key === 'tonight') { setDay(today); setTimeWindow('evening'); setFilters((f) => ({ ...f, dateFrom: '', dateTo: '', datePreset: '' })); }
    if (key === 'tomorrow') { setDay(addDays(today, 1)); setTimeWindow('all'); setFilters((f) => ({ ...f, dateFrom: '', dateTo: '', datePreset: '' })); }
    if (key === 'weekend') {
      const range = weekendRange(cityDef(city || DEFAULT_CITY));
      setDay(range.from);
      setTimeWindow('all');
      // The panel's "This Weekend" preset is this same choice, so the bar
      // records the preset too: one Weekend behaviour, and either control
      // shows the other's pick as active.
      setFilters((f) => ({ ...f, dateFrom: range.from, dateTo: range.to, datePreset: 'weekend' }));
    }
    if (key === 'next' && nextWeek) {
      setDay(nextWeek.from);
      setTimeWindow('all');
      setFilters((f) => ({ ...f, dateFrom: nextWeek.from, dateTo: nextWeek.to, datePreset: '' }));
    }
    requestAnimationFrame(() => boardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  // Hero AI search → open the same filters on the full board
  const applyAiSearch = (f: AiSearchFilters) => {
    setDay(f.dateFrom);
    setTimeWindow(f.soon ? 'now' : f.timeOfDay === 'evening' ? 'evening' : 'all');
    setSearchInput(f.keywords.join(' '));
    setFilters({
      ...EMPTY_FILTERS,
      categories: f.category ? [f.category] : [],
      category: f.category,
      isFree: f.isFree,
      isLGBTI: f.lgbtiq,
      suburb: f.suburb,
      subTags: f.subTag ? [f.subTag] : [],
      dateFrom: f.dateFrom,
      dateTo: f.dateTo,
    });
    if (f.city) setCity(f.city);
    requestAnimationFrame(() => boardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const span = listSpan(day, filters.dateFrom, filters.dateTo);
  const mapFilters: FilterState = span ? { ...filters, dateFrom: span.from, dateTo: span.to } : filters;
  // The List's scope is narrowed by the time-of-day window on today
  // (audit v3 C2); the Map opens on that same windowed scope so its
  // pill states the List's total (P1-002), with the whole span one
  // tap away inside the Map. When a window narrows the List, the Map
  // is told which one, and how the List's rendered set was cut.
  const mapScope = span && day && today ? mapWindowScope({ window: timeWindow, day, today, spanning: span.spanning }) : null;
  const boardWindow = mapScope && day && today ? { ...mapScope, day, today } : null;
  const weekend = today ? weekendRange(cityDef(city || DEFAULT_CITY)) : null;
  // The plan a (filters, day, window) triple names — computed for the
  // committed state and, while the panel is open, for its staged
  // snapshot, so the panel's lead row can show the snapshot's pick.
  const planKeyFor = (f: FilterState, d: string | null, w: TimeWindow) => (f.dateFrom && nextWeek && f.dateFrom === nextWeek.from && f.dateTo === nextWeek.to
    ? 'next'
    : d === today && w === 'evening' && !f.dateFrom
      ? 'tonight'
      : d === today && w === 'all' && !f.dateFrom
        ? 'today'
        : today && d === addDays(today, 1) && w === 'all' && !f.dateFrom
          ? 'tomorrow'
          : weekend && f.dateFrom === weekend.from && f.dateTo === weekend.to && w === 'all'
            ? 'weekend'
            : '');
  const planKey = planKeyFor(filters, day, timeWindow);
  const customDate = !!day && planKey !== 'today' && planKey !== 'tonight' && planKey !== 'weekend';
  // A stored weekend preset is only "This Weekend" while its range is
  // still the coming one. Back-state can restore last week's pick, and a
  // city switch can move the weekend under a stored range — in both
  // cases the panel chip would keep claiming the weekend while the bar
  // (which re-derives the range, see planKey) and the board disagree.
  // Drop the label and keep the dates as the custom range they now are,
  // so the chip, the Filters badge and the board describe one state.
  const weekendFrom = weekend?.from;
  const weekendTo = weekend?.to;
  useEffect(() => {
    // Not while the city is still resolving: until it lands, `weekend`
    // is the default city's, and clearing against it could strip the
    // label from a fresh pick that belongs to the city on its way.
    if (!cityResolved || filters.datePreset !== 'weekend' || !weekendFrom || !weekendTo) return;
    if (filters.dateFrom !== weekendFrom || filters.dateTo !== weekendTo) {
      setFilters((f) => (f.datePreset === 'weekend' ? { ...f, datePreset: '' } : f));
    }
  }, [cityResolved, filters.datePreset, filters.dateFrom, filters.dateTo, weekendFrom, weekendTo]);
  // The "Updated" clock goes through the shared house formatter
  // (lib/format's formatTime, one unit "2:25pm") — the toLocaleString
  // form printed "2:25 pm", the spaced-meridiem drift of audit v4 H2,
  // fixed here in parity with Local's freshLine. The line carries the
  // timestamp only: the board's city is named once in this header, in
  // the lede below it (owner direction, 2026-12-14). Local's freshLine
  // keeps its city — its header has no lede, so the line is its one
  // mention there.
  const refreshDate = lastRefresh ? new Date(lastRefresh) : null;
  const freshLine = refreshDate ? `Updated ${refreshDate.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}, ${formatTime(`${String(refreshDate.getHours()).padStart(2, '0')}:${String(refreshDate.getMinutes()).padStart(2, '0')}`)}` : '';
  const shortDate = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  // The embedded menu's When value, in the drawer's terms: the time-of-day
  // window counts only for today, and the landing window ('now') is the
  // board's resting state, not a filter the person picked.
  const menuWhen: '' | TimeWindow = day === today ? timeWindow : '';
  const whenActive = !!(
    filters.datePreset ||
    filters.dateFrom ||
    filters.dateTo ||
    menuWhen === 'hour' ||
    menuWhen === 'evening' ||
    menuWhen === 'all'
  );
  // The Filters badge counts SELECTIONS, not facet groups (audit v4
  // N3): every picked category and every picked style/tag counts, plus
  // one each for the area, the two toggles and When activity (the When
  // facet holds a single value at a time, so it contributes at most 1).
  const activeFilterCount =
    picked.length +
    selectedTags.length +
    (filters.suburb ? 1 : 0) +
    (filters.isFree ? 1 : 0) +
    (filters.isLGBTI ? 1 : 0) +
    (whenActive ? 1 : 0);
  // The resting state the panel footer's Reset returns to (audit v3
  // H2): no filter facets, today as the board day, and the landing
  // time window ('now', unpinned). Reset renders only outside it.
  /** The menu's time-of-day pick, with the drawer's semantics: it names today and clears any date range. */
  const applyMenuWhen = (w: TimeWindow) => {
    if (!today) return;
    setDay(today);
    setWindowPinned(true);
    setFilters((f) => ({ ...f, dateFrom: '', dateTo: '', datePreset: '' }));
    pinWindow(w);
  };
  const resetAllFilters = () => {
    setFilters(EMPTY_FILTERS);
    setTimeWindow('now');
    setWindowPinned(false);
    if (today) setDay(today);
  };
  /** The restore row's ×: the restored filters go back to defaults —
   * on the board and in the device memory, so they are not restored
   * again — and the row dismisses for the rest of this visit. */
  const clearRestored = () => {
    setFilters(EMPTY_FILTERS);
    setRestored(null);
    writeGuestBoard({ filters: EMPTY_FILTERS });
  };
  /** The filter menu's changes, with one repair: when a change CLEARS a
   * date range that was there (a transition — not merely a state with no
   * range, which is where Tomorrow and custom-day boards legitimately
   * live), the board day a Weekend pick parked (the range's first day)
   * is released back to today — otherwise the menu says "no date filter"
   * while the board stays sitting on that orphaned day. */
  const applyPanelFilters = (next: FilterState) => {
    const hadDate = !!(filters.dateFrom || filters.dateTo || filters.datePreset);
    setFilters(next);
    if (today && hadDate && !next.dateFrom && !next.dateTo && !next.datePreset) setDay(today);
  };
  // The staged session's derived state and actions: while the panel
  // is open its mounts read these, so what the panel shows — its lead
  // row's active pick, its calendar, its Reset — is the snapshot's
  // state, never the board's.
  const stagedPlanKey = staged ? planKeyFor(staged.filters, staged.day, staged.timeWindow) : '';
  const stagedMenuWhen: '' | TimeWindow = staged && staged.day === today ? staged.timeWindow : '';
  const stagedCustomDate = !!staged?.day && stagedPlanKey !== 'today' && stagedPlanKey !== 'tonight' && stagedPlanKey !== 'weekend';
  const stagedPicked = staged ? knownCategories(Array.isArray(staged.filters.categories) ? staged.filters.categories : staged.filters.category ? [staged.filters.category] : []) : [];
  const stagedTags = staged ? selectedSubTags(staged.filters) : [];
  const stagedIsDefault = staged ? !stagedPicked.length && !stagedTags.length && !staged.filters.suburb && !staged.filters.isFree && !staged.filters.isLGBTI && !staged.filters.dateFrom && !staged.filters.dateTo && !staged.filters.datePreset && staged.timeWindow === 'now' && staged.day === today : false;
  // While the panel session is open, "default" is judged on the staged
  // snapshot, so the footer's Reset appears exactly when the staged edits
  // differ from the resting state; closed, it is the committed test.
  const isDefaultBrowse = staged ? stagedIsDefault : (!picked.length && !selectedTags.length && !filters.suburb && !filters.isFree && !filters.isLGBTI && !filters.dateFrom && !filters.dateTo && !filters.datePreset && timeWindow === 'now' && day === today);
  // The rail and styles row read these while the panel is open, so
  // the whole filter stack presents the one editing state.
  const shownPicked = staged ? stagedPicked : picked;
  const shownTags = staged ? stagedTags : selectedTags;
  /** A staged panel change, with applyPanelFilters' day repair run
   * against the snapshot: clearing a date range that was there
   * releases the snapshot's day back to today. */
  const applyStagedPanelFilters = (next: FilterState) => {
    setStaged((s) => {
      if (!s) return s;
      const hadDate = !!(s.filters.dateFrom || s.filters.dateTo || s.filters.datePreset);
      return { ...s, filters: next, day: today && hadDate && !next.dateFrom && !next.dateTo && !next.datePreset ? today : s.day };
    });
  };
  /** The staged time-of-day pick, with applyMenuWhen's semantics against the snapshot. */
  const applyStagedMenuWhen = (w: TimeWindow) => {
    if (!today) return;
    setStaged((s) => (s ? { ...s, day: today, windowPinned: true, timeWindow: w, filters: { ...s.filters, dateFrom: '', dateTo: '', datePreset: '' } } : s));
  };
  /** A staged lead pick (Day / Night / Weekend): applyPlan's state
   * changes against the snapshot — no scroll, nothing committed. */
  const applyStagedPlan = (key: 'today' | 'tonight' | 'weekend') => {
    if (!today) return;
    setStaged((s) => {
      if (!s) return s;
      if (key === 'today') return { ...s, day: today, windowPinned: true, timeWindow: 'all', filters: { ...s.filters, dateFrom: '', dateTo: '', datePreset: '' } };
      if (key === 'tonight') return { ...s, day: today, windowPinned: true, timeWindow: 'evening', filters: { ...s.filters, dateFrom: '', dateTo: '', datePreset: '' } };
      const range = weekendRange(cityDef(city || DEFAULT_CITY));
      return { ...s, day: range.from, windowPinned: true, timeWindow: 'all', filters: { ...s.filters, dateFrom: range.from, dateTo: range.to, datePreset: 'weekend' } };
    });
  };
  /** A staged calendar pick: the snapshot's day moves, its window pins to the full day and any date range clears — the popover's committed onSelect, staged. */
  const applyStagedDate = (iso: string) => {
    setStaged((s) => (s ? { ...s, day: iso, windowPinned: true, timeWindow: 'all', filters: { ...s.filters, dateFrom: '', dateTo: '', datePreset: '' } } : s));
  };
  /** Reset inside the panel: the snapshot returns to the resting
   * default (resetAllFilters' state, unpinned); the board follows
   * only when the reset is applied. */
  const resetStaged = () => {
    setStaged((s) => (s ? { filters: EMPTY_FILTERS, day: today ?? s.day, timeWindow: 'now', windowPinned: false } : s));
  };
  /** Apply: the snapshot becomes the board state and the panel closes. */
  const applyStaged = () => {
    // The commit re-filters the board in place; sections above and
    // around the reader change height and the anchored rows are
    // replaced, which loses the reader's place. Pin the position the
    // panel was opened from across the re-layout, as Local does.
    const y = window.scrollY;
    if (staged) {
      setFilters(staged.filters);
      setDay(staged.day);
      setTimeWindow(staged.timeWindow);
      setWindowPinned(staged.windowPinned);
    }
    stagedBaseRef.current = null;
    setStaged(null);
    setPanelOpen(false);
    preserveScrollThroughCommit(y, () => boardRef.current);
  };
  return (
    <div className="min-h-screen bg-background text-foreground overflow-x-clip">
      <Navbar savedCount={saved.length} />

      {/* Bottom padding is set inline on purpose: the vp-orb-safe rule's 101px stacked with the board panel's and footer's margins into a 181px dead band above the footer (screenshot pack, 2026-12-09). The gap now totals ~48px. */}
      <main className="vp-orb-safe" style={{ paddingBottom: 8 }}>
        {view === 'board' ? (
          <div className="vp-wrap vp-page-top px-4 sm:px-6">
          {/* The hero leads the page for everyone, signed in or out
              (owner ruling, 2026-12-04 — standing): it explains what
              the website does, so it stays at the top and never moves.
              This reverses P6's Option A ordering, which led the
              signed-in home with the personal layer; that layer now
              mounts below, in the rails container, and this container
              holds the hero alone for every audience. The city-data
              surfaces mount only once the client resolution has run,
              so none of them can fetch or paint the Sydney seed's
              events under another city's heading (E2E-13 fix-up). */}
          <HeroCard
            priority
            density="compact"
            image={cityHeroSrc(city)}
            accent={{ src: '/mascot/hero-accent.webp', width: 699, height: 965 }}
            title={<><span className="block">What’s on in</span><span className="vp-gradient-line block text-brand-gradient">{cityResolved ? `${boardDisplayName(city || DEFAULT_CITY)}.` : '…'}</span></>}
            lede={<p>{cityResolved ? COPY.homeHero(city || DEFAULT_CITY) : COPY.homeHeroPending}</p>}
          >
            <div className="mt-4 grid gap-3 lg:grid-cols-[19rem_minmax(0,1fr)] lg:items-start">
              <CityPicker value={cityResolved ? (city || DEFAULT_CITY) : ''} onChange={setCity} onDark />
              <AiSearchBar city={cityResolved ? city : ''} cityPending={!cityResolved} resolveCity={resolveSearchCity} today={today} onShowAll={applyAiSearch} placeholder="Try ‘jazz Friday’" queryRequest={askRequest} chips={false} hideFilters goToPage sharedSearch />
            </div>
            {/* B26 (audit v3 H1, Option A — owner approved 2026-12-04):
                the hero's vibe chips row (Free · Live music · Date
                night · Family) and the signed-out "Save your first
                event — free" pill are removed. The chips duplicated
                the Browse categories; the pill duplicated the header's
                "Join free". The hero's one primary action is now the
                Ask/search submit. This hero is Home-only JSX (HeroCard
                itself just renders children), so no other surface —
                Local included — is touched. */}
          </HeroCard>
          </div>
        ) : null}

        <div className={view === 'board' ? 'vp-wrap px-4 pt-hero sm:px-6' : 'vp-wrap vp-page-top px-4 sm:px-6'}>
        {/* The fresh account's first-run strip (P6): while a signed-in
            account has no saves, it sits directly under the hero and
            says what one save starts; the first save retires it for
            good, and the personal layer below the hero takes over. It
            also stands down when that layer's rail already exists
            (owner ruling, P6 follow-up): a member whose follows
            already built "Your kind of night" must not be told it
            will be built from saves. personalRail is null until
            PersonalHome reports, so the strip never paints on a
            guess. */}
        {view === 'board' && cityResolved && userId && saved.length === 0 && personalRail === false && <FirstRunStrip />}
        {/* For a signed-in member the personal layer — return strip,
            then their rail — sits directly under the hero and leads
            the rails (R-09: the strip sits above the rails; R-08: the
            personal rail is the first rail). The hero itself stays at
            the top of the page for every audience (owner ruling,
            2026-12-04 — standing; it reverses P6's Option A, which
            mounted this layer above the hero). Signed out,
            PersonalHome never mounts and this order is exactly the
            anonymous one. */}
        {view === 'board' && cityResolved && userId && (
          <PersonalHome city={city} today={today} userId={userId} onShown={setPersonalIds} onRail={setPersonalRail} hideFallback={saved.length === 0} />
        )}
        {/* Spotlight stands directly after the hero for a signed-out
            visitor and directly after the personal layer for a member
            (owner ruling, 2026-12-04): Spotlight is a paid promoter
            placement — the Featured row, rung 2 of 3 — and its
            visibility is the product being sold, so it never sits
            below the board. This reverses the audit v2 C6 reorder
            (organic rails first for guests) and P6's below-the-board
            member placement. The component, its props and its
            claiming are exactly as before — the two mounts keep
            their audience gates, so each audience still renders
            exactly one Spotlight — and the rails and the board
            honour its exclusions from state at render, so the
            earlier position does not change which cards are claimed
            where. */}
        {view === 'board' && cityResolved && !userId && <FeaturedTurnstile city={city} excludeIds={personalIds} onShown={setSpotlightIds} />}
        {view === 'board' && cityResolved && userId && <FeaturedTurnstile city={city} excludeIds={personalIds} onShown={setSpotlightIds} />}
        {/* The organic rails (Tonight, then This Weekend) follow the
            Spotlight and lead into the board, then the digest block.
            The hero is unchanged. */}
        {view === 'board' && cityResolved && (
          <HomeRails
            city={city}
            today={today}
            onSeeAll={(kind) => applyPlan(kind)}
            onShown={setRailIds}
            excludeIds={[...personalIds, ...spotlightIds]}
          />
        )}
        {view === 'board' && cityResolved && <DigestCapture city={city} className="mb-8" />}
        {view === 'saved' && <SavedBoard today={today} nowMinutes={now?.minutes ?? 0} onBrowse={() => goView('board')} />}
        {/* The restore row (audit v3 H14): a signed-out return visit
            opens on the city and filters the device remembered, and
            this row above the board says so — "Still Sydney · This
            weekend" — with a × that clears the restored filters back
            to defaults and dismisses the row for this visit. It
            renders only when state was actually restored (the restore
            effect above sets it); a first-ever visit never sees it. */}
        {view === 'board' && restored && (
          <div className="mb-4 flex items-center gap-2 rounded-card border border-border bg-card px-4 py-2.5" role="status">
            <p className="min-w-0 flex-1 text-sm">
              <span className="font-semibold">Still {restored.city === '' ? 'All of Australia' : restored.city}</span>
              {restored.summary.length > 0 && <span className="text-muted-foreground"> · {restored.summary.join(' · ')}</span>}
            </p>
            <button type="button" onClick={clearRestored} aria-label="Clear the restored filters" className="grid h-8 w-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground">
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
        )}
        {view === 'board' && <BrowsePanel clip panelRef={boardRef} id="line-up" className="scroll-mt-28">
          {view === 'board' && (
            <BrowseHeader title="Browse everything" freshLine={freshLine} />
          )}
          {/* N7 signpost (audit v3): the board is the whole list and
              the rails above it are a highlights cut of it — one line
              at the board head says so, naming the board's own city,
              so the two lists stop reading as rivals. The board's
              first screenful also leaves the rail-shown events out
              (see EventList's excludeIds), so the line is a
              description of what the visitor sees, not just a claim. */}
          {view === 'board' && cityResolved && (
            <p className="px-3 pb-2 text-sm text-muted-foreground sm:px-4">
              Everything on in {boardDisplayName(city || DEFAULT_CITY)} — the rails above are tonight’s highlights
            </p>
          )}
          {view === 'board' &&
          <>
              <FilterBar
                searchId="board-search"
                searchValue={searchInput}
                onSearch={setSearchInput}
                onClear={() => setSearchInput('')}
                searchPlaceholder="Search…"
                searchLabel="Quick search by event, artist, venue or keyword"
                searchList="quick-search-hints"
                searchExtra={(
                  <datalist id="quick-search-hints">
                    {searchHints.map((title) => <option key={title} value={title} />)}
                  </datalist>
                )}
                filtersControl={(
                  <button ref={filtersBtnRef} type="button" onClick={() => (panelOpen ? closePanel() : openPanel())} aria-expanded={panelOpen} className={cn(filterSegmentClass(false), 'bg-muted px-2.5 sm:px-3')}>
                    Filters
                    {activeFilterCount > 0 && (
                      <span className="rounded-full bg-primary px-1.5 py-0.5 text-xs font-semibold leading-none text-on-primary">
                        {activeFilterCount}
                      </span>
                    )}
                    {panelOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
                  </button>
                )}
                viewControl={(
                  <ViewToggle compact iconOnly value={resultsView} label="Board, list or map" options={[{ key: 'board', text: 'Board', Icon: LayoutGrid }, { key: 'list', text: 'List', Icon: LayoutList }, { key: 'map', text: 'Map', Icon: MapPin }]} onChange={(next) => rememberLineup(next)} />
                )}
              >
                <CategoryChip active={!shownPicked.length} onClick={() => editFilters((f) => withCategories(f, []))} label="All" Icon={LayoutGrid} />
                {CATEGORIES.map((c) => (
                  <CategoryChip key={c.name} active={shownPicked.includes(c.name)} onClick={() => editFilters((f) => withCategories(f, shownPicked.includes(c.name) ? shownPicked.filter((n) => n !== c.name) : [...shownPicked, c.name]))} label={c.name} Icon={categoryIcon(c.name)} color={c.color} />
                ))}
              </FilterBar>

              {/* One styles row for every picked category — the panel's
                  wells show styles per category, and the bar used to show
                  them only when exactly one category was picked, so styles
                  picked for two categories in the panel left no trace here.
                  One merged, scrollable row (the rail's own pattern): a tag
                  two picked categories share renders once, because subTags
                  is one global list, and each contributing category is
                  labelled when there is more than one. */}
              {(() => {
                const seen = new Set<string>()
                const groups: { name: string; tags: string[] }[] = []
                for (const name of shownPicked) {
                  const tags = (CATEGORIES.find((c) => c.name === name)?.subTags ?? []).filter((t) => {
                    if (seen.has(t)) return false
                    seen.add(t)
                    return true
                  })
                  if (tags.length) groups.push({ name, tags })
                }
                if (!groups.length) return null
                return (
                  <div className="flex items-center gap-1.5 overflow-x-auto px-3 py-2 [scrollbar-width:none] sm:px-4">
                    {groups.map((g) => (
                      <span key={g.name} className="flex shrink-0 items-center gap-1.5">
                        {groups.length > 1 && <span className="shrink-0 text-xs font-semibold text-muted-foreground">{g.name}</span>}
                        {g.tags.map((t) =>
                          <button
                            key={t}
                            onClick={() => update({ subTags: shownTags.includes(t) ? shownTags.filter((x) => x !== t) : [...shownTags, t] })}
                            className={cn('shrink-0 rounded-full px-2.5 py-1 text-xs transition-colors', shownTags.includes(t) ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground hover:text-foreground')}>
                            {t}
                          </button>
                        )}
                      </span>
                    ))}
                  </div>
                )
              })()}

              {panelOpen ? (
                <div className="mx-3 mt-3 hidden sm:mx-4 md:block">
                  <FilterMenuPanel
                    filters={staged?.filters ?? filters}
                    onChange={staged ? applyStagedPanelFilters : applyPanelFilters}
                    when={staged ? stagedMenuWhen : menuWhen}
                    onWhen={staged ? applyStagedMenuWhen : applyMenuWhen}
                    city={city}
                    lead={[
                      { key: 'today', label: 'Day', active: staged ? stagedPlanKey === 'today' : planKey === 'today', onClick: () => (staged ? applyStagedPlan('today') : applyPlan('today')) },
                      { key: 'tonight', label: 'Night', active: staged ? stagedPlanKey === 'tonight' : planKey === 'tonight', onClick: () => (staged ? applyStagedPlan('tonight') : applyPlan('tonight')) },
                      { key: 'weekend', label: 'Weekend', active: staged ? stagedPlanKey === 'weekend' : planKey === 'weekend', onClick: () => (staged ? applyStagedPlan('weekend') : applyPlan('weekend')) },
                    ]}
                    leadExtra={(
                  <Popover modal open={calOpen} onOpenChange={(open) => {
                    setCalOpen(open);
                    if (open) {
                      const iso = (staged?.filters.dateFrom ?? filters.dateFrom) || (staged?.day ?? day);
                      if (iso) setCalMonth(new Date(`${iso}T12:00:00`));
                    }
                  }}>
                    <PopoverTrigger asChild>
                      <button type="button" aria-pressed={staged ? stagedCustomDate : customDate} className={panelChipClass(staged ? stagedCustomDate : customDate)}>
                        <CalendarDays className="h-4 w-4" /> {(staged ? stagedCustomDate : customDate) && (staged?.day ?? day) ? shortDate((staged?.day ?? day) as string) : 'Pick a date'}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar
                        mode="single"
                        month={calMonth}
                        onMonthChange={setCalMonth}
                        selected={(staged?.day ?? day) ? new Date(`${(staged?.day ?? day) as string}T12:00:00`) : undefined}
                        disabled={today ? { before: new Date(`${today}T00:00:00`) } : undefined}
                        onSelect={(d) => {
                          if (!d) return;
                          const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                          if (staged) applyStagedDate(iso);
                          else {
                            setDay(iso);
                            pinWindow('all');
                            setFilters((f) => ({ ...f, dateFrom: '', dateTo: '', datePreset: '' }));
                          }
                          setCalOpen(false);
                        }}
                        initialFocus />
                    </PopoverContent>
                  </Popover>
                    )}
                    showReset={!isDefaultBrowse}
                    onReset={staged ? resetStaged : resetAllFilters}
                    onApply={applyStaged}
                  />
                </div>
              ) : null}

              {/* Phone mount: the same panel in the bottom sheet (FilterSheet, owner pick
                  2026-12-10) — the desktop mount above keeps the inline panel. The sheet's
                  pinned footer is the panel's own PanelResetFooter; the panel omits its copy. */}
              <FilterSheet
                open={panelOpen}
                onDiscard={closePanel}
                onCloseAutoFocus={(event) => { event.preventDefault(); filtersBtnRef.current?.focus() }}
                footer={(
                  <PanelResetFooter
                    showReset={!isDefaultBrowse}
                    onReset={staged ? resetStaged : resetAllFilters}
                    onApply={applyStaged}
                  />
                )}
              >
                <FilterMenuPanel
                  filters={staged?.filters ?? filters}
                  onChange={staged ? applyStagedPanelFilters : applyPanelFilters}
                  when={staged ? stagedMenuWhen : menuWhen}
                  onWhen={staged ? applyStagedMenuWhen : applyMenuWhen}
                  city={city}
                  lead={[
                    { key: 'today', label: 'Day', active: staged ? stagedPlanKey === 'today' : planKey === 'today', onClick: () => (staged ? applyStagedPlan('today') : applyPlan('today')) },
                    { key: 'tonight', label: 'Night', active: staged ? stagedPlanKey === 'tonight' : planKey === 'tonight', onClick: () => (staged ? applyStagedPlan('tonight') : applyPlan('tonight')) },
                    { key: 'weekend', label: 'Weekend', active: staged ? stagedPlanKey === 'weekend' : planKey === 'weekend', onClick: () => (staged ? applyStagedPlan('weekend') : applyPlan('weekend')) },
                  ]}
                  leadExtra={(
                <Popover modal open={calOpenMobile} onOpenChange={(open) => {
                  setCalOpenMobile(open);
                  if (open) {
                    const iso = (staged?.filters.dateFrom ?? filters.dateFrom) || (staged?.day ?? day);
                    if (iso) setCalMonth(new Date(`${iso}T12:00:00`));
                  }
                }}>
                  <PopoverTrigger asChild>
                    <button type="button" aria-pressed={staged ? stagedCustomDate : customDate} className={panelChipClass(staged ? stagedCustomDate : customDate)}>
                      <CalendarDays className="h-4 w-4" /> {(staged ? stagedCustomDate : customDate) && (staged?.day ?? day) ? shortDate((staged?.day ?? day) as string) : 'Pick a date'}
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="z-[100] w-auto p-0" align="start">
                    <Calendar
                      mode="single"
                      month={calMonth}
                      onMonthChange={setCalMonth}
                      selected={(staged?.day ?? day) ? new Date(`${(staged?.day ?? day) as string}T12:00:00`) : undefined}
                      disabled={today ? { before: new Date(`${today}T00:00:00`) } : undefined}
                      onSelect={(d) => {
                        if (!d) return;
                        const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                        if (staged) applyStagedDate(iso);
                        else {
                          setDay(iso);
                          pinWindow('all');
                          setFilters((f) => ({ ...f, dateFrom: '', dateTo: '', datePreset: '' }));
                        }
                        setCalOpenMobile(false);
                      }}
                      initialFocus />
                  </PopoverContent>
                </Popover>
                  )}
                  showReset={!isDefaultBrowse}
                  onReset={staged ? resetStaged : resetAllFilters}
                  onApply={applyStaged}
                  omitFooter
                />
              </FilterSheet>
            </>
          }

          {/* Map selected: the map is the results area, below the
              filter stack — the browse controls stay at the top of the
              panel in all three views, exactly as Local's panel already
              composes them (owner fix, 2026-12-07; this supersedes the
              R-29 map-leads arrangement, which dropped the controls
              below the map). The map keeps its own overlaid count and
              zoom controls, as shipped. */}
          {view === 'board' && cityResolved && resultsView === 'map' && (
            <div className="px-3 pb-4 pt-1 sm:px-4">
              <MapView
                filters={mapFilters}
                searchQuery={searchQuery}
                city={city}
                boardWindow={boardWindow}
                dropIds={boardDropIds}
                hideEnded={!showEnded}
                focusId={focusId}
                onSelect={setFocusId}
              />
            </div>
          )}

          {view === 'board' && cityResolved && resultsView !== 'map' &&
          <>
          <EventList
            layout={resultsView === 'board' ? 'board' : 'list'}
            filters={filters}
            searchQuery={searchQuery}
            day={day}
            today={today}
            nowMinutes={now?.minutes ?? 0}
            timeWindow={timeWindow}
            onWindowChange={setTimeWindow}
            windowPinned={windowPinned}
            city={city}
            initialBoard={initialBoard}
            showEnded={showEnded}
            onShowEndedChange={setShowEnded}
            activeId={focusId}
            excludeIds={searchQuery ? [] : [...railIds, ...personalIds, ...spotlightIds]}
            previewLimit={boardOpen ? undefined : 8}
            onListedCount={setBrowseCount}
            onFirstScreenDrop={reportBoardDrop} />
          {(boardOpen || browseCount >= 4) && <div className="flex justify-center border-t border-border px-4 py-3">
            <button type="button" onClick={() => setBoardOpen((open) => !open)} className="h-10 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground">
              {boardOpen ? 'Show the short list' : `See all ${browseCount} events`}
            </button>
          </div>}
          </>
          }
        </BrowsePanel>}
        </div>
      </main>

    </div>);

}

