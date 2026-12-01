'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import dynamic from 'next/dynamic';
import { usePathname, useRouter } from 'next/navigation';
import { useSession } from 'next-auth/react';
import { Navbar, viewForPath } from '@/components/navbar';
import { FilterPanel, FilterState } from '@/components/filter-panel';
import { EventList, type BoardSeed } from '@/components/event-list';
import { SavedBoard } from '@/components/saved-board';
import { CATEGORIES, areaGroupLabels, filterAreasForCity, knownCategories, withCategories } from '@/lib/categories';
import { addDays, categoryIcon, listSpan, sydneyNow, type SydneyNow, type TimeWindow } from '@/lib/board';
import { useSaved } from '@/lib/saved';
import { CalendarDays, Check, ChevronDown, ChevronUp, LayoutGrid, LayoutList, MapPin, Search, SlidersHorizontal, Ticket } from 'lucide-react';
import { SearchField } from '@/components/ui/search-field';
import { Chip } from '@/components/ui/chip';
import { FilterBar, filterChipClass } from '@/components/filter-bar';
import { ActiveBadge, AreaMenu, FilterMenuPanel, MenuChip, ResetFiltersButton, WhenMenu } from '@/components/filter-menu';
import { cn } from '@/lib/utils';
import { boardDisplayName, CITIES, cityDef, DEFAULT_CITY } from '@/lib/cities';
import { CityPicker } from '@/components/city-picker';
import { weekendRange } from '@/lib/seo';
import { toast } from 'sonner';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Calendar } from '@/components/ui/calendar';
import { HomeRails } from '@/components/home-rails';
import { PageScrollLock } from '@/components/page-scroll-lock';
import { ViewToggle } from '@/components/view-toggle';
import { CategoryChip } from '@/components/filter-chips';
import { AiSearchBar, type AiSearchFilters } from '@/components/ai-search-bar';
import { HeroCard, cityHeroSrc } from '@/components/hero-card';
import { FeaturedTurnstile } from '@/components/featured-turnstile';
import { COPY } from '@/lib/copy';
import { displayTitle } from '@/lib/display-public';
import { onSoftNavigate, useBackState } from '@/lib/scroll-memory';
import { parseBoardUrlParams, shouldIngestOnNav } from '@/lib/board-url';
import { lineupView } from '@/lib/lineup-view';
import { readCity, readUserCity, resolveBoardCity, writeCity, writeUserCity } from '@/lib/city-pref';
import { armReconnect, createReconnectRetry, readJson } from '@/lib/client-fetch';
const MapView = dynamic(() => import('@/components/map-view').then((m) => m.MapView), {
  ssr: false,
  loading: () => <div className="flex h-full min-h-[50vh] items-center justify-center text-sm text-muted-foreground">Unfolding the map…</div>,
});

const EMPTY_FILTERS: FilterState = {
  category: '', categories: [], subTag: '', suburb: '', isFree: false, isLGBTI: false, dateFrom: '', dateTo: '', datePreset: ''
};
const CAT_KEY = 'se-categories-v1';
const FILTER_OWNER = 'outza-filter-owner';
const DAYS_AHEAD = 30;

export function HomeClient({ initialNow, initialBoard = null }: { initialNow: SydneyNow; initialBoard?: BoardSeed | null }) {
  // Board, Map and Saved are real addresses (/, /map, /saved) sharing this layout.
  // City is shared. Category, date and area filters are per view, so Music on the board does not filter the map.
  const router = useRouter();
  const view = viewForPath(usePathname()) ?? 'board';
  const goView = (v: 'board' | 'map' | 'saved') => router.push(v === 'board' ? '/' : `/${v}`);
  // Board choices are remembered so Back from an event returns to the same board and scroll spot.
  const [searchInput, setSearchInput] = useBackState('home:search', '');
  const [searchQuery, setSearchQuery] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  useEffect(() => {
    if (!showFilters) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setShowFilters(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showFilters]);
  const [lastRefresh, setLastRefresh] = useState<string | null>(null);
  // List and map share one filter set, one search and one date, so toggling views does not start again.
  const [filters, setFilters] = useBackState<FilterState>('home:filters', EMPTY_FILTERS);
  const [resultsView, setResultsViewState] = useState<'list' | 'board'>('list');
  const [focusId, setFocusId] = useState<string | null>(null);
  const [askRequest, setAskRequest] = useState<{ id: number; text: string } | null>(null);
  const askSeq = useRef(0);
  const [now, setNow] = useState<SydneyNow | null>(initialNow);
  const [day, setDay] = useBackState<string | null>('home:day', initialNow.date);
  // Land on what's on now. Full day stays on the Today chip, and ended rows stay hidden until "Show ended".
  const [timeWindow, setTimeWindow] = useBackState<TimeWindow>('home:window-v2', 'now');
  const [windowPinned, setWindowPinned] = useState(false);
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
  const [browseCount, setBrowseCount] = useState(0);
  const [searchHints, setSearchHints] = useState<string[]>([]);
  const [calOpen, setCalOpen] = useState(false);
  const [calMonth, setCalMonth] = useState<Date | undefined>(undefined);
  // The embedded filter menu: desktop popovers + full panel, mobile bar + panel.
  const [whenOpen, setWhenOpen] = useState(false);
  const [suburbOpen, setSuburbOpen] = useState(false);
  const [suburbQuery, setSuburbQuery] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const { saved } = useSaved();
  const { data: session, status: authStatus } = useSession();
  const userId = authStatus === 'authenticated' ? session?.user?.id ?? null : null;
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
  useEffect(() => {
    if (authStatus === 'loading') return;
    const owner = userId ?? '';
    let previous = '';
    try { previous = sessionStorage.getItem(FILTER_OWNER) ?? ''; } catch {}
    if (previous !== owner) {
      setFilters(EMPTY_FILTERS);
      // The board search is back-state too (E2E-30): without this, one
      // person's search text greets the next account in the same tab.
      // The debounced query is reset directly so the board does not
      // stay filtered by the previous account's search for a beat.
      setSearchInput('');
      setSearchQuery('');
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

  // The board's URL parameters (?q=, ?category=, ?date=, …) applied to
  // board state — one path for a document load and for an in-app
  // navigation, so a link means the same thing however it is arrived at.
  // `withCity` is set only for in-app navigations: on load the city
  // resolution effect above owns the city (its precedence and its store
  // write-backs are E2E-13-sensitive) and does not re-run in-app, while a
  // ?city= link wins outright in both arrivals.
  const applyUrlParams = (search: string, withCity: boolean) => {
    const parsed = parseBoardUrlParams(search);
    // Old ?view=map|saved links forward to their own addresses.
    if (parsed.view) router.replace(`/${parsed.view}`);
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
    applyUrlParams(window.location.search, false);
    try {
      const remembered = sessionStorage.getItem('vp-results-view');
      if (lineupView(remembered) === 'board') setResultsViewState('board');
    } catch {}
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

  const update = (p: Partial<FilterState>) => setFilters((f) => ({ ...f, ...p }));
  const advancedCount = [filters.subTag, filters.suburb, filters.dateFrom || filters.dateTo].filter(Boolean).length;
  const picked = knownCategories(Array.isArray(filters.categories) ? filters.categories : filters.category ? [filters.category] : []);

  const rememberView = (next: 'list' | 'map') => {
    if (next !== 'list') return;
    setResultsViewState('list');
    try { sessionStorage.setItem('vp-results-view', 'list'); } catch {}
    if (view === 'map') goView('board');
  };
  const rememberLineup = (next: 'list' | 'board') => {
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
      setFilters((f) => ({ ...f, dateFrom: range.from, dateTo: range.to, datePreset: '' }));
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
      subTag: f.subTag || '',
      dateFrom: f.dateFrom,
      dateTo: f.dateTo,
    });
    if (f.city) setCity(f.city);
    requestAnimationFrame(() => boardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const span = listSpan(day, filters.dateFrom, filters.dateTo);
  const mapFilters: FilterState = span ? { ...filters, dateFrom: span.from, dateTo: span.to } : filters;
  const weekend = today ? weekendRange(cityDef(city || DEFAULT_CITY)) : null;
  const planKey = filters.dateFrom && nextWeek && filters.dateFrom === nextWeek.from && filters.dateTo === nextWeek.to
    ? 'next'
    : day === today && timeWindow === 'evening' && !filters.dateFrom
      ? 'tonight'
      : day === today && timeWindow === 'all' && !filters.dateFrom
        ? 'today'
        : today && day === addDays(today, 1) && timeWindow === 'all' && !filters.dateFrom
          ? 'tomorrow'
          : weekend && filters.dateFrom === weekend.from && filters.dateTo === weekend.to && timeWindow === 'all'
            ? 'weekend'
            : '';
  const customDate = !!day && planKey !== 'today' && planKey !== 'tonight' && planKey !== 'weekend';
  const freshLine = `${lastRefresh ? `Updated ${new Date(lastRefresh).toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} · ` : ''}${cityResolved ? boardDisplayName(city || DEFAULT_CITY) : ''}`;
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
  const activeFilterCount = [
    picked.length ? 'types' : '',
    filters.subTag,
    filters.suburb,
    filters.isFree,
    filters.isLGBTI,
    whenActive ? 'when' : '',
  ].filter(Boolean).length;
  const whenSummary =
    filters.datePreset === 'weekend'
      ? 'This Weekend'
      : filters.datePreset === 'week'
        ? 'This Week'
        : filters.datePreset === 'month'
          ? 'This Month'
          : filters.dateFrom || filters.dateTo
            ? [filters.dateFrom ? shortDate(filters.dateFrom) : '', filters.dateTo ? shortDate(filters.dateTo) : '']
                .filter(Boolean)
                .join(' – ')
            : menuWhen === 'now'
              ? 'Now & next'
              : menuWhen === 'hour'
                ? 'Next 60 min'
                : menuWhen === 'evening'
                  ? 'Night'
                  : 'Full day';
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
  };
  const planChips: { key: 'today' | 'tonight' | 'tomorrow' | 'weekend' | 'next'; label: string; detail: string }[] = today ? [
    { key: 'today', label: 'Today', detail: shortDate(today) },
    { key: 'tonight', label: 'Tonight', detail: 'From 5pm' },
    { key: 'tomorrow', label: 'Tomorrow', detail: shortDate(addDays(today, 1)) },
    { key: 'weekend', label: 'Weekend', detail: weekend ? `${shortDate(weekend.from)} – ${shortDate(weekend.to)}` : 'Fri – Sun' },
    { key: 'next', label: 'Next week', detail: nextWeek ? `${shortDate(nextWeek.from)} – ${shortDate(nextWeek.to)}` : 'Next week' },
  ] : [];
  return (
    <div className={view === 'map' ? 'vp-map-screen min-h-screen bg-background text-foreground overflow-x-clip' : 'min-h-screen bg-background text-foreground overflow-x-clip'}>
      <Navbar savedCount={saved.length} />

      <main className={view === 'map' ? 'vp-map-main relative flex min-h-[calc(100dvh-var(--vp-header-offset)-var(--vp-bottom-nav-offset))] flex-col' : ''}>
        {view === 'board' ? (
          <div className="vp-wrap vp-page-top px-4 sm:px-6">
          <HeroCard
            priority
            image={cityHeroSrc(city)}
            title={<><span className="block">What’s on in</span><span className="vp-gradient-line block text-brand-gradient">{cityResolved ? `${boardDisplayName(city || DEFAULT_CITY)}.` : '…'}</span></>}
            lede={<p>{COPY.homeHero}</p>}
          >
            <div className="mt-5 grid gap-3 lg:grid-cols-[19rem_minmax(0,1fr)] lg:items-start">
              <CityPicker value={cityResolved ? (city || DEFAULT_CITY) : ''} onChange={setCity} onDark />
              <AiSearchBar city={cityResolved ? city : ''} cityPending={!cityResolved} resolveCity={resolveSearchCity} today={today} onShowAll={applyAiSearch} placeholder="Jazz Friday" queryRequest={askRequest} chips={false} goToPage />
            </div>
            <p className="relative mt-2 max-w-[var(--vp-measure)] text-xs text-white/80">Describe a vibe, a date, a place or a budget. Try “plan my Saturday” and I’ll line the night up in Ask.</p>
            <div className="vp-chip-row relative mt-4 flex flex-wrap gap-2">
              {[
                { label: 'Free', run: () => { update({ isFree: true }); rememberView('list'); requestAnimationFrame(() => boardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })); } },
                { label: 'Live music', run: () => { setFilters((f) => withCategories(f, ['Music'])); rememberView('list'); requestAnimationFrame(() => boardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })); } },
                { label: 'Date night', run: () => { setFilters((f) => withCategories(f, ['Food & Drink', 'Music', 'Arts & Culture', 'Nightlife'])); rememberView('list'); requestAnimationFrame(() => boardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })); } },
                { label: 'Family', run: () => { setFilters((f) => withCategories(f, ['Family'])); rememberView('list'); requestAnimationFrame(() => boardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })); } },
              ].map((chip) => (
                <Chip key={chip.label} onDark onClick={chip.run}>{chip.label}</Chip>
              ))}
            </div>
          </HeroCard>
          </div>
        ) : null}

        <div className={view === 'map' ? 'contents' : view === 'board' ? 'vp-wrap px-4 pt-hero sm:px-6' : 'vp-wrap vp-page-top px-4 sm:px-6'}>
        {/* The city-data surfaces mount only once the client resolution has
            run, so none of them can fetch or paint the Sydney seed's events
            under another city's heading in the meantime (E2E-13 fix-up). */}
        {view === 'board' && cityResolved && <FeaturedTurnstile city={city} />}
        {view === 'board' && cityResolved && (
          <HomeRails
            city={city}
            today={today}
            onSeeAll={(kind) => applyPlan(kind)}
            onShown={setRailIds}
            onSuburb={(suburb) => { setFilters((f) => ({ ...f, suburb })); rememberView('list'); requestAnimationFrame(() => boardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })); }}
          />
        )}
        {view === 'map' && (
          <div className="vp-wrap flex w-full flex-col px-4 pb-[calc(var(--vp-bottom-nav-offset)+0.75rem)] sm:px-6">
            <h1 className="sr-only">Map</h1>
            <div className="vp-map-toolbar flex shrink-0 flex-col gap-[var(--vp-card-gap)] bg-background py-[var(--vp-page-top)] sm:flex-row sm:items-center">
              <div className="w-full shrink-0 sm:w-[46%] sm:max-w-[19rem] lg:w-80 lg:max-w-none">
                <CityPicker value={cityResolved ? (city || DEFAULT_CITY) : ''} onChange={setCity} />
              </div>
              <div className="min-w-0 w-full sm:flex-1">
                <SearchField id="map-search" value={searchInput} onChange={setSearchInput} onClear={() => setSearchInput('')} placeholder="Search the map" label="Search events" />
              </div>
            </div>
              <MapView
                filters={mapFilters}
                searchQuery={searchQuery}
                city={city}
                bleed
                focusId={focusId}
                onSelect={setFocusId}
                chips={(
                  <>
                    <button type="button" onClick={() => setShowFilters(true)} aria-label="Filters" className={cn('inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-semibold', advancedCount ? 'border-primary text-primary' : 'border-border')}>
                      <SlidersHorizontal className="h-4 w-4" /> Filters
                      {advancedCount > 0 && <span className="font-mono text-xs">{advancedCount}</span>}
                    </button>
                    {planChips.map((chip) => (
                      <button key={chip.key} type="button" aria-pressed={planKey === chip.key} onClick={() => applyPlan(chip.key)} className={cn('inline-flex h-9 shrink-0 items-center whitespace-nowrap rounded-full px-3 text-sm font-semibold', planKey === chip.key ? 'bg-foreground text-background' : 'bg-muted text-foreground')}>{chip.label}</button>
                    ))}
                    <span aria-hidden className="mx-1 h-5 w-px shrink-0 self-center bg-border" />
                    <CategoryChip active={!picked.length} onClick={() => setFilters((f) => withCategories(f, []))} label="All" Icon={LayoutGrid} />
                    {CATEGORIES.map((c) => (
                      <CategoryChip key={c.name} active={picked.includes(c.name)} onClick={() => setFilters((f) => withCategories(f, picked.includes(c.name) ? picked.filter((n) => n !== c.name) : [...picked, c.name]))} label={c.name} Icon={categoryIcon(c.name)} color={c.color} />
                    ))}
                    <CategoryChip active={filters.isFree} onClick={() => update({ isFree: !filters.isFree })} label="Free" Icon={Ticket} />
                  </>
                )}
              />
          </div>
        )}

        {view === 'saved' && <SavedBoard today={today} nowMinutes={now?.minutes ?? 0} onBrowse={() => goView('board')} />}
        {view === 'board' && <div ref={boardRef} id="line-up" className="mb-10 scroll-mt-28 overflow-hidden rounded-3xl bg-card shadow-[var(--vp-shadow-md)]">
          {view === 'board' && (
            <div className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:justify-between sm:gap-3 sm:px-4">
              <div className="min-w-0">
                <h2 className="font-display text-h2">Browse everything</h2>
                <p className="mt-0.5 text-xs leading-tight text-muted-foreground" title={freshLine}>
                  {freshLine}
                </p>
              </div>
              <ViewToggle compact value={resultsView} label="Board, list or map" options={[{ key: 'board', text: 'Board', Icon: LayoutGrid }, { key: 'list', text: 'List', Icon: LayoutList }, { key: 'map', text: 'Map', Icon: MapPin }]} onChange={(next) => { if (next === 'map') { goView('map'); return } rememberLineup(next) }} />
            </div>
          )}
          {view === 'board' &&
          <>
              <FilterBar
                dates={[
                  { key: 'today', label: 'Day', pressed: planKey === 'today', onClick: () => applyPlan('today') },
                  { key: 'tonight', label: 'Night', pressed: planKey === 'tonight', onClick: () => applyPlan('tonight') },
                  { key: 'weekend', label: 'Weekend', pressed: planKey === 'weekend', onClick: () => applyPlan('weekend') },
                ]}
                picker={(
                  <Popover modal open={calOpen} onOpenChange={(open) => {
                    setCalOpen(open);
                    if (open) {
                      const iso = filters.dateFrom || day;
                      if (iso) setCalMonth(new Date(`${iso}T12:00:00`));
                    }
                  }}>
                    <PopoverTrigger asChild>
                      <button type="button" aria-pressed={customDate} className={filterChipClass(customDate)}>
                        <CalendarDays className="h-4 w-4" /> {customDate && day ? shortDate(day) : 'Pick a date'}
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar
                        mode="single"
                        month={calMonth}
                        onMonthChange={setCalMonth}
                        selected={day ? new Date(`${day}T12:00:00`) : undefined}
                        disabled={today ? { before: new Date(`${today}T00:00:00`) } : undefined}
                        onSelect={(d) => {
                          if (!d) return;
                          const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                          setDay(iso);
                          pinWindow('all');
                          setFilters((f) => ({ ...f, dateFrom: '', dateTo: '', datePreset: '' }));
                          setCalOpen(false);
                        }}
                        initialFocus />
                    </PopoverContent>
                  </Popover>
                )}
                searchId="board-search"
                searchValue={searchInput}
                onSearch={setSearchInput}
                onClear={() => setSearchInput('')}
                searchPlaceholder="Search events or venues"
                searchLabel="Quick search by event, artist, venue or keyword"
                searchList="quick-search-hints"
                searchExtra={(
                  <datalist id="quick-search-hints">
                    {searchHints.map((title) => <option key={title} value={title} />)}
                  </datalist>
                )}
              >
                <CategoryChip active={!picked.length} onClick={() => setFilters((f) => withCategories(f, []))} label="All" Icon={LayoutGrid} />
                {CATEGORIES.map((c) => (
                  <CategoryChip key={c.name} active={picked.includes(c.name)} onClick={() => setFilters((f) => withCategories(f, picked.includes(c.name) ? picked.filter((n) => n !== c.name) : [...picked, c.name]))} label={c.name} Icon={categoryIcon(c.name)} color={c.color} />
                ))}
                <ToggleChip active={filters.isFree} onClick={() => update({ isFree: !filters.isFree })} label="Free" />
              </FilterBar>

              {/* The filters, embedded in the section: a dropdown chip row on
                  desktop. The drawer is retired here — it still serves the map. */}
              <div className="mt-2.5 hidden flex-wrap items-center gap-2 px-3 sm:px-4 md:flex">
                <button
                  type="button"
                  onClick={() => setPanelOpen((open) => !open)}
                  aria-expanded={panelOpen}
                  className="inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-muted px-3 text-sm font-medium text-foreground transition-colors hover:bg-muted/80"
                >
                  <SlidersHorizontal className="h-4 w-4" aria-hidden />
                  Filters
                  {activeFilterCount > 0 && (
                    <span className="rounded-full bg-primary px-1.5 py-0.5 text-xs font-semibold leading-none text-on-primary">
                      {activeFilterCount}
                    </span>
                  )}
                  {panelOpen ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
                </button>
                <Popover open={whenOpen} onOpenChange={setWhenOpen}>
                  <PopoverTrigger asChild>
                    <MenuChip active={whenActive}>
                      When: {whenSummary}
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                    </MenuChip>
                  </PopoverTrigger>
                  <PopoverContent align="start" sideOffset={8} className="w-[330px] rounded-2xl bg-card p-4 text-card-foreground shadow-xl">
                    <WhenMenu
                      filters={filters}
                      onChange={setFilters}
                      when={menuWhen}
                      onWhen={applyMenuWhen}
                      separated
                      onPick={() => setWhenOpen(false)}
                    />
                  </PopoverContent>
                </Popover>
                <Popover open={suburbOpen} onOpenChange={setSuburbOpen}>
                  <PopoverTrigger asChild>
                    <MenuChip active={!!filters.suburb}>
                      {filters.suburb ? `Suburb: ${filters.suburb}` : 'Suburb'}
                      <ChevronDown className="h-3.5 w-3.5" aria-hidden />
                    </MenuChip>
                  </PopoverTrigger>
                  <PopoverContent align="start" sideOffset={8} className="w-[460px] max-w-[calc(100vw-2rem)] rounded-2xl bg-card p-4 text-card-foreground shadow-xl">
                    <div className="mb-3 flex h-10 items-center gap-2 rounded-full bg-muted px-3.5">
                      <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                      <input
                        value={suburbQuery}
                        onChange={(e) => setSuburbQuery(e.target.value)}
                        placeholder="Search suburbs or areas"
                        aria-label="Search suburbs or areas"
                        className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
                      />
                    </div>
                    <div className="max-h-[min(65vh,540px)] overflow-y-auto pr-1">
                      <AreaMenu
                        city={city}
                        value={filters.suburb}
                        query={suburbQuery}
                        sm
                        onPick={(v) => {
                          update({ suburb: v });
                          setSuburbOpen(false);
                          setSuburbQuery('');
                        }}
                      />
                    </div>
                  </PopoverContent>
                </Popover>
                <MenuChip active={filters.isLGBTI} onClick={() => update({ isLGBTI: !filters.isLGBTI })}>
                  LGBTIQ+
                </MenuChip>
                <div className="flex-1" />
                {activeFilterCount > 0 ? <ResetFiltersButton onClick={resetAllFilters} /> : null}
              </div>

              {picked.length === 1 &&
            <div className="flex gap-1.5 overflow-x-auto px-3 py-2 [scrollbar-width:none] sm:px-4">
                  {(CATEGORIES.find((c) => c.name === picked[0])?.subTags ?? []).map((t) =>
              <button
                key={t}
                onClick={() => update({ subTag: filters.subTag === t ? '' : t })}
                className={cn('shrink-0 rounded-full px-2.5 py-1 text-xs transition-colors', filters.subTag === t ? 'bg-foreground text-background' : 'bg-muted text-muted-foreground hover:text-foreground')}>
                
                      {t}
                    </button>
              )}
                </div>
            }

              {panelOpen ? (
                <div className="mx-3 mt-3 hidden sm:mx-4 md:block">
                  <FilterMenuPanel
                    filters={filters}
                    onChange={setFilters}
                    when={menuWhen}
                    onWhen={applyMenuWhen}
                    city={city}
                    activeCount={activeFilterCount}
                    onReset={resetAllFilters}
                  />
                </div>
              ) : null}

              {/* On a phone the menu rests as a slim bar and expands into the same panel. */}
              {!mobileFiltersOpen ? (
                <div className="mt-2 flex items-center gap-2 border-t border-border px-3 py-2.5 md:hidden">
                  <button
                    type="button"
                    onClick={() => setMobileFiltersOpen(true)}
                    aria-expanded={false}
                    className="inline-flex items-center gap-2 text-sm font-semibold text-foreground"
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <SlidersHorizontal className="h-4 w-4" aria-hidden />
                      Filters
                    </span>
                    <ActiveBadge count={activeFilterCount} />
                  </button>
                  <div className="flex-1" />
                  {activeFilterCount > 0 ? <ResetFiltersButton onClick={resetAllFilters} /> : null}
                  <button
                    type="button"
                    onClick={() => setMobileFiltersOpen(true)}
                    aria-label="Expand filters"
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <ChevronDown className="h-4 w-4" aria-hidden />
                  </button>
                </div>
              ) : (
                <div className="px-3 pt-2.5 md:hidden">
                  <FilterMenuPanel
                    filters={filters}
                    onChange={setFilters}
                    when={menuWhen}
                    onWhen={applyMenuWhen}
                    city={city}
                    activeCount={activeFilterCount}
                    onReset={resetAllFilters}
                    onCollapse={() => setMobileFiltersOpen(false)}
                  />
                </div>
              )}
            </>
          }

          {view === 'board' && cityResolved &&
          <>
          <EventList
            layout={resultsView}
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
            activeId={focusId}
            excludeIds={boardOpen || searchQuery ? [] : railIds}
            previewLimit={boardOpen ? undefined : 8}
            onListedCount={setBrowseCount} />
          {(boardOpen || browseCount >= 4) && <div className="flex justify-center border-t border-border px-4 py-3">
            <button type="button" onClick={() => setBoardOpen((open) => !open)} className="h-10 rounded-full bg-primary px-5 text-sm font-semibold text-primary-foreground">
              {boardOpen ? 'Show the short list' : `See all ${browseCount} events`}
            </button>
          </div>}
          </>
          }
        </div>}
        </div>
      </main>

      {/* Filters drawer */}
      {showFilters && <PageScrollLock />}
      {showFilters &&
      <div className="fixed inset-0 z-[60]">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowFilters(false)} />
          <div className="absolute inset-x-0 bottom-0 max-h-[min(85dvh,40rem)] overflow-auto rounded-t-[var(--vp-radius-xl)] border-t border-border bg-background p-4 pb-[calc(var(--vp-bottom-nav-offset)+1rem)] md:inset-y-0 md:bottom-auto md:left-auto md:right-0 md:max-h-none md:w-full md:max-w-[380px] md:rounded-none md:border-l md:border-t-0 md:pb-4">
            <FilterPanel
              filters={filters}
              onChange={setFilters}
              onClose={() => setShowFilters(false)}
              isMobile
              areas={filterAreasForCity(city)}
              groups={areaGroupLabels(city)}
              when={day === today ? timeWindow : ''}
              onWhen={(w) => {
                if (!today) return;
                setDay(today);
                setWindowPinned(true);
                setFilters((f) => ({ ...f, dateFrom: '', dateTo: '', datePreset: '' }));
                pinWindow(w);
                setShowFilters(false);
                requestAnimationFrame(() => boardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
              }}
            />
          </div>
        </div>
      }

    </div>);

}

function ToggleChip({ active, onClick, label }: {active: boolean;onClick: () => void;label: string;}) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        'inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-sm transition-colors',
        active ? 'bg-foreground font-semibold text-background' : 'bg-muted font-medium hover:bg-muted/80'
      )}>
      
      {active && <Check className="w-3.5 h-3.5" aria-hidden />}
      {label}
    </button>);

}