/**
 * Day and night plans assembled from real VibePeep listings.
 * Dining and transport are text plus a link. VibePeep does not book restaurants or tickets.
 */
import { cityDef } from '@/lib/cities'
import { CITY_TRANSIT } from '@/lib/city-transit'
import { isPaidListing } from '@/lib/quality'
import { togetherLeg } from '@/lib/together'
import { distanceKm, estimateLeg } from '@/lib/travel'

export type OutingEvent = {
  id: string
  title: string
  date: string
  time: string | null
  endTime?: string | null
  venueName: string
  suburb?: string | null
  city: string
  category: string
  isFree: boolean
  price?: string | null
  priceMin?: number | null
  priceMax?: number | null
  ticketUrl?: string | null
  latitude?: number | null
  longitude?: number | null
}

export type OutingStop =
  | { kind: 'event'; event: OutingEvent }
  | { kind: 'tip'; tip: 'dining' | 'transport'; text: string; href: string }

export type OutingTemplate = {
  slug: string
  title: string
  blurb: string
  /** 0 Sunday … 6 Saturday. Null means the soonest day with matches. */
  weekday: number | null
  categories: string[]
  freeOnly?: boolean
  maxPrice?: number
  fromMin?: number
  toMin?: number
  /** Untimed listings are kept. Timed ones outside the window are dropped. */
  allowUntimed?: boolean
  /**
   * The blurb itself asserts this template's window ("evening
   * listings", "in the afternoon"), so the relaxed fallback in
   * buildOuting may loosen the hop distance but must never widen
   * the window or admit untimed stops the template excludes —
   * otherwise the plan renders a stop its own blurb contradicts
   * (audit v4 C3, red round 1).
   */
  blurbLocksWindow?: boolean
  stops: number
}

export const TRIP_PLANNERS = CITY_TRANSIT

export const OUTING_TEMPLATES: OutingTemplate[] = [
  {
    slug: 'saturday-date-night',
    title: 'Saturday date night',
    blurb: 'Two evening listings on a Saturday, with a dinner idea and a way to get between them. Dinner is a map search, not a booking.',
    weekday: 6,
    categories: ['Music', 'Arts & Culture', 'Food & Drink', 'Nightlife'],
    // The blurb calls these "evening listings", so the window opens at
    // 5pm — the site's evening boundary (audit v4 C3: a 4:00pm stop was
    // rendered under this blurb and described as an evening listing).
    fromMin: 17 * 60,
    blurbLocksWindow: true,
    stops: 2,
  },
  {
    slug: 'family-sunday',
    title: 'Family Sunday under $50',
    blurb: 'Sunday listings marked free or priced at $50 or under on the source. Prices can change. Confirm with the organiser.',
    weekday: 0,
    categories: ['Family', 'Community', 'Arts & Culture'],
    maxPrice: 50,
    fromMin: 8 * 60,
    toMin: 19 * 60,
    allowUntimed: true,
    stops: 2,
  },
  {
    slug: 'free-afternoon',
    title: 'A free afternoon',
    blurb: 'Listings marked free, in the afternoon. Always confirm with the organiser before you head out.',
    weekday: null,
    categories: [],
    freeOnly: true,
    fromMin: 12 * 60,
    toMin: 18 * 60,
    allowUntimed: true,
    blurbLocksWindow: true,
    stops: 3,
  },
]

export function outingTemplate(slug: string): OutingTemplate | undefined {
  return OUTING_TEMPLATES.find((t) => t.slug === slug)
}

const toMin = (time?: string | null) => {
  const match = time?.match(/^(\d{1,2}):(\d{2})/)
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

function underCap(ev: OutingEvent, max: number): boolean {
  if (ev.isFree && !isPaidListing(ev)) return true
  if (typeof ev.priceMin === 'number') return ev.priceMin <= max
  return false
}

function mapsSearch(query: string): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
}

export type BuiltOuting = {
  slug: string
  title: string
  blurb: string
  city: string
  date: string | null
  stops: OutingStop[]
  eventIds: string[]
}

export type PlanLeg = { fromId: string; toId: string; kind: string; text: string; href: string }

/** Straight-line hop between consecutive event stops. Always one line per hop, even when the pins are missing. */
export function legsBetween(events: OutingEvent[]): PlanLeg[] {
  const legs: PlanLeg[] = []
  for (let i = 1; i < events.length; i++) {
    const from = events[i - 1]
    const to = events[i]
    const leg = togetherLeg(
      { title: from.title, venueName: from.venueName, suburb: from.suburb, city: from.city, lat: from.latitude ?? null, lng: from.longitude ?? null },
      { title: to.title, venueName: to.venueName, suburb: to.suburb, city: to.city, lat: to.latitude ?? null, lng: to.longitude ?? null },
    )
    legs.push({ fromId: from.id, toId: to.id, kind: leg.kind, text: leg.text, href: leg.href })
  }
  return legs
}

const CLOSE_HOP_KM = 5
const HOP_BUFFER_MIN = 20

/**
 * When a stop ends, in minutes from midnight. An end earlier than the start
 * is an overnight finish and rolls into the next day. An end equal to the
 * start is a zero-length listing and does not block a following stop.
 */
function endMin(ev: OutingEvent): number | null {
  const start = toMin(ev.time)
  const end = toMin(ev.endTime)
  if (start == null || end == null) return null
  if (end < start) return end + 1440
  return end
}

function hopKm(from: OutingEvent, to: OutingEvent): number | null {
  if (from.latitude == null || from.longitude == null || to.latitude == null || to.longitude == null) return null
  return distanceKm({ lat: from.latitude, lng: from.longitude }, { lat: to.latitude, lng: to.longitude })
}

/** A hop is close when it is within the cap and the travel time, plus a buffer, fits the gap. */
function hopFits(prev: OutingEvent, next: OutingEvent, capKm: number | null): boolean {
  const prevMin = toMin(prev.time)
  const nextMin = toMin(next.time)
  // A stop that starts before the previous one ends is an overlap, however
  // far apart the starts are: the chain is a sequence, not a pile.
  const prevEnd = endMin(prev)
  if (prevEnd != null && nextMin != null && nextMin < prevEnd) return false
  const gap = prevMin != null && nextMin != null ? nextMin - prevMin : null
  if (gap != null && gap < 60) return false
  const km = hopKm(prev, next)
  if (km == null || capKm == null) return true
  if (km > capKm) return false
  if (gap == null) return true
  const travel = estimateLeg(
    { lat: prev.latitude as number, lng: prev.longitude as number },
    { lat: next.latitude as number, lng: next.longitude as number },
  ).recommendedMin
  return travel + HOP_BUFFER_MIN <= gap
}

/** Greedy chain from one opener: earliest fitting next stop by distance, one event per venue. */
function greedyChain(sorted: OutingEvent[], first: OutingEvent, count: number, capKm: number | null): OutingEvent[] {
  const chosen: OutingEvent[] = []
  const venues = new Set<string>()
  const take = (ev: OutingEvent) => {
    venues.add(ev.venueName.trim().toLowerCase())
    chosen.push(ev)
  }
  take(first)
  while (chosen.length < count) {
    const prev = chosen[chosen.length - 1]
    let best: OutingEvent | null = null
    let bestKm = Infinity
    for (const ev of sorted) {
      const venue = ev.venueName.trim().toLowerCase()
      if (venues.has(venue)) continue
      const prevMin = toMin(prev.time)
      const nextMin = toMin(ev.time)
      if (prevMin != null && nextMin != null && nextMin < prevMin) continue
      if (!hopFits(prev, ev, capKm)) continue
      const km = hopKm(prev, ev)
      const rank = km ?? Number.POSITIVE_INFINITY
      if (!best || rank < bestKm) {
        best = ev
        bestKm = rank
      }
    }
    if (!best) break
    take(best)
  }
  return chosen
}

function chainStops(sorted: OutingEvent[], count: number, capKm: number | null): OutingEvent[] {
  if (!sorted.length) return []
  // The earliest listing is not always the best opener: one that runs late
  // leaves no room for a second stop. Try each listing as the opener and
  // keep the longest chain; the earliest opener wins ties.
  let best: OutingEvent[] = []
  for (const first of sorted) {
    const chain = greedyChain(sorted, first, count, capKm)
    if (chain.length > best.length) best = chain
    if (best.length >= count) break
  }
  return best
}

type TimeWindow = { fromMin?: number; toMin?: number; allowUntimed?: boolean }

function poolFor(template: OutingTemplate, events: OutingEvent[], city: string, window: TimeWindow): Map<string, OutingEvent[]> {
  const byDay = new Map<string, OutingEvent[]>()
  for (const ev of events) {
    if (ev.city !== city) continue
    if (template.weekday != null && new Date(`${ev.date}T00:00:00Z`).getUTCDay() !== template.weekday) continue
    if (template.categories.length && !template.categories.includes(ev.category)) continue
    if (template.freeOnly && (ev.isFree !== true || isPaidListing(ev))) continue
    if (template.maxPrice != null && !underCap(ev, template.maxPrice)) continue
    const start = toMin(ev.time)
    if (start == null) {
      if (!window.allowUntimed) continue
    } else {
      if (window.fromMin != null && start < window.fromMin) continue
      if (window.toMin != null && start >= window.toMin) continue
    }
    byDay.set(ev.date, [...(byDay.get(ev.date) ?? []), ev])
  }
  return byDay
}

function bestDay(byDay: Map<string, OutingEvent[]>, count: number, capKm: number | null): { picked: OutingEvent[]; date: string | null } {
  let picked: OutingEvent[] = []
  let date: string | null = null
  for (const day of [...byDay.keys()].sort()) {
    const sorted = [...(byDay.get(day) ?? [])].sort((a, b) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99'))
    const chosen = chainStops(sorted, count, capKm)
    if (chosen.length > picked.length) {
      picked = chosen
      date = day
    }
    if (picked.length >= count) break
  }
  return { picked, date }
}

/** Picks real events for one template. Returns an empty stop list when nothing fits. Never invents a listing. */
export function buildOuting(template: OutingTemplate, events: OutingEvent[], city: string): BuiltOuting {
  const strictWindow: TimeWindow = { fromMin: template.fromMin, toMin: template.toMin, allowUntimed: template.allowUntimed }
  const strict = bestDay(poolFor(template, events, city, strictWindow), template.stops, CLOSE_HOP_KM)
  let picked = strict.picked
  let date = strict.date
  if (picked.length < template.stops) {
    // A blurb-locked template keeps its own window under relaxation:
    // only the hop-distance cap (below) loosens. Widening the window
    // here is what let a 4:00pm stop ship as an "evening listing"
    // whenever strict stock was thin.
    const relaxedWindow: TimeWindow = template.blurbLocksWindow
      ? { fromMin: template.fromMin, toMin: template.toMin, allowUntimed: template.allowUntimed }
      : {
          fromMin: template.fromMin != null ? Math.max(0, template.fromMin - 180) : undefined,
          toMin: template.toMin != null ? Math.min(24 * 60, template.toMin + 180) : undefined,
          allowUntimed: true,
        }
    const relaxed = bestDay(poolFor(template, events, city, relaxedWindow), template.stops, null)
    if (relaxed.picked.length > picked.length) {
      picked = relaxed.picked
      date = relaxed.date
    }
  }
  const stops = withTips(template, picked, city)
  return { slug: template.slug, title: template.title, blurb: template.blurb, city, date, stops, eventIds: picked.map((e) => e.id) }
}

export type OutingEdit = 'swap' | 'add' | 'shuffle' | 'remove'

function fitsTemplate(template: OutingTemplate, ev: OutingEvent, date: string | null): boolean {
  if (date && ev.date !== date) return false
  if (!date && template.weekday != null && new Date(`${ev.date}T00:00:00Z`).getUTCDay() !== template.weekday) return false
  if (template.categories.length && !template.categories.includes(ev.category)) return false
  if (template.freeOnly && (ev.isFree !== true || isPaidListing(ev))) return false
  if (template.maxPrice != null && !underCap(ev, template.maxPrice)) return false
  const start = toMin(ev.time)
  if (start == null) return !!template.allowUntimed
  if (template.fromMin != null && start < template.fromMin) return false
  if (template.toMin != null && start >= template.toMin) return false
  return true
}

/**
 * Candidates ordered by closeness to the anchors, nearest first. A candidate
 * with no measurable distance counts as closest, as the old single-pick
 * helper treated it. Candidates at an anchor's venue are excluded.
 */
function ranked(pool: OutingEvent[], anchors: OutingEvent[]): OutingEvent[] {
  return pool
    .filter((ev) => !anchors.some((anchor) => anchor.venueName.trim().toLowerCase() === ev.venueName.trim().toLowerCase()))
    .map((ev) => {
      const distances = anchors
        .map((anchor) => hopKm(anchor, ev))
        .filter((km): km is number => km != null)
      return { ev, km: distances.length ? Math.min(...distances) : 0 }
    })
    .sort((a, b) => a.km - b.km)
    .map((entry) => entry.ev)
}

/**
 * Every consecutive pair must fit as a hop: in time order and never overlapping.
 * The whole resulting chain is validated, not just the edited stop — so a plan
 * that already contains an invalid pair cannot be swapped or added to until the
 * offending stop is removed or the plan is shuffled (accepted in review, B4).
 */
function chainValid(events: OutingEvent[]): boolean {
  for (let i = 1; i < events.length; i++) {
    if (!hopFits(events[i - 1], events[i], null)) return false
  }
  return true
}

/**
 * Swap, add, remove or shuffle the real stops in a plan.
 * A swap keeps the same day, the template window and the same filters, and prefers a nearby listing.
 * Returns null when nothing else fits.
 */
export function editOutingEvents(
  template: OutingTemplate,
  pool: OutingEvent[],
  current: OutingEvent[],
  action: OutingEdit,
  replaceId?: string | null,
): OutingEvent[] | null {
  const date = current[0]?.date ?? null
  const blocked = new Set(current.map((ev) => ev.id))
  if (action === 'remove') {
    if (!replaceId) return null
    const next = current.filter((ev) => ev.id !== replaceId)
    return next.length === current.length ? null : next
  }
  if (action === 'shuffle') {
    // A shuffle deals a different plan, not the same stops in a new order:
    // re-pick the same number of stops from the day's other listings,
    // chained so none overlap. When nothing else can fill the plan, null is
    // the truthful answer and the caller says so.
    if (current.length < 2) return null
    const fresh = pool.filter((ev) => fitsTemplate(template, ev, date) && !blocked.has(ev.id))
    const sorted = [...fresh].sort((a, b) => (a.time ?? '99:99').localeCompare(b.time ?? '99:99'))
    const chain = chainStops(sorted, current.length, null)
    return chain.length === current.length ? chain : null
  }
  const candidates = pool.filter((ev) => fitsTemplate(template, ev, date) && !blocked.has(ev.id))
  if (action === 'add') {
    if (!current.length) {
      const pick = ranked(candidates, [])[0]
      return pick ? [pick] : null
    }
    // The new stop takes the place in the sequence where the whole chain
    // still fits — a stop that would overlap its neighbours does not fit
    // anywhere and is passed over for the next-nearest candidate.
    for (const pick of ranked(candidates, current)) {
      for (let index = 0; index <= current.length; index++) {
        const next = [...current.slice(0, index), pick, ...current.slice(index)]
        if (chainValid(next)) return next
      }
    }
    return null
  }
  const index = current.findIndex((ev) => ev.id === replaceId)
  if (index < 0) return null
  const neighbors = [current[index - 1], current[index + 1]].filter((ev): ev is OutingEvent => !!ev)
  const anchors = neighbors.length ? neighbors : current.filter((ev) => ev.id !== replaceId)
  // Nearest first, but a swap only lands when the resulting chain still
  // fits — the old pick could insert a stop that overlapped its neighbours.
  for (const pick of ranked(candidates, anchors)) {
    const next = [...current]
    next[index] = pick
    if (chainValid(next)) return next
  }
  return null
}

export function finishOuting(template: OutingTemplate, events: OutingEvent[], city: string): BuiltOuting {
  return {
    slug: template.slug,
    title: template.title,
    blurb: template.blurb,
    city,
    date: events[0]?.date ?? null,
    stops: withTips(template, events, city),
    eventIds: events.map((ev) => ev.id),
  }
}

function gapBeforeNext(events: OutingEvent[]): number | null {
  if (events.length < 2) return null
  const start = toMin(events[0].time)
  const next = toMin(events[1].time)
  if (start == null || next == null) return null
  return next - start
}

function withTips(template: OutingTemplate, events: OutingEvent[], city: string): OutingStop[] {
  if (!events.length) return []
  const first = events[0]
  const planner = TRIP_PLANNERS[city] ?? { name: `${city} public transport`, url: TRIP_PLANNERS[cityDef(city).name]?.url ?? 'https://www.google.com/maps' }
  const gap = gapBeforeNext(events)
  const dining: OutingStop | null = gap != null && gap >= 90
    ? {
        kind: 'tip',
        tip: 'dining',
        text: template.slug === 'family-sunday'
          ? `Pack a snack, or search for a casual bite near ${first.venueName}. VibePeep does not take restaurant bookings.`
          : `Leave time for a meal near ${first.venueName}. This opens a map search. VibePeep does not book tables.`,
        href: mapsSearch(`restaurants near ${first.venueName} ${city}`),
      }
    : null
  const between = events.length > 1 ? `${events[0].venueName} and ${events[1].venueName}` : first.venueName
  const transport: OutingStop = {
    kind: 'tip',
    tip: 'transport',
    text: events.length > 1
      ? `Getting between ${between}: open ${planner.name} for a live route. The time between stops is a straight-line estimate, not a timetable.`
      : `Getting to ${first.venueName}: open ${planner.name}.`,
    href: planner.url,
  }
  const eventStops: OutingStop[] = events.map((event) => ({ kind: 'event', event }))
  const meal = dining ? [dining] : []
  if (template.slug === 'family-sunday') return [...eventStops, transport, ...meal]
  if (events.length === 1) return [eventStops[0], ...meal, transport]
  return [eventStops[0], ...meal, ...eventStops.slice(1), transport]
}
