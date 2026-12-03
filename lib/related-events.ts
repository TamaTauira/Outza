/**
 * Related-event selection for the event page's "If you like this, you'll
 * love…" rail.
 *
 * The previous selection took the 24 soonest upcoming listings in the same
 * city sharing the viewed event's broad category (or venue), removed
 * near-duplicates of the viewed event, and showed the first six. There was
 * no relevance ranking at all, so every event in a category showed the same
 * rail — and recurring services/bookings, which always have an instance
 * dated today, permanently occupied the earliest slots (audit v2, C7).
 *
 * This module ranks by genuine relatedness — shared category, same venue,
 * same suburb / nearby, shared sub-tags, and proximity to the viewed
 * event's own date — excludes services and bookings misfiled as events,
 * and returns fewer than the limit (even none) when fewer genuinely
 * related events exist. An honest short rail beats a full junk one.
 */
import { activityTitle, normalizeTitle, normalizeVenue, similarity } from './quality'

export type RelatedSource = {
  id?: string
  title: string
  venueName: string
  category: string
  suburb?: string | null
  subTags?: string[] | null
  date: Date | string
  latitude?: number | null
  longitude?: number | null
  isOnline?: boolean | null
}

/**
 * Services and bookings misfiled as events — the classes the audit named
 * (JP desks, library services, equipment hire, booking systems), matched
 * on stem variants so rephrasings ("Justice of Peace Signing Service",
 * "Thermal Camera Loan Service", "Membership Renewals & Licence Desk")
 * don't walk straight past. Deliberately NOT a topic classifier, and a
 * title carrying a clear event noun (expo, opera, festival…) is carved
 * out even when a service phrase appears in it — "The Justice of the
 * Peace — A Comic Opera" and "Equipment Hire Expo" are events. Known
 * residuals, accepted: a bare "Bookings" title ("Mikvah Bookings")
 * matches no pattern (the gate is the backstop), and a talk titled
 * exactly like a service ("Building a Booking System That Sells Out")
 * is excluded — the cost is rail-only; the listing still shows on the
 * board and its own page.
 */
const SERVICE_TITLE_PATTERNS: RegExp[] = [
  /\bbooking systems?\b/i,
  /\broom bookings?\b/i,
  /\bbookings? desk\b/i,
  /\bjp service\b/i,
  /\bborrowing\b/i,
  /\bloan service\b/i,
  /\bequipment loans?\b/i,
  /\bequipment hire\b/i,
  /\bjustice of (?:the )?peace\b/i,
  /\bmembership renewals?\b/i,
  /\blicen[cs]es? (?:desk|service|office|centre)\b/i,
]

const EVENT_TITLE_CARVEOUT = /\b(expo|exhibition|conference|summit|festival|opera|concert|sign[- ]on day)\b/i

export function isServiceListingTitle(title: string): boolean {
  if (EVENT_TITLE_CARVEOUT.test(title)) return false
  return SERVICE_TITLE_PATTERNS.some((pattern) => pattern.test(title))
}

/**
 * Sub-tags too broad to evidence relatedness — category-level breadth
 * ("Cultural") or universal attributes ("Free", "All Ages"). A shared
 * generic tag is topic-free: the Spanish CV workshop and the Assyrian
 * lecture share "Cultural" and nothing else. Generic tags earn neither
 * points nor affinity; specific tags ("Live Music", "Jazz") earn both.
 */
const GENERIC_TAGS = new Set([
  'cultural', 'culture', 'free', 'community', 'general', 'entertainment', 'online',
  'all ages', 'family', 'family friendly', 'family-friendly', 'event', 'events',
  // Tags that merely restate a board category add no information beyond
  // the category match itself.
  'music', 'nightlife', 'business', 'wellness', 'education', 'sports',
  'arts & culture', 'food & drink', 'food', 'drink',
  // Format tags describe the container, not the topic.
  'workshop', 'workshops', 'class', 'classes', 'lecture', 'lectures',
  'seminar', 'seminars', 'talk', 'talks',
])

const EARTH_RADIUS_KM = 6371

export function distanceKm(
  a: { latitude?: number | null; longitude?: number | null },
  b: { latitude?: number | null; longitude?: number | null },
): number | null {
  if (a.latitude == null || a.longitude == null || b.latitude == null || b.longitude == null) return null
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b.latitude - a.latitude)
  const dLng = toRad(b.longitude - a.longitude)
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.latitude)) * Math.cos(toRad(b.latitude)) * Math.sin(dLng / 2) ** 2
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h))
}

function dayDiff(a: Date | string, b: Date | string): number {
  const day = (value: Date | string) => {
    const d = typeof value === 'string' ? new Date(value) : value
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
  }
  return Math.round(Math.abs(day(a) - day(b)) / 86_400_000)
}

/** Proximity on its own only counts as relatedness when the candidate is
 *  also close in time — a listing 0.4 km away but a month out (the Mera
 *  Peak expedition against a November event) is not a recommendation. */
export const PROXIMITY_AFFINITY_MAX_DAYS = 7

/** Tokens that carry no venue identity. A venue name composed ONLY of
 *  these ("Online Only", "Zoom Meeting", "To Be Confirmed", "Community
 *  Hall", "Town Hall") names no place — every such listing would
 *  otherwise "share a venue" with every other. An exact-string denylist
 *  is defeated by any suffix, so genericness is judged per token: a
 *  name survives only if it carries at least one distinctive token
 *  ("Enmore" in "Enmore Theatre", "Marrickville" in "Marrickville
 *  Community Hall"). Strong online markers disqualify a name outright
 *  wherever they appear. Compared after normalizeVenue(). */
const GENERIC_VENUE_TOKENS = new Set([
  'online', 'zoom', 'webinar', 'remote', 'livestream', 'virtual', 'tba', 'tbc', 'tbd', 'secret',
  'location', 'locations', 'venue', 'venues', 'various', 'multiple', 'meeting', 'only',
  'confirmed', 'announced', 'determined', 'advised', 'undisclosed', 'be', 'to', 'the', 'at', 'my',
  'event', 'events', 'stream', 'streaming', 'live', 'via', 'coming', 'soon', 'anywhere', 'worldwide',
  'hall', 'theatre', 'center', 'centre', 'club', 'library', 'school', 'church', 'park',
  'hotel', 'bar', 'pub', 'restaurant', 'cafe', 'studio', 'gallery', 'museum', 'oval',
  'pavilion', 'rooms', 'room', 'house', 'home', 'your', 'on', 'line', 'digital', 'office',
  'private', 'residence', 'internet',
  'google', 'microsoft', 'facebook', 'youtube', 'instagram', 'tiktok', 'webex', 'skype',
  'meet', 'teams', 'phone', 'discord', 'twitch', 'vimeo', 'hopin', 'whereby', 'jitsi',
  'hangouts', 'webinarjam', 'streamyard',
  'not', 'specified', 'disclosed', 'follow', 'details', 'address', 'na', 'none', 'yet', 'no',
  'gotowebinar', 'gotomeeting', 'crowdcast', 'linkedin', 'twitter', 'adobe', 'connect',
  'clickmeeting', 'webcast', 'hybrid', 'person', 'website', 'place', 'work', 'from', 'in',
  'see', 'cbd',
])

const ONLINE_VENUE_MARKERS = new Set(['online', 'zoom', 'webinar', 'remote', 'livestream', 'streaming', 'virtual'])

function venueTokens(name: string): string[] {
  const raw = name.split(' ').filter(Boolean)
  // Punctuated placeholders collapse back into the word they spell
  // before judging — wherever the letter run sits: "T.B.A." normalises
  // to "t b a", and "T.B.A. Location" to "t b a location"; collapsing
  // only a whole-name run let any suffix defeat it.
  const out: string[] = []
  let run: string[] = []
  const flush = () => {
    if (run.length >= 2) out.push(run.join(''))
    else out.push(...run)
    run = []
  }
  for (const token of raw) {
    if (token.length === 1) run.push(token)
    else {
      flush()
      out.push(token)
    }
  }
  flush()
  return out
}

/** The name names no place at all (every token is generic). */
function isGenericVenueName(normalised: string): boolean {
  const tokens = venueTokens(normalised)
  if (!tokens.length) return true
  if (tokens.some((t) => ONLINE_VENUE_MARKERS.has(t))) return true
  return tokens.every((t) => GENERIC_VENUE_TOKENS.has(t))
}

/** Suburb values that name no place (same reasoning as GENERIC_VENUES). */
const GENERIC_SUBURBS = new Set([
  'online', 'tba', 'various', 'various locations', 'multiple locations', 'citywide', 'sydney wide',
])

/**
 * A genuine same-venue signal: identical normalised venue names, the
 * name identifies a real place (not a generic placeholder — see
 * GENERIC_VENUE_TOKENS), and the two rows are pinned within 5 km.
 *
 * Coordinates are the ONLY corroboration. Suburb agreement and street
 * addresses corroborated in earlier rounds and were dropped under the
 * pre-committed escalation (red rounds 3–5): placeholder spellings are
 * enumerable without end ("TBD", "To Be Determined", "Not Specified",
 * "GoToWebinar"…), and a shared suburb or a shared address string
 * corroborates nothing for a venue that doesn't exist yet — every
 * fresh placeholder family reached the rail through those two paths.
 * A name alone is likewise never enough.
 *
 * Accepted residual, stated plainly: the generic-name check remains
 * load-bearing on this one path — an unlisted placeholder spelling on
 * two rows geocoded to the same centroid pin (≤5 km, isOnline unset)
 * would still match. That is a far narrower hole than the three
 * corroboration paths it replaces, and it is recorded here rather
 * than claimed away. Rows without a pin lose the venue signal — they
 * can still qualify through category, suburb, proximity, or tag
 * signals (the suburb POINTS in scoreRelated are unaffected; only
 * venue corroboration is coordinates-only).
 */
export function sameVenueSignal(viewed: RelatedSource, candidate: RelatedSource): boolean {
  const a = normalizeVenue(viewed.venueName)
  const b = normalizeVenue(candidate.venueName)
  if (!a || a !== b || isGenericVenueName(a)) return false
  const km = distanceKm(viewed, candidate)
  return km != null && km <= 5
}

export type RelatedScore = {
  score: number
  /** At least one signal tying the candidate to THIS event beyond the
   *  broad category and the calendar: same venue, same suburb, within
   *  2.5 km AND within a week, or a shared specific sub-tag. Category +
   *  same-day alone is exactly the evergreen-service signature and never
   *  qualifies. */
  affinity: boolean
  /** How many distinct affinity signal types fired (venue / suburb /
   *  proximity / specific tag). Two or more can carry a candidate whose
   *  category is misfiled — categories in the catalogue are noisy. */
  affinitySignals: number
  categoryMatch: boolean
  venueMatch: boolean
  days: number
}

export function scoreRelated(viewed: RelatedSource, candidate: RelatedSource): RelatedScore {
  const venueMatch = sameVenueSignal(viewed, candidate)
  const categoryMatch = viewed.category.trim() !== '' && viewed.category === candidate.category

  let score = 0
  let affinitySignals = 0

  if (venueMatch) {
    score += 5
    affinitySignals += 1
  }
  if (categoryMatch) score += 3

  const viewedSuburb = (viewed.suburb ?? '').trim().toLowerCase()
  const candidateSuburb = (candidate.suburb ?? '').trim().toLowerCase()
  if (viewedSuburb && candidateSuburb && viewedSuburb === candidateSuburb && !GENERIC_SUBURBS.has(viewedSuburb)) {
    score += 2
    affinitySignals += 1
  }

  const days = dayDiff(viewed.date, candidate.date)

  const km = distanceKm(viewed, candidate)
  if (km != null) {
    if (km <= 2.5) {
      score += 2
      if (days <= PROXIMITY_AFFINITY_MAX_DAYS) affinitySignals += 1
    } else if (km <= 5) {
      score += 1
    }
  }

  const viewedTags = new Set(
    (viewed.subTags ?? []).map((t) => t.trim().toLowerCase()).filter((t) => t && !GENERIC_TAGS.has(t)),
  )
  const sharedTags = (candidate.subTags ?? []).filter((t) => viewedTags.has(t.trim().toLowerCase())).length
  if (sharedTags > 0) {
    score += Math.min(sharedTags, 2)
    affinitySignals += 1
  }

  if (days === 0) score += 2
  else if (days === 1) score += 1

  const affinity = affinitySignals > 0

  return { score, affinity, affinitySignals, categoryMatch, venueMatch, days }
}

/** Minimum score for a candidate to count as genuinely related. */
export const RELATED_MIN_SCORE = 5

/**
 * Case variants of the viewed event's sub-tags for the candidate-pool
 * query. Prisma's `hasSome` on Postgres is an exact match, while stored
 * tags vary in casing ("Live Music" vs "live music") — the pool query
 * asks for the common variants so tag-only candidates actually reach
 * the scorer (which matches case-insensitively). Recall only: extra
 * variants can widen the pool, never the rail.
 */
export function subTagVariants(tags: string[]): string[] {
  const out = new Set<string>()
  for (const tag of tags) {
    const t = tag.trim()
    if (!t) continue
    out.add(t)
    out.add(t.toLowerCase())
    out.add(t.toUpperCase())
    out.add(t.replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
    // Per-segment Title Case for hyphenated tags: "k-pop" → "K-Pop"
    // (the word-based pass above yields "K-pop").
    out.add(t.replace(/(^|-)(\w)/g, (_m, sep: string, ch: string) => sep + ch.toUpperCase()))
  }
  return [...out]
}

/**
 * Candidate-pool window for the rail, centred on the viewed event's own
 * date (−3 days … +14 days) but never starting before today. For an
 * already-ended event the centre clamps to today, so its "Similar events
 * coming up" rail is drawn from upcoming listings — centring on the past
 * date would invert the window (start after end) and silently empty it.
 */
export function relatedWindow(viewedDate: Date | string, today: Date): { start: Date; end: Date } {
  const viewed = typeof viewedDate === 'string' ? new Date(viewedDate) : viewedDate
  const centre = new Date(Math.max(viewed.getTime(), today.getTime()))
  const start = new Date(Math.max(today.getTime(), centre.getTime() - 3 * 86_400_000))
  const end = new Date(centre.getTime() + 14 * 86_400_000)
  return { start, end }
}

/**
 * Pick the rail for `viewed` out of an already visibility-filtered
 * candidate pool (the caller applies the board-visibility predicates).
 * Keeps the long-standing near-duplicate exclusions, drops service
 * listings, then ranks the genuinely related. Returns at most `limit`,
 * and fewer — even zero — when fewer qualify.
 */
export function selectRelated<T extends RelatedSource>(viewed: RelatedSource, candidates: T[], limit = 6): T[] {
  const viewedTitle = normalizeTitle(viewed.title)
  const viewedVenue = normalizeVenue(viewed.venueName)
  const viewedActivity = activityTitle(viewed.title)

  const scored: { row: T; score: number; days: number }[] = []
  for (const row of candidates) {
    if (isServiceListingTitle(row.title)) continue

    // Near-duplicate of the viewed event (the same showing filed by
    // another source) — the exclusions the rail has always applied.
    // The activity-title rule needs a strongly similar venue (>= 0.6,
    // raised from the historical 0.34): at 0.34, two distinct showings
    // of the same activity at namesake venues ("Marrickville Community
    // Hall" vs "Petersham Community Hall" score 0.5) were swallowed as
    // duplicates. Genuine duplicate filings of one showing carry
    // near-identical venue strings and still clear 0.6 comfortably.
    const ts = similarity(viewedTitle, normalizeTitle(row.title))
    const vs = similarity(viewedVenue, normalizeVenue(row.venueName))
    if (ts >= 0.8 && vs >= 0.34) continue
    if (vs >= 0.8 && ts >= 0.55) continue
    const other = activityTitle(row.title)
    if (viewedActivity && other && viewedActivity === other && vs >= 0.6) continue

    const { score, affinity, affinitySignals, categoryMatch, venueMatch } = scoreRelated(viewed, row)
    if (score < RELATED_MIN_SCORE) continue
    if (!affinity) continue
    // Category and venue are the primary keys — but catalogue categories
    // are noisy (a club night filed as "Community"), so two or more
    // independent affinity signals can carry a cross-category candidate
    // on their own.
    if (!categoryMatch && !venueMatch && affinitySignals < 2) continue

    scored.push({ row, score, days: dayDiff(viewed.date, row.date) })
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (a.days !== b.days) return a.days - b.days
    const byDate = new Date(a.row.date).getTime() - new Date(b.row.date).getTime()
    if (byDate !== 0) return byDate
    const byTitle = a.row.title.localeCompare(b.row.title)
    if (byTitle !== 0) return byTitle
    // Final tiebreak on id so the rail order is deterministic across
    // cache rebuilds even when every scored key is identical (pool
    // return order from Postgres is not guaranteed for equal dates).
    return (a.row.id ?? '').localeCompare(b.row.id ?? '')
  })

  return scored.slice(0, limit).map((entry) => entry.row)
}
