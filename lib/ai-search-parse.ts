import { CATEGORIES, areasForCity } from '@/lib/categories'
import { boardCityForPlace, CITIES, CITY_NAMES, KNOWN_CITY_DEFS } from '@/lib/cities'
import { NON_PLURAL_WORDS } from '@/lib/search-fold'

function addDays(key: string, n: number): string {
  const d = new Date(`${key}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

const MAX_DAYS = 60
const EXPLICIT_HORIZON_DAYS = 366 * 10
const CAT_NAMES = CATEGORIES.map((c) => c.name)
const TIMES = ['morning', 'afternoon', 'evening', 'any'] as const
type TimeOfDay = (typeof TIMES)[number]

export interface AiFilters {
  dateFrom: string
  dateTo: string
  category: string
  isFree: boolean
  maxPrice: number | null
  lgbtiq: boolean
  timeOfDay: TimeOfDay
  suburb: string
  subTag: string
  /** True when the person asked for paid events, so free listings stay out. */
  paidOnly: boolean
  keywords: string[]
  soon: boolean
  /** City named in the query. Empty when the query did not name one (the page city still applies). */
  city: string
  /** "near me" / "nearby" — needs the browser's location, not the board city. */
  nearMe: boolean
  /** True only when the person picked a category (the vibe control). Inferred topics stay soft. */
  categoryStrict: boolean
  /** Place named in the query that VibePeep does not cover. Absent when none was named. */
  uncoveredPlace?: string
  /** True when the query asked for a past period. The span is the coming weekend, answered under a note saying so. */
  pastIntent?: boolean
  /** True when the query itself named its dates (an explicit range, a named month, "this week", a weekday…), as opposed to the parser's default window. Recorded by the parser so a consumer can tell an explicit range that happens to equal the default window from no dates mentioned at all. Absent/false when not explicit. */
  explicitDates?: boolean
}

const GENERIC = new Set(['live', 'music', 'live music', 'event', 'events', 'things', 'fun', 'stuff', 'show', 'shows', 'activities', 'followed', 'following', 'then', 'afterwards', 'after', 'before', 'plus', 'nearby', 'plan'])
const SOFT = new Set(['upcoming', 'coming', 'soon', 'later', 'future', 'year', 'years'])
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const clean = (s: unknown, n = 40) => (typeof s === 'string' ? s.replace(/[^\p{L}\p{N} '&-]/gu, '').trim().slice(0, n) : '')

const MONTH_FULL: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, june: 6, july: 7, august: 8,
  september: 9, october: 10, november: 11, december: 12,
}
const MONTH_ABBR: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12, may: 5,
}
const MONTH_TOKEN = [...Object.keys(MONTH_FULL), ...Object.keys(MONTH_ABBR), 'may'].sort((a, b) => b.length - a.length).join('|')

function ymd(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}
function monthNum(name: string): number | null {
  const k = name.toLowerCase()
  return MONTH_FULL[k] ?? MONTH_ABBR[k] ?? null
}
function validDay(y: number, m: number, d: number): string | null {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null
  return ymd(y, m, d)
}
function monthBounds(y: number, m: number): { from: string; to: string } | null {
  if (m < 1 || m > 12 || y < 2000 || y > 2100) return null
  return { from: ymd(y, m, 1), to: ymd(y, m, daysInMonth(y, m)) }
}

interface Span { from: string; to: string; start: number; end: number; kind: 'when' | 'year' | 'open'; month?: number }

function overlaps(spans: Span[], start: number, end: number) {
  return spans.some((s) => start < s.end && end > s.start)
}

/** Next occurrence of a month when the query did not name a year. */
function inferYear(month: number, today: string, hinted: number | null): number {
  if (hinted) return hinted
  const y = Number(today.slice(0, 4))
  const m = Number(today.slice(5, 7))
  const dim = daysInMonth(y, month)
  if (month < m || (month === m && dim < Number(today.slice(8, 10)))) return y + 1
  return y
}

/**
 * Explicit calendar language: a year, a month, or a date. Relative words
 * ("upcoming", "tonight") are not explicit and must not replace these.
 */
export function extractExplicitRange(q: string, today: string): { from: string; to: string } | null {
  const spans: Span[] = []
  const take = (re: RegExp, build: (m: RegExpExecArray) => { from: string; to: string; kind?: Span['kind']; month?: number } | null) => {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(q))) {
      const start = m.index
      const end = start + m[0].length
      if (overlaps(spans, start, end)) continue
      const built = build(m)
      if (!built) continue
      spans.push({ from: built.from, to: built.to, start, end, kind: built.kind ?? 'when', month: built.month })
    }
  }

  const monthYear = (monthName: string, year: string, day?: string, endDay?: string) => {
    const month = monthNum(monthName)
    const y = Number(year)
    if (!month) return null
    if (day) {
      const from = validDay(y, month, Number(day))
      const to = validDay(y, month, Number(endDay ?? day))
      if (!from || !to) return null
      return { from: from <= to ? from : to, to: from <= to ? to : from }
    }
    const bounds = monthBounds(y, month)
    return bounds ? { ...bounds } : null
  }

  // "3-10 January 2027" / "3 to 10 January 2027"
  take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s*(?:-|–|—|\\bto\\b)\\s*(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_TOKEN})\\s+(20\\d{2})\\b`, 'gi'), (m) => monthYear(m[3], m[4], m[1], m[2]))
  take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_TOKEN})\\s+(20\\d{2})\\b`, 'gi'), (m) => monthYear(m[2], m[3], m[1]))
  take(new RegExp(`\\b(${MONTH_TOKEN})\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,)?\\s+(20\\d{2})\\b`, 'gi'), (m) => monthYear(m[1], m[3], m[2]))
  take(new RegExp(`\\b(${MONTH_TOKEN})\\s+(20\\d{2})\\b`, 'gi'), (m) => monthYear(m[1], m[2]))
  take(/\b(20\d{2})-(\d{2})-(\d{2})\b/g, (m) => {
    const day = validDay(Number(m[1]), Number(m[2]), Number(m[3]))
    return day ? { from: day, to: day } : null
  })
  take(/\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/g, (m) => {
    const day = validDay(Number(m[3]), Number(m[2]), Number(m[1]))
    return day ? { from: day, to: day } : null
  })
  // "7 Nov" / "14 November" is that day, not the whole month. Year is inferred.
  take(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_TOKEN})\\b(?!\\s*,?\\s*20\\d{2})`, 'gi'), (m) => {
    const month = monthNum(m[2])
    if (!month) return null
    const day = validDay(inferYear(month, today, null), month, Number(m[1]))
    return day ? { from: day, to: day } : null
  })
  take(new RegExp(`\\b(${MONTH_TOKEN})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*,?\\s*20\\d{2})`, 'gi'), (m) => {
    const month = monthNum(m[1])
    if (!month) return null
    const day = validDay(inferYear(month, today, null), month, Number(m[2]))
    return day ? { from: day, to: day } : null
  })
  // Month without a year glued to it ("in January", "January" in "January in 2027").
  take(new RegExp(`\\b(?:in|this|next|during)\\s+(${MONTH_TOKEN})\\b(?!\\s+\\d)`, 'gi'), (m) => {
    const month = monthNum(m[1])
    return month ? { from: '', to: '', kind: 'open', month } : null
  })
  take(new RegExp(`\\b(${Object.keys(MONTH_FULL).join('|')})\\b(?!\\s+\\d)`, 'gi'), (m) => {
    const month = monthNum(m[1])
    return month ? { from: '', to: '', kind: 'open', month } : null
  })
  take(/(?<!\$)\b(20\d{2})\b/g, (m) => ({ from: `${m[1]}-01-01`, to: `${m[1]}-12-31`, kind: 'year' }))

  const yearsInQuery = [...q.matchAll(/(?<!\$)\b(20\d{2})\b/g)].map((m) => Number(m[1]))
  const distinctYears = [...new Set(yearsInQuery)]
  const hint = distinctYears.length === 1 ? distinctYears[0] : null

  const resolved: { from: string; to: string }[] = []
  for (const s of spans) {
    if (s.kind === 'year') continue
    if (s.kind === 'open' && s.month) {
      const bounds = monthBounds(inferYear(s.month, today, hint), s.month)
      if (bounds) resolved.push(bounds)
      continue
    }
    if (s.from && s.to) resolved.push({ from: s.from, to: s.to })
  }

  if (!resolved.length && distinctYears.length === 1) return { from: `${distinctYears[0]}-01-01`, to: `${distinctYears[0]}-12-31` }
  if (!resolved.length && distinctYears.length >= 2) {
    const sorted = [...distinctYears].sort((a, b) => a - b)
    return { from: `${sorted[0]}-01-01`, to: `${sorted[sorted.length - 1]}-12-31` }
  }
  if (!resolved.length && /\bnext year\b/i.test(q)) {
    const y = Number(today.slice(0, 4)) + 1
    return { from: `${y}-01-01`, to: `${y}-12-31` }
  }
  if (!resolved.length && /\bthis year\b/i.test(q)) {
    const y = Number(today.slice(0, 4))
    return { from: `${y}-01-01`, to: `${y}-12-31` }
  }
  if (!resolved.length) return null
  const from = resolved.map((s) => s.from).sort()[0]
  const to = resolved.map((s) => s.to).sort().at(-1) as string
  return { from, to }
}

export function cityInQuery(q: string): string {
  const cities = [...CITIES].sort((a, b) => b.name.length - a.name.length)
  for (const c of cities) {
    const name = c.name.toLowerCase().replace(/ /g, '\\s+')
    if (new RegExp(`(^|[^a-z])${name}([^a-z]|$)`, 'i').test(q)) return c.name
  }
  return ''
}

/** Known places with no board of their own (Newcastle, Wollongong). */
const FOLDED_PLACE_NAMES = KNOWN_CITY_DEFS.filter((c) => !CITY_NAMES.includes(c.name)).map((c) => c.name)

/**
 * A folded-in place named in the query. It is not a board, so it can never be
 * the search city itself: it resolves to its board city (boardCityForPlace)
 * and stays as the area focus. Left unrecognised it survived as a keyword,
 * which ANDed the search down to nothing — "gigs in Newcastle" matched no
 * Sydney listing because no listing's text had to say "Newcastle".
 */
export function foldedPlaceInQuery(q: string): string {
  const places = [...FOLDED_PLACE_NAMES].sort((a, b) => b.length - a.length)
  for (const name of places) {
    const body = name.toLowerCase().replace(/ /g, '\\s+')
    if (new RegExp(`(^|[^a-z])${body}([^a-z]|$)`, 'i').test(q)) return name
  }
  return ''
}

/** Friday–Sunday, or from today through Sunday once the weekend has started. Same span as weekendRange. */
function weekend(today: string): [string, string] {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay()
  if (dow === 0) return [today, today]
  if (dow === 6) return [today, addDays(today, 1)]
  if (dow === 5) return [today, addDays(today, 2)]
  const fri = addDays(today, 5 - dow)
  return [fri, addDays(fri, 2)]
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')
}

/** Longest known suburb in the query. A name that belongs to one city also names that city. */
function suburbHit(q: string): { suburb: string; city: string } | null {
  const hits: { suburb: string; city: string }[] = []
  // Folded-in places keep area lists too (Hamilton is Newcastle's), so their
  // suburbs are looked up as well — the city a hit names is the board the
  // place belongs to, since the place itself is not a board.
  for (const c of [...CITY_NAMES, ...FOLDED_PLACE_NAMES]) {
    for (const area of areasForCity(c)) {
      if (/^cbd$/i.test(area)) continue
      if (new RegExp(`\\b${escapeRe(area)}\\b(?!\\s+(?:st|street|rd|road|ave|avenue|ln|lane|dr|drive)\\b)`, 'i').test(q)) hits.push({ suburb: area, city: boardCityForPlace(c) ?? c })
    }
  }
  if (!hits.length) return null
  hits.sort((a, b) => b.suburb.length - a.suburb.length)
  const top = hits[0]
  const same = hits.filter((h) => h.suburb.toLowerCase() === top.suburb.toLowerCase())
  const cities = new Set(same.map((h) => h.city))
  return { suburb: top.suburb, city: cities.size === 1 ? top.city : '' }
}

/**
 * Major places VibePeep does not cover, named so an ask about one can be
 * answered honestly instead of silently substituting the board city.
 * Deliberately conservative: a place is listed only when it is not a
 * catalogue city, not a folded place (KNOWN_CITY_DEFS), and not a suburb
 * or area of a covered city — and even then it only counts in a place
 * position (see uncoveredPlaceInQuery). Hamilton is left out on purpose:
 * it is also a Newcastle suburb on the Sydney board, and the covered
 * reading wins. Byron Bay is listed: it belongs to none of the covered
 * sets, so its events are not on any board.
 */
const UNCOVERED_PLACES = [
  'Auckland', 'Wellington', 'Christchurch', 'Dunedin', 'Tauranga', 'Napier', 'Whangarei', 'Rotorua',
  'Palmerston North', 'New Plymouth', 'Invercargill', 'Queenstown', 'Gisborne', 'Whanganui',
  'Geelong', 'Cairns', 'Townsville', 'Toowoomba', 'Ballarat', 'Bendigo', 'Launceston', 'Albury',
  'Wagga Wagga', 'Coffs Harbour', 'Dubbo', 'Tamworth', 'Alice Springs', 'Broome', 'Byron Bay',
  'Sunshine Coast', 'Mackay', 'Rockhampton', 'Bunbury', 'Geraldton', 'Port Macquarie', 'Hervey Bay',
  'Mildura', 'Shepparton', 'Gladstone',
]

/** Folded places (Newcastle, Wollongong) are covered: they resolve onto the Sydney board. */
const FOLDED_PLACES = KNOWN_CITY_DEFS.filter((c) => !CITY_NAMES.includes(c.name)).map((c) => c.name)

/**
 * The uncovered places an ask names, in longest-first order — empty when
 * it names none, including when it names a covered place instead.
 * Detection lives in the parser because it is the only stage that sees
 * the raw words. A covered place named anywhere wins (catalogue city,
 * folded place, or a known suburb/area); an uncovered one only counts
 * in a place position — after "in"/"near", opening the query, or
 * closing it — so a venue or artist that merely carries a place's name
 * mid-sentence is not flagged. The closing position carries the same
 * left boundary as the folded-place check above, and a compound name
 * ("Mount Wellington") is a landmark, not the place being asked about.
 * Every match is collected, not just the first: the note names one
 * place, but the words of all of them must leave the keywords.
 */
export function uncoveredPlacesInQuery(q: string): string[] {
  if (cityInQuery(q) || suburbHit(q)) return []
  for (const name of FOLDED_PLACES) {
    if (new RegExp(`(^|[^a-z])${escapeRe(name)}([^a-z]|$)`, 'i').test(q)) return []
  }
  const s = q.toLowerCase()
  const places = [...UNCOVERED_PLACES].sort((a, b) => b.length - a.length)
  const found: string[] = []
  for (const place of places) {
    const body = escapeRe(place.toLowerCase())
    const m = new RegExp(`(?:^|\\bin\\s+|\\bnear\\s+)${body}(?![a-z])|(^|[^a-z])${body}(?![a-z])[\\s?!.,]*$`).exec(s)
    if (!m) continue
    // Closing position only (the boundary group participated): a place
    // name riding on a compound-name prefix is the compound, not the place.
    if (m[1] !== undefined && /\b(?:mount|mt)\s+$/.test(s.slice(0, m.index + m[1].length))) continue
    found.push(place)
  }
  return found
}

/** The uncovered place an ask names, or '' when it names none. */
export function uncoveredPlaceInQuery(q: string): string {
  return uncoveredPlacesInQuery(q)[0] ?? ''
}

const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const
const DATE_WORDS = new Set([
  'next', 'week', 'weeks', 'month', 'night', 'nights', 'christmas', 'xmas', 'saturday', 'sunday',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'tonight', 'today', 'tomorrow', 'weekend',
  'morning', 'afternoon', 'evening',
])

/** Common misspellings and names for the same thing, applied before the rules run. */
export function correctQueryTypos(q: string): string {
  return q
    .replace(/\bmarkts\b/gi, 'markets')
    .replace(/\bcomdey\b/gi, 'comedy')
    .replace(/\bjaz\b/gi, 'jazz')
    .replace(/\bbazaars?\b/gi, 'market')
    .replace(/\bmakers\s+markets?\b/gi, 'markets')
}

function stemKeyword(w: string): string {
  if (w === 'markets' || w === 'markts') return 'market'
  if (w === 'comedian' || w === 'comedians' || w === 'comdey') return 'comedy'
  if (w === 'exhibitions') return 'exhibition'
  if (w === 'theatres' || w === 'theaters' || w === 'theater') return 'theatre'
  if (w === 'festivals') return 'festival'
  return singularise(w)
}

/**
 * -ie bases whose plurals end in the same ties/dies suffix as the -y plurals
 * (foodies alongside ladies). Suffix rules cannot tell the two families
 * apart, and the -y conversion mangles these: foodies → foody is a substring
 * of neither "Foodie" nor "Foodies", so the needle would match nothing at
 * all. These stem to the -ie singular instead, which titles carry in both
 * forms. Only words the -y rule actually mangles are listed — groupies,
 * selfies and hippies miss the ties/dies suffix, keep their plural form, and
 * their plural needle still hits plural titles.
 */
const IE_PLURALS: Record<string, string> = {
  foodies: 'foodie',
  indies: 'indie',
  ties: 'tie',
  oldies: 'oldie',
  goodies: 'goodie',
  besties: 'bestie',
  tradies: 'tradie',
}

/**
 * Ordinary plurals: nightclubs → nightclub, sets → set, gigs → gig, concerts → concert.
 * The SQL match is a substring scan, so the needle has to be the singular a title
 * actually carries — "nightclubs" never appears inside "Nightclub".
 * Words that merely end in "s" are left alone: glass, bass (ss), chorus, status (us),
 * paris, tennis (is), canvas (as). And a stem that is not a word (movies → movi)
 * matches nothing at all, so -ies words outside the -y plurals keep their plural form.
 */
function singularise(w: string): string {
  if (NON_PLURAL_WORDS.has(w)) return w
  if (w.length <= 3 || !w.endsWith('s')) return w
  if (/(?:ss|us|is|as)$/.test(w)) return w
  if (w.endsWith('ies')) {
    const ie = IE_PLURALS[w]
    if (ie) return ie
    if (/(?:ties|dies)$/.test(w)) return `${w.slice(0, -3)}y`
    return w
  }
  if (/(?:ches|shes|xes|sses)$/.test(w)) return w.slice(0, -2)
  return w.slice(0, -1)
}

function nextWeekday(today: string, target: number): string {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay()
  const delta = (target - dow + 7) % 7
  return addDays(today, delta)
}

function hasTerm(haystack: string, term: string): boolean {
  const body = term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+')
  return new RegExp(`(?:^|[^a-z0-9])${body}(?:[^a-z0-9]|$)`).test(haystack)
}

function categoryFromQuery(s: string): { category: string; subTag: string } {
  if (/\b(films?|movies?|cinema|screenings?|documentary|documentaries)\b/.test(s)) return { category: 'Arts & Culture', subTag: 'Film' }
  if (/\bworkshops?\b/.test(s)) return { category: 'Business', subTag: 'Workshop' }
  if (/\b(exhibitions?|gallery|galleries)\b/.test(s)) return { category: 'Arts & Culture', subTag: 'Exhibition' }
  if (/\b(comedy|comedian)\b/.test(s)) return { category: 'Arts & Culture', subTag: 'Comedy' }
  let best: { category: string; tag: string; len: number } | null = null
  for (const cat of CATEGORIES) {
    const head = cat.name.toLowerCase()
    if (hasTerm(s, head) && (!best || head.length > best.len)) best = { category: cat.name, tag: '', len: head.length }
    for (const tag of cat.subTags) {
      const t = tag.toLowerCase()
      if (/^markets?$/.test(t) || t === 'festival' || t === 'party' || t === 'cultural') continue
      if (hasTerm(s, t) && (!best || t.length > best.len)) best = { category: cat.name, tag, len: t.length }
      // Slashed tags ("Electronic/EDM", "Folk/Acoustic") are never typed in
      // full — a person asks for "electronic music" or "folk gigs" — so
      // either side of the slash, typed on its own, names the same tag.
      if (t.includes('/')) {
        for (const part of t.split('/')) {
          if (part.length >= 3 && hasTerm(s, part) && (!best || part.length > best.len)) best = { category: cat.name, tag, len: part.length }
        }
      }
    }
  }
  if (/\bblues\b/.test(s)) return { category: 'Music', subTag: best?.tag && best.category === 'Music' ? best.tag : '' }
  if (/\b(gig|band|concert|live music)\b/.test(s)) return { category: 'Music', subTag: best?.tag && best.category === 'Music' ? best.tag : '' }
  return best ? { category: best.category, subTag: best.tag } : { category: '', subTag: '' }
}

export function fallbackParse(q: string, today: string) {
  q = correctQueryTypos(q)
  const s = q.toLowerCase()
  const out: Record<string, unknown> = { keywords: [] as string[], explicitDates: false, city: '', subTag: '', paidOnly: false, categoryStrict: false }
  const range = extractExplicitRange(q, today)
  const weekday = s.match(/\b(?:on\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?:\s+night)?\b/)
  // Past asks — "last weekend", "last Friday", or a named range that has
  // already ended — are answered with the coming weekend under a flag,
  // never by quietly rewriting the dates: only upcoming events are
  // listed, and the route shows the note that says so. A named range
  // that is still running or still to come wins over the phrase. Two
  // shapes are deliberately NOT past asks: bare "yesterday" and
  // "last night" / "last <weekday> night" are event titles as often as
  // they are dates ("Yesterday Once More", "Last Night of the Proms",
  // "Last Friday Night"), and firing on them would also stop their
  // words out of the keywords and gut the title search — so they search
  // as titles over the normal window instead. "last <weekday>" bare
  // still fires: it is a date, not a title.
  const pastPhrase = /\blast\s+(?:weekend|week|(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)(?!\s+night\b))\b|\bweekend\s+just\s+(?:gone|passed)\b/.test(s)
  if (range && range.to >= today) {
    out.dateFrom = range.from
    out.dateTo = range.to
    out.explicitDates = true
  } else if (range || pastPhrase) {
    const [from, to] = weekend(today)
    out.dateFrom = from
    out.dateTo = to
    out.explicitDates = true
    out.pastIntent = true
  } else if (/\b(christmas|xmas)\b/.test(s)) {
    const y = Number(today.slice(0, 4))
    const thisYear = `${y}-12-25`
    out.dateFrom = out.dateTo = thisYear >= today ? thisYear : `${y + 1}-12-25`
    out.explicitDates = true
  } else if (/\b(nye|new year'?s eve)\b/.test(s)) {
    const y = Number(today.slice(0, 4))
    const thisYear = `${y}-12-31`
    const year = thisYear >= today ? y : y + 1
    out.dateFrom = out.dateTo = `${year}-12-31`
    out.explicitDates = true
  } else if (/\btonight\b/.test(s)) {
    out.dateFrom = out.dateTo = today
    out.timeOfDay = 'evening'
  } else if (/\btoday\b/.test(s)) out.dateFrom = out.dateTo = today
  else if (/\btomorrow\b/.test(s)) out.dateFrom = out.dateTo = addDays(today, 1)
  else if (/\bnext\s+weekend\b/.test(s)) {
    const [from, to] = weekend(today)
    out.dateFrom = addDays(from, 7)
    out.dateTo = addDays(to, 7)
    out.explicitDates = true
  } else if (/\bthis\s+week\b/.test(s)) {
    out.dateFrom = today
    out.dateTo = addDays(today, 6)
    out.explicitDates = true
  } else if (/\bnext\s+week\b/.test(s)) {
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay()
    const toMonday = ((8 - dow) % 7) || 7
    out.dateFrom = addDays(today, toMonday)
    out.dateTo = addDays(String(out.dateFrom), 6)
    out.explicitDates = true
  } else if (/\bthis\s+month\b/.test(s)) {
    const bounds = monthBounds(Number(today.slice(0, 4)), Number(today.slice(5, 7)))
    if (bounds) { out.dateFrom = bounds.from; out.dateTo = bounds.to; out.explicitDates = true }
  } else if (weekday) {
    const target = WEEKDAY_NAMES.indexOf(weekday[1] as (typeof WEEKDAY_NAMES)[number])
    out.dateFrom = out.dateTo = nextWeekday(today, target)
    if (/\bnight\b/.test(weekday[0])) out.timeOfDay = 'evening'
    out.explicitDates = true
  } else if (/\bweekend\b/.test(s)) [out.dateFrom, out.dateTo] = weekend(today)
  if (/\bfree\b/.test(s)) out.isFree = true
  else if (/\bpaid\b/.test(s)) out.paidOnly = true
  if (/\b(lgbt\w*|queers?|gays?|prides?|lesbians?)\b/.test(s)) out.lgbtiq = true
  const money = s.match(/(?:under|below|less than)\s*\$?(\d+)/)
  if (money) out.maxPrice = Number(money[1])
  // "cheap" is a budget too (audit v4 C3): it used to be parsed by
  // nobody, so the constraint vanished silently. It takes the site's
  // own low budget tier — the hints' budget vocabulary is free | 30 |
  // 75 — and the sheet's understood-chips show it as "Under $30", so
  // the interpretation is visible rather than silent.
  if (out.maxPrice == null && /\bcheap\b/.test(s)) out.maxPrice = 30
  const dateNight = /\bdate night\b/.test(s)
  if (dateNight) {
    out.timeOfDay = 'evening'
    if (out.maxPrice == null) out.maxPrice = 80
  }
  // Time-of-day words are filters, not text needles: "markets in the
  // morning" asks for morning markets, and "free afternoon" is the
  // preset chip's own words. Left as keywords they ANDed the search
  // onto the handful of listings whose titles happen to say the word.
  // The route's SQL windows and post-filters for all three already exist.
  if (!out.timeOfDay) {
    if (/\bmorning\b/.test(s)) out.timeOfDay = 'morning'
    else if (/\bafternoon\b/.test(s)) out.timeOfDay = 'afternoon'
    else if (/\bevening\b/.test(s)) out.timeOfDay = 'evening'
  }
  const cat = categoryFromQuery(s)
  if (!dateNight && cat.category) out.category = cat.category
  if (!dateNight && cat.subTag) out.subTag = cat.subTag
  const namedCity = cityInQuery(q)
  const folded = namedCity ? '' : foldedPlaceInQuery(q)
  const place = suburbHit(q)
  if (namedCity) out.city = namedCity
  else if (folded) out.city = boardCityForPlace(folded) ?? ''
  else if (place?.city) out.city = place.city
  if (place?.suburb) out.suburb = place.suburb
  else if (folded) out.suburb = folded
  const city = String(out.city || '')
  const stop = new Set(['the', 'and', 'for', 'with', 'this', 'that', 'what', 'whats', 'events', 'event', 'near', 'free', 'paid', 'under', 'something', 'things', 'thing', 'some', 'show', 'find', 'me', 'on', 'in', 'to', 'do', 'a', 'an', 'of', 'at', 'live', 'music', 'nye', 'new', 'year', 'eve', 'bar', 'followed', 'following', 'then', 'afterwards', 'after', 'before', 'plus', 'nearby', 'plan', ...DATE_WORDS, ...SOFT, ...Object.keys(MONTH_FULL), ...Object.keys(MONTH_ABBR), 'may'])
  if (city) city.toLowerCase().split(/\s+/).forEach((w) => stop.add(w))
  const focus = place?.suburb || folded
  if (focus) focus.toLowerCase().split(/\s+/).forEach((w) => stop.add(w))
  if (/\bdate night\b/.test(s)) { stop.add('date'); stop.add('night') }
  if (out.pastIntent) { stop.add('last'); stop.add('yesterday'); stop.add('just'); stop.add('gone'); stop.add('passed') }
  const words = s.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 2 && !stop.has(w) && !/^\d+$/.test(w)).map(stemKeyword)
  out.keywords = [...new Set(words)].slice(0, 4)
  // A category word the parser itself inferred is a filter, not a second
  // text needle: "Family Sunday" ANDed the word "family" against the
  // Family catalogue and thinned a whole Sunday of stock to four rows.
  // The comparison is exact, not stemmed, so "art" survives an
  // Arts & Culture inference — only the category's own name is spent.
  // The drop only fires when the category will actually do the work —
  // it was assigned (a date-night ask deliberately leaves it unassigned)
  // and it will reach SQL as a filter, per shouldFilterCategory's terms:
  // another signal (free, time-of-day) is present, or the word was the
  // only keyword, so dropping it leaves the category to filter alone.
  // Otherwise the word is the ask's real signal and stays: "wellness
  // retreat" keeps "wellness", because the Wellness category is only a
  // ranking hint there, never a filter.
  if (!dateNight && cat.category) {
    const catWords = new Set(cat.category.toLowerCase().split(/[^a-z]+/).filter(Boolean))
    const rest = (out.keywords as string[]).filter((w) => !catWords.has(w))
    // out.timeOfDay is undefined here when no time branch set it —
    // normalise coerces it to 'any' only later — so the signal test
    // names the three real values instead of comparing against 'any'.
    const hasTimeSignal = out.timeOfDay === 'morning' || out.timeOfDay === 'afternoon' || out.timeOfDay === 'evening'
    if (!rest.length || out.isFree || hasTimeSignal) out.keywords = rest
  }
  // A place word after a preposition that nothing resolved — not a
  // catalogue suburb, not a named or folded city, not a known uncovered
  // place — is a place guess riding on a topical sentence ("food trucks
  // near Central"). Left as a keyword it text-matches a different map:
  // "central" whole-word matches the Central Coast in Gosford addresses.
  // The drop is deliberately narrow, because the same shape is also a
  // venue ask ("gigs at Enmore", "dinner at Attica") where the word is
  // the only signal worth keeping: it fires only when at least two
  // keywords survive it, so the sentence's topic can carry the answer
  // without it. A capitalised continuation word ("Central Coast") goes
  // with it. Resolved places are filters already; their words never
  // need this drop.
  const resolvedWords = new Set<string>()
  for (const name of [place?.suburb ?? '', folded, city, ...uncoveredPlacesInQuery(q)]) {
    name.toLowerCase().split(/[^a-z]+/).filter(Boolean).forEach((w) => resolvedWords.add(w))
  }
  const placeDrops = new Set<string>()
  for (const m of q.matchAll(/\b(?:near|in|at|around)\s+([A-Za-z]+)(?:\s+([A-Z][a-z]+))?/g)) {
    const w = m[1].toLowerCase()
    if (resolvedWords.has(w) || stop.has(w) || MONTH_FULL[w] || MONTH_ABBR[w] || (WEEKDAY_NAMES as readonly string[]).includes(w)) continue
    placeDrops.add(stemKeyword(w))
    if (m[2]) {
      const w2 = m[2].toLowerCase()
      if (!resolvedWords.has(w2) && !stop.has(w2)) placeDrops.add(stemKeyword(w2))
    }
  }
  if (placeDrops.size) {
    const survivors = (out.keywords as string[]).filter((w) => !placeDrops.has(w))
    if (survivors.length >= 2) out.keywords = survivors
  }
  return out
}

function cityFromText(value: unknown): string {
  const text = clean(value, 40).toLowerCase()
  const hit = KNOWN_CITY_DEFS.find((c) => c.name.toLowerCase() === text)
  return hit ? (boardCityForPlace(hit.name) ?? '') : ''
}

/** Validates model or fallback output. Explicit years are not pulled back to the default two-week window. */
export function normalise(raw: any, today: string, explicitDates = false): AiFilters {
  const cap = addDays(today, explicitDates ? EXPLICIT_HORIZON_DAYS : MAX_DAYS)
  let from = DAY_RE.test(raw?.dateFrom) ? raw.dateFrom : today
  let to = DAY_RE.test(raw?.dateTo) ? raw.dateTo : addDays(from, 13)
  if (explicitDates && DAY_RE.test(raw?.dateFrom) && DAY_RE.test(raw?.dateTo)) {
    from = raw.dateFrom
    to = raw.dateTo < from ? from : raw.dateTo
    if (to >= today && from < today) from = today
    if (to > cap) to = cap
    if (from > to) from = to
  } else {
    if (from < today) from = today
    if (to < from) to = from
    if (to > cap) to = cap
  }
  let city = CITY_NAMES.includes(raw?.city) ? raw.city : cityFromText(raw?.city)
  let suburb = clean(raw?.suburb)
  const suburbCity = cityFromText(suburb)
  if (!city && suburbCity) { city = suburbCity; suburb = '' }
  const cityWords = new Set(city.toLowerCase().split(/\s+/).filter(Boolean))
  const keywords = (Array.isArray(raw?.keywords) ? raw.keywords : [])
    .map((k: unknown) => stemKeyword(clean(k, 30).toLowerCase()))
    .filter((k: string) => {
      const l = k.toLowerCase()
      if (k.length <= 1 || GENERIC.has(l) || SOFT.has(l) || cityWords.has(l)) return false
      if (/^20\d{2}$/.test(l) || MONTH_FULL[l] || MONTH_ABBR[l] || l === 'may' || DATE_WORDS.has(l)) return false
      return true
    })
    .slice(0, 4)
  const category = CAT_NAMES.includes(raw?.category) ? raw.category : ''
  // The model's own category word is the filter, not a keyword — the
  // same double-count the fallback drop above prevents, under the same
  // terms: only when the category will actually filter (strict pick,
  // free, a time-of-day, or the word was the only keyword). Otherwise
  // the word is the ask's real signal and stays.
  const catWords = new Set(category.toLowerCase().split(/[^a-z]+/).filter(Boolean))
  const restKeywords = catWords.size ? keywords.filter((k: string) => !catWords.has(k)) : keywords
  const dedupedKeywords = catWords.size && (!restKeywords.length || raw?.categoryStrict === true || raw?.isFree === true || (TIMES.includes(raw?.timeOfDay) && raw?.timeOfDay !== 'any'))
    ? restKeywords
    : keywords
  const maxPrice = Number(raw?.maxPrice)
  return {
    dateFrom: from, dateTo: to,
    category,
    isFree: raw?.isFree === true,
    maxPrice: Number.isFinite(maxPrice) && maxPrice > 0 ? Math.min(maxPrice, 2000) : null,
    lgbtiq: raw?.lgbtiq === true,
    timeOfDay: TIMES.includes(raw?.timeOfDay) ? raw.timeOfDay : 'any',
    suburb,
    subTag: typeof raw?.subTag === 'string' ? raw.subTag : '',
    paidOnly: raw?.paidOnly === true,
    keywords: dedupedKeywords,
    soon: false,
    city,
    nearMe: false,
    categoryStrict: raw?.categoryStrict === true,
    explicitDates,
  }
}

function queryNamesYear(q: string, date: unknown): boolean {
  return typeof date === 'string' && DAY_RE.test(date) && new RegExp(`\\b${date.slice(0, 4)}\\b`).test(q)
}

/** Fallback parse, with an optional model JSON merged in. Explicit dates in the query win. */
export function interpretQuery(q: string, today: string, aiRaw?: any): AiFilters {
  const fb = fallbackParse(q, today)
  const ai = aiRaw && typeof aiRaw === 'object' ? aiRaw : null
  const aiNamesYear = !!ai && (queryNamesYear(q, ai.dateFrom) || queryNamesYear(q, ai.dateTo))
  // Every merge branch below applies the same maxPrice rule as the
  // explicit-dates branch: the model's own cap wins, but a schema
  // "maxPrice": null from the model must not erase the fallback's
  // cap — that is how "cheap" (fb maxPrice 30) was silently dropped
  // on the AI path for every query without an explicit date
  // (audit v4 C3, red round 1).
  let merged: any
  if (fb.explicitDates) {
    merged = {
      ...(ai ?? {}),
      ...fb,
      category: ai?.category || fb.category,
      keywords: fb.keywords,
      isFree: ai?.isFree === true || fb.isFree === true,
      lgbtiq: ai?.lgbtiq === true || fb.lgbtiq === true,
      maxPrice: ai?.maxPrice ?? fb.maxPrice ?? null,
      timeOfDay: fb.timeOfDay || ai?.timeOfDay,
      suburb: fb.suburb || ai?.suburb || '',
      city: fb.city || ai?.city || '',
      dateFrom: fb.dateFrom,
      dateTo: fb.dateTo,
    }
  } else if (ai && fb.dateFrom && !/\bnext\b/i.test(q)) {
    merged = { ...ai, ...(!ai.category && fb.category ? { category: fb.category } : {}), dateFrom: fb.dateFrom, dateTo: fb.dateTo, timeOfDay: fb.timeOfDay ?? ai.timeOfDay, city: fb.city || ai.city, maxPrice: ai?.maxPrice ?? fb.maxPrice ?? null }
  } else if (ai && aiNamesYear) {
    merged = { ...ai, city: fb.city || ai.city, category: ai.category || fb.category, maxPrice: ai?.maxPrice ?? fb.maxPrice ?? null }
  } else {
    merged = ai ? { ...fb, ...ai, city: fb.city || ai.city, category: ai.category || fb.category, timeOfDay: fb.timeOfDay || ai.timeOfDay, maxPrice: ai?.maxPrice ?? fb.maxPrice ?? null } : fb
  }
  if (/\b(live music|gigs?|concerts?)\b/i.test(q)) merged = { ...merged, category: 'Music' }
  // A model-supplied range that has already ended is a past ask too (the
  // fallback's own past branch never produces one). Rewrite it to the
  // coming weekend under the past flag rather than letting normalise
  // clamp it into the future without a trace.
  let modelPast = false
  if (!fb.pastIntent && typeof merged.dateFrom === 'string' && typeof merged.dateTo === 'string' && DAY_RE.test(merged.dateFrom) && DAY_RE.test(merged.dateTo) && merged.dateTo < today) {
    const [from, to] = weekend(today)
    merged = { ...merged, dateFrom: from, dateTo: to }
    modelPast = true
  }
  const out = normalise(merged, today, Boolean(fb.explicitDates) || (aiNamesYear && !fb.dateFrom))
  // A model's keywords are filtered in normalise against the city only, so
  // when the fallback found no keywords of its own — every content word was
  // a stop word or the place itself, e.g. "music in Newcastle" — a
  // model-supplied place word survives as a keyword and is ANDed as a text
  // needle no listing has to match. The focus place is a filter, never a
  // keyword: drop its words (the resolved suburb's, which is the folded
  // place's name when that is the focus) from the merged keywords here,
  // before the fallback's own keywords — which already stopped them — take
  // over below, so fallback-approved words are never dropped by this.
  const focusWords = new Set<string>()
  for (const focus of [out.suburb, typeof fb.suburb === 'string' ? fb.suburb : '']) {
    focus.toLowerCase().split(/\s+/).filter(Boolean).forEach((w) => focusWords.add(stemKeyword(w)))
  }
  if (focusWords.size) {
    out.keywords = out.keywords.filter((k) => !k.toLowerCase().split(/\s+/).some((w) => focusWords.has(stemKeyword(w))))
  }
  if (typeof fb.suburb === 'string' && fb.suburb) out.suburb = fb.suburb
  if (typeof fb.subTag === 'string' && fb.subTag) out.subTag = fb.subTag
  if (fb.paidOnly === true) out.paidOnly = true
  if (fb.isFree === true) out.isFree = true
  if (fb.lgbtiq === true) out.lgbtiq = true
  if (!out.city && typeof fb.city === 'string' && fb.city) out.city = fb.city
  if (Array.isArray(fb.keywords) && fb.keywords.length) out.keywords = fb.keywords as string[]
  out.categoryStrict = false
  out.nearMe = /\b(near me|nearby|around me)\b/i.test(q)
  if (fb.pastIntent === true || modelPast) out.pastIntent = true
  const uncoveredPlaces = uncoveredPlacesInQuery(q)
  const uncovered = uncoveredPlaces[0] ?? ''
  if (uncovered) {
    out.uncoveredPlace = uncovered
    // The places' own words are spent on the coverage note, not left as
    // keywords the board city's events would have to contain. Every
    // uncovered place named in a place position is stripped, not just
    // the one the note names: in "gigs in Auckland or Wellington" the
    // other place's word would otherwise survive as an ANDed keyword.
    const placeWords = new Set(uncoveredPlaces.flatMap((p) => p.toLowerCase().split(/\s+/)))
    out.keywords = out.keywords.filter((k) => !placeWords.has(k))
  }
  return out
}

/**
 * Dropping the person's own words is only safe when they also asked for a real filter
 * (a category, a price, a time of day). Gibberish with no other signal stays an empty result.
 */
export function keywordRelaxAllowed(f: Pick<AiFilters, 'keywords' | 'category' | 'suburb' | 'isFree' | 'lgbtiq' | 'timeOfDay' | 'soon' | 'nearMe'>): boolean {
  if (!f.keywords.length || f.nearMe) return false
  return !!(f.category || f.suburb || f.isFree || f.lgbtiq || f.timeOfDay !== 'any' || f.soon)
}

/**
 * Whether the keyword-free last resort may run. That pass drops the person's
 * words entirely and lets the ranker tier everything the base filters admit
 * by how many of the words a listing matches somewhere, so it asks for the
 * same real-filter signal keywordRelaxAllowed does — a category, a suburb
 * focus, a price, a time of day. What differs is the keyword test:
 * keywordRelaxAllowed guards dropping words the person gave, so it requires
 * some; this pass is what runs when the words have already failed, so an
 * empty or exhausted keyword list can never be its disqualifier. (The route
 * once ANDed the two guards together, which made the pass unreachable for
 * every query.) Gibberish with no other signal stays an empty result.
 */
export function keywordFreeFallbackAllowed(f: Pick<AiFilters, 'category' | 'suburb' | 'isFree' | 'lgbtiq' | 'timeOfDay' | 'soon' | 'nearMe'>): boolean {
  if (f.nearMe) return false
  return !!(f.category || f.suburb || f.isFree || f.lgbtiq || f.timeOfDay !== 'any' || f.soon)
}
