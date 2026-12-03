import { relativeWhen, type RelativeWhen } from '@/lib/daypart'
import { venueKey } from '@/lib/together'

/**
 * Pure personalisation for the signed-in home (B4: R-08, R-09, R-48).
 *
 * Everything here works from the member's own explicit signals only —
 * the venues, categories and promoters they follow, the events they
 * saved, and their vibe answers. No viewing history, no inference, no
 * cross-member data: if the member never followed or saved anything,
 * there is nothing to personalise with and this module says so
 * (hasAnySignal false) instead of dressing up the generic feed.
 */

export interface PersonalSignals {
  /** Followed venues, by the shared venue key (city|name). */
  venueKeys: Set<string>
  /** Followed venue key -> the name as the member knows it. */
  venueNames: Map<string, string>
  /** Followed categories (the account's preferredCategories). */
  categories: Set<string>
  /** Followed promoter user ids. */
  promoterIds: Set<string>
  /** Followed promoter id -> display name (org name, else account name). */
  promoterNames: Map<string, string>
  /** Categories the member's vibe answers map to (lib/vibe-shared). */
  vibeCategories: Set<string>
  /** Category -> how many of the member's saves sit in it. */
  savedCategories: Map<string, number>
  /** Venue keys of the member's saved events (adjacency, not a follow). */
  savedVenueKeys: Set<string>
  /** The member's saved event ids (never re-sold to them as picks). */
  savedIds: Set<string>
}

export interface SignalParts {
  preferredCategories: string[]
  vibeCategories: string[]
  venueFollows: { venueKey: string; venueName: string }[]
  promoterFollows: { promoterId: string; name: string }[]
  saved: { eventId: string; category: string; venueName: string; city?: string | null }[]
}

export function buildSignals(parts: SignalParts): PersonalSignals {
  const savedCategories = new Map<string, number>()
  const savedVenueKeys = new Set<string>()
  const savedIds = new Set<string>()
  for (const row of parts.saved) {
    savedIds.add(row.eventId)
    if (row.category) savedCategories.set(row.category, (savedCategories.get(row.category) ?? 0) + 1)
    if (row.venueName) savedVenueKeys.add(venueKey(row.venueName, row.city))
  }
  return {
    venueKeys: new Set(parts.venueFollows.map((v) => v.venueKey)),
    venueNames: new Map(parts.venueFollows.map((v) => [v.venueKey, v.venueName])),
    categories: new Set(parts.preferredCategories.filter(Boolean)),
    promoterIds: new Set(parts.promoterFollows.map((p) => p.promoterId)),
    promoterNames: new Map(parts.promoterFollows.map((p) => [p.promoterId, p.name])),
    vibeCategories: new Set(parts.vibeCategories.filter(Boolean)),
    savedCategories,
    savedVenueKeys,
    savedIds,
  }
}

export function hasAnySignal(signals: PersonalSignals): boolean {
  return (
    signals.venueKeys.size > 0 ||
    signals.categories.size > 0 ||
    signals.promoterIds.size > 0 ||
    signals.vibeCategories.size > 0 ||
    signals.savedIds.size > 0
  )
}

export interface PersonalCandidate {
  id: string
  /** yyyy-mm-dd (the event's local day key). */
  date: string
  venueName: string
  city?: string | null
  category: string
  promoterId?: string | null
}

export type PersonalReasonKind = 'venue' | 'promoter' | 'saved-venue' | 'category' | 'saved-category' | 'vibe'

export interface PersonalReason {
  kind: PersonalReasonKind
  /** Short human clause for the rail's "Picked because …" line. */
  label: string
}

const WEIGHTS: Record<PersonalReasonKind, number> = {
  venue: 100,
  promoter: 90,
  'saved-venue': 70,
  category: 60,
  'saved-category': 40,
  vibe: 30,
}

/** The strongest reason this event belongs in the member's rail, or null when it does not belong at all. */
export function scorePersonalEvent(
  ev: PersonalCandidate,
  signals: PersonalSignals,
): { score: number; reason: PersonalReason } | null {
  const key = venueKey(ev.venueName ?? '', ev.city)
  if (signals.venueKeys.has(key)) {
    return { score: WEIGHTS.venue, reason: { kind: 'venue', label: `you follow ${signals.venueNames.get(key) ?? ev.venueName}` } }
  }
  if (ev.promoterId && signals.promoterIds.has(ev.promoterId)) {
    const name = signals.promoterNames.get(ev.promoterId)
    return { score: WEIGHTS.promoter, reason: { kind: 'promoter', label: name ? `you follow ${name}` : 'you follow the organiser' } }
  }
  if (signals.savedVenueKeys.has(key)) {
    return { score: WEIGHTS['saved-venue'], reason: { kind: 'saved-venue', label: `${ev.venueName} is in your saves` } }
  }
  if (signals.categories.has(ev.category)) {
    return { score: WEIGHTS.category, reason: { kind: 'category', label: `you follow ${ev.category}` } }
  }
  const savedCount = signals.savedCategories.get(ev.category) ?? 0
  if (savedCount > 0) {
    return {
      score: WEIGHTS['saved-category'] + Math.min(savedCount, 10),
      reason: { kind: 'saved-category', label: `more ${ev.category} like your saves` },
    }
  }
  if (signals.vibeCategories.has(ev.category)) {
    return { score: WEIGHTS.vibe, reason: { kind: 'vibe', label: 'it fits your vibe' } }
  }
  return null
}

export interface RankedPersonal<T extends PersonalCandidate> {
  event: T
  score: number
  reason: PersonalReason
}

/**
 * The rail: strongest matches first, soonest first inside a strength,
 * the member's own saves never re-sold as picks. Deterministic — the
 * same inputs always produce the same rail.
 */
export function rankPersonalEvents<T extends PersonalCandidate>(
  rows: T[],
  signals: PersonalSignals,
  limit = 10,
): RankedPersonal<T>[] {
  const out: RankedPersonal<T>[] = []
  const seen = new Set<string>()
  for (const row of rows) {
    if (seen.has(row.id) || signals.savedIds.has(row.id)) continue
    const scored = scorePersonalEvent(row, signals)
    if (!scored) continue
    seen.add(row.id)
    out.push({ event: row, score: scored.score, reason: scored.reason })
  }
  out.sort((a, b) =>
    b.score - a.score ||
    (a.event.date < b.event.date ? -1 : a.event.date > b.event.date ? 1 : 0) ||
    (a.event.id < b.event.id ? -1 : a.event.id > b.event.id ? 1 : 0),
  )
  return out.slice(0, limit)
}

/** The distinct reason clauses behind a rail, strongest first, for the "Picked because …" line. */
export function railReasons<T extends PersonalCandidate>(ranked: RankedPersonal<T>[], limit = 2): string[] {
  const out: string[] = []
  for (const row of ranked) {
    if (!out.includes(row.reason.label)) out.push(row.reason.label)
    if (out.length >= limit) break
  }
  return out
}

export interface NewRow {
  id: string
  venueName: string
  city?: string | null
  category: string
  promoterId?: string | null
}

export interface NewSummary {
  /** New listings since the last visit that match the member's world. */
  total: number
  /** Followed venues with new listings, busiest first. */
  venues: { venueName: string; count: number }[]
}

/**
 * "New since your last visit", scoped to the member's world: a new
 * listing only counts when it sits at a followed venue, comes from a
 * followed promoter, or lands in a category the member follows, saves
 * or vibes with. A raw city-wide ingest count would be a firehose
 * number, not news.
 */
export function summariseNew(rows: NewRow[], signals: PersonalSignals): NewSummary {
  let total = 0
  const perVenue = new Map<string, number>()
  for (const row of rows) {
    const key = venueKey(row.venueName ?? '', row.city)
    const venueHit = signals.venueKeys.has(key)
    const promoterHit = !!row.promoterId && signals.promoterIds.has(row.promoterId)
    const categoryHit =
      signals.categories.has(row.category) ||
      signals.savedCategories.has(row.category) ||
      signals.vibeCategories.has(row.category)
    if (!venueHit && !promoterHit && !categoryHit) continue
    total += 1
    if (venueHit) perVenue.set(key, (perVenue.get(key) ?? 0) + 1)
  }
  const venues = [...perVenue.entries()]
    .map(([key, count]) => ({ venueName: signals.venueNames.get(key) ?? '', count }))
    .filter((v) => v.venueName)
    .sort((a, b) => b.count - a.count || (a.venueName < b.venueName ? -1 : 1))
    .slice(0, 2)
  return { total, venues }
}

export interface SavedRow {
  eventId: string
  title: string
  /** yyyy-mm-dd (the event's local day key). */
  date: string
  time: string | null
  venueName: string
  suburb?: string | null
  status: string
  duplicateOfId: string | null
  /** The event's city — its timezone is the one the daypart is read in. */
  city?: string | null
  endDate?: string | null
  endTime?: string | null
  allDay?: boolean | null
  startsAt?: string | Date | null
  endsAt?: string | Date | null
}

export interface SavedPick {
  id: string
  title: string
  time: string | null
  venueName: string
  /** The suburb as presented (null for online listings and redacted community pins). */
  suburb: string | null
  /** The true relative phrase for the start, from lib/daypart — never the date alone. */
  when: RelativeWhen
}

/** The statuses under which a saved gig is still on as saved (the digest's own BOOKABLE set). */
const SPEAKABLE_STATUS = new Set(['SCHEDULED', 'RESCHEDULED'])

/**
 * The member's own saved gigs landing today / tomorrow — the part of
 * the return strip that needs no last-visit baseline. Cancelled,
 * postponed, sold-out and duplicate copies never speak: the line
 * "your saved gig is …" must still be true when it renders, so each
 * pick carries the phrase lib/daypart proves from the start clock —
 * a 2:00pm start is "this afternoon", and only a 17:00-or-later start
 * may ever say "tonight". At most two picks per day, soonest first.
 */
export function savedDayPicks(saved: SavedRow[], now = new Date()): SavedPick[] {
  const live = saved.filter((row) => SPEAKABLE_STATUS.has(row.status) && !row.duplicateOfId)
  const byTime = (a: SavedRow, b: SavedRow) =>
    (a.time ?? '99:99') < (b.time ?? '99:99') ? -1 : (a.time ?? '99:99') > (b.time ?? '99:99') ? 1 : a.title < b.title ? -1 : 1
  const spoken: { row: SavedRow; when: RelativeWhen }[] = []
  for (const row of live) {
    const when = relativeWhen({
      date: row.date,
      endDate: row.endDate,
      time: row.time,
      endTime: row.endTime,
      city: row.city,
      allDay: row.allDay,
      startsAt: row.startsAt,
      endsAt: row.endsAt,
    }, now)
    if (when) spoken.push({ row, when })
  }
  // "On now" leads today's group: it is the soonest thing there is,
  // whatever clock time it started at (a run that began last night
  // would otherwise sort behind this evening's starts on time alone).
  const bySpoken = (a: (typeof spoken)[number], b: (typeof spoken)[number]) =>
    (a.when === 'on now' ? 0 : 1) - (b.when === 'on now' ? 0 : 1) || byTime(a.row, b.row)
  const todays = spoken.filter((s) => !s.when.startsWith('tomorrow')).sort(bySpoken).slice(0, 2)
  const tomorrows = spoken.filter((s) => s.when.startsWith('tomorrow')).sort((a, b) => byTime(a.row, b.row)).slice(0, 2)
  return [...todays, ...tomorrows].map(({ row, when }) => ({
    id: row.eventId,
    title: row.title,
    time: row.time,
    venueName: row.venueName,
    suburb: row.suburb ?? null,
    when,
  }))
}
