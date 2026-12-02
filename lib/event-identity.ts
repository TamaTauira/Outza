/**
 * Multi-layer duplicate decision used before a listing is created or merged.
 * Exact identifiers outrank text. Text never reaches the automatic-link band
 * on its own. These thresholds are design rules, not measured probabilities.
 */
import { isTrackingParam, usableUrl } from '@/lib/listing-link'
import { equivalentTitles, isWeakVenueName, pinsNear, sharesStreet, showTitlesNear, suburbLabelMatch, titleIsTourOf, venuesMatch } from '@/lib/place-match'
import { isSameEvent, normalizeTitle, normalizeVenue, similarity } from '@/lib/quality'
import { conflictingRooms, resolveVenueIdentity, sameVenueIdentity } from '@/lib/venue-identity'

export const DUPLICATE_THRESHOLDS = {
  /** Automatic link only with a strong identifier and no material contradiction. */
  auto: 98,
  /** Automatic link only when an independent fact corroborates the title. */
  corroborate: 85,
  /** Below this, keep the listings apart. */
  review: 70,
} as const

const SESSION_MINUTES = 45

export type IdentityEvent = {
  title: string
  venueName: string
  city?: string | null
  date: string
  time?: string | null
  source?: string | null
  organiserName?: string | null
  externalId?: string | null
  url?: string | null
  address?: string | null
  status?: string | null
  price?: string | null
  lat?: number | null
  lng?: number | null
}

export type DuplicateAction = 'link' | 'review' | 'separate'

export type DuplicateDecision = {
  action: DuplicateAction
  confidence: number
  layer: 'exact_id' | 'exact_url' | 'title' | 'venue' | 'session' | 'date' | 'organiser' | 'address'
  reasons: string[]
  contradictions: string[]
}

const OWNERSHIP_KEYS = ['promoterId', 'venueId', 'duplicateOfId', 'organiserEditedAt', 'manageTokenHash', 'contactEmail', 'claims'] as const

/** A source link may fill public listing fields. It must not move ownership. */
export function assertNoOwnershipTransfer(patch: Record<string, unknown>) {
  for (const key of OWNERSHIP_KEYS) {
    if (key in patch) throw new Error(`source link cannot set ${key}`)
  }
}

export function canonicalizeListingUrl(raw?: string | null): string | null {
  const url = usableUrl(raw)
  if (!url) return null
  let parsed: URL
  try { parsed = new URL(url) } catch { return null }
  if (parsed.pathname === '/' || /\/search\b/i.test(parsed.pathname)) return null
  parsed.hash = ''
  parsed.hostname = canonicalHost(parsed.hostname)
  const kept = [...parsed.searchParams.entries()].filter(([key]) => !isTrackingParam(key))
  kept.sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
  parsed.search = ''
  for (const [key, value] of kept) parsed.searchParams.append(key, value)
  if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, '')
  return parsed.toString()
}

/** Frontier's public site and its CoreDNA host are one listing page. */
const FRONTIER_HOSTS = new Set(['frontiertouringcom.coredna.site', 'frontiertouring.com', 'www.frontiertouring.com'])

function canonicalHost(host: string): string {
  const name = host.toLowerCase().replace(/\.$/, '')
  if (FRONTIER_HOSTS.has(name)) return 'www.frontiertouring.com'
  return name
}

/**
 * Every stored spelling of a listing URL.
 * New rows use the canonical host. Older Frontier rows keep the CoreDNA host.
 */
export function listingUrlAliases(raw?: string | null): string[] {
  const canonical = canonicalizeListingUrl(raw)
  if (!canonical) return []
  const urls = new Set<string>([canonical])
  try {
    const parsed = new URL(canonical)
    if (parsed.hostname === 'www.frontiertouring.com') {
      for (const host of FRONTIER_HOSTS) {
        const copy = new URL(canonical)
        copy.hostname = host
        urls.add(copy.toString())
      }
    }
  } catch { /* a canonical URL from the parser is well formed */ }
  return [...urls]
}

export function sessionDate(sessionKey?: string | null): string | null {
  const date = sessionKey?.split('|')[0] ?? ''
  return /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null
}

function sessionClock(sessionKey?: string | null): string | null {
  const time = sessionKey?.split('|')[1] ?? ''
  const match = time.match(/^(\d{1,2}):(\d{2})/)
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : null
}

function clockKey(value?: string | null): string | null {
  const match = value?.match(/^(\d{1,2}):(\d{2})/)
  return match ? `${match[1].padStart(2, '0')}:${match[2]}` : null
}

/**
 * The source row for this URL and start.
 * A tour page is one URL for many dates, so a different date is never this row.
 * One clock being blank is the same start. Two different clocks on that date are not.
 */
export function matchSourceSession(
  rows: { eventId: string; sessionKey: string | null }[],
  input: { date: string; time?: string | null },
): string | null {
  const want = clockKey(input.time)
  const sameDay = rows.filter((row) => sessionDate(row.sessionKey) === input.date)
  if (want) {
    const timed = sameDay.filter((row) => sessionClock(row.sessionKey) === want)
    if (timed.length === 1) return timed[0].eventId
    if (timed.length > 1) return null
    const open = sameDay.filter((row) => !sessionClock(row.sessionKey))
    if (open.length === 1 && sameDay.length === 1) return open[0].eventId
    return null
  }
  return sameDay.length === 1 ? sameDay[0].eventId : null
}

export type SourceKeyHit = {
  eventId: string
  /** The source id moved to a new date. A shared listing URL must not do this. */
  reschedule: boolean
}

/**
 * Resolve the rows remembered for one source id against an incoming save.
 * A session match wins. A single remembered session on a different date is
 * otherwise a reschedule — the record moved — but not when the save declares
 * itself one session of a multi-session listing: there the other sessions
 * are siblings, not moves, so an unmatched session resolves to nothing and
 * the caller creates its own row, with its own remembered sessionKey.
 * Without that distinction, spans 2..n of a split multi-day run each read as
 * a reschedule of the first span's row and moved it day by day, leaving one
 * row on the last day and destroying the earlier sessions.
 */
export function resolveSourceKeyHit(
  rows: { eventId: string; sessionKey: string | null }[],
  input: { date: string; time?: string | null },
  opts?: { multiSession?: boolean },
): SourceKeyHit | null {
  const matched = matchSourceSession(rows, input)
  if (matched) return { eventId: matched, reschedule: false }
  if (opts?.multiSession) return null
  // One source id changing date is a reschedule. A tour page is not one id.
  if (rows.length === 1 && sessionDate(rows[0].sessionKey) && sessionDate(rows[0].sessionKey) !== input.date) {
    return { eventId: rows[0].eventId, reschedule: true }
  }
  if (rows.length === 1 && !rows[0].sessionKey) return { eventId: rows[0].eventId, reschedule: false }
  return null
}

function minutes(value?: string | null): number | null {
  const match = value?.match(/^(\d{1,2}):(\d{2})/)
  return match ? Number(match[1]) * 60 + Number(match[2]) : null
}

function organiserAgrees(a?: string | null, b?: string | null): boolean {
  const left = (a ?? '').trim().toLowerCase()
  const right = (b ?? '').trim().toLowerCase()
  if (!left || !right) return true
  if (left === right || left.includes(right) || right.includes(left)) return true
  return similarity(left, right) >= 0.5
}

function normAddress(value?: string | null): string {
  return (value ?? '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim()
}

function decision(
  action: DuplicateAction,
  confidence: number,
  layer: DuplicateDecision['layer'],
  reasons: string[],
  contradictions: string[] = [],
): DuplicateDecision {
  return { action, confidence, layer, reasons, contradictions }
}

function band(score: number, corroborated: boolean, contradictions: string[], layer: DuplicateDecision['layer'], reasons: string[]): DuplicateDecision {
  if (contradictions.length && score < DUPLICATE_THRESHOLDS.auto) {
    if (score >= DUPLICATE_THRESHOLDS.review) return decision('review', score, layer, reasons, contradictions)
    return decision('separate', score, layer, reasons, contradictions)
  }
  if (score >= DUPLICATE_THRESHOLDS.auto && contradictions.length === 0) return decision('link', score, layer, reasons, contradictions)
  if (score >= DUPLICATE_THRESHOLDS.corroborate && corroborated && contradictions.length === 0) return decision('link', score, layer, reasons, contradictions)
  if (score >= DUPLICATE_THRESHOLDS.review) return decision('review', score, layer, reasons, contradictions)
  return decision('separate', score, layer, reasons, contradictions)
}

/**
 * Decide whether two listings are the same public event.
 * Same-source rows with different external ids stay separate, including extra sessions.
 * Recurring dates stay separate unless the external id says the record moved.
 */
export function decideDuplicate(a: IdentityEvent, b: IdentityEvent): DuplicateDecision {
  const reasons: string[] = []
  const sameSource = !!a.source && a.source === b.source
  const sameExternal = sameSource && !!a.externalId && a.externalId === b.externalId
  const urlA = canonicalizeListingUrl(a.url)
  const urlB = canonicalizeListingUrl(b.url)
  const sameUrl = !!urlA && urlA === urlB

  if (sameSource && a.externalId && b.externalId && a.externalId !== b.externalId) {
    const sameDay = !!a.date && a.date === b.date
    const startA = minutes(a.time)
    const startB = minutes(b.time)
    const differentSession = startA != null && startB != null && Math.abs(startA - startB) > 10
    if (!sameDay || differentSession) return decision('separate', 15, 'exact_id', ['Different ids from the same source'])
  }
  if (sameExternal) {
    const moved = a.date !== b.date
    return decision('link', 100, 'exact_id', ['Same source id'], moved ? ['rescheduled'] : [])
  }
  if (a.date && b.date && a.date !== b.date) {
    if (sameUrl) return decision('review', 80, 'exact_url', ['Same listing URL on a different date'], ['date'])
    return decision('separate', 20, 'date', ['Different dates'])
  }
  if (!a.date || !b.date || a.date !== b.date) return decision('separate', 10, 'date', ['Missing date'])

  // One listing page and one start is one row, even when an earlier import
  // copied another night's venue onto it. A later start on that page stays separate.
  const ta = minutes(a.time)
  const tb = minutes(b.time)
  if (sameUrl && (ta == null || tb == null || Math.abs(ta - tb) <= SESSION_MINUTES)) {
    return decision('link', 99, 'exact_url', ['Same listing URL and session'], a.status && b.status && a.status !== b.status ? ['status'] : [])
  }

  const venueA = resolveVenueIdentity(a.venueName, a.city)
  const venueB = resolveVenueIdentity(b.venueName, b.city)
  if (venueA && venueB && venueA.id !== venueB.id) {
    return decision('separate', 25, 'venue', ['Different canonical venues'])
  }
  if (conflictingRooms(venueA, venueB)) {
    return decision('separate', 30, 'venue', ['Different rooms in the same venue'])
  }

  const addressA = normAddress(a.address)
  const addressB = normAddress(b.address)
  const venueSim = similarity(normalizeVenue(a.venueName), normalizeVenue(b.venueName))
  const sharedAddress = !!addressA && addressA === addressB
  const titlesEquivalent = equivalentTitles(a.title, b.title)
  const titlesMatch = titlesEquivalent || titleIsTourOf(a.title, b.title)
  const timesEqual = ta != null && tb != null && ta === tb
  const timesOpen = timesEqual || ta == null || tb == null || Math.abs((ta ?? 0) - (tb ?? 0)) <= 10
  if (sharedAddress && !sameVenueIdentity(venueA, venueB) && venueSim < 0.5 && !(titlesMatch && timesEqual)) {
    return decision('separate', 35, 'address', ['Shared street address with different venue names'])
  }

  if (ta != null && tb != null && Math.abs(ta - tb) > SESSION_MINUTES) {
    const earlyTitle = similarity(normalizeTitle(a.title), normalizeTitle(b.title))
    const sameShow = earlyTitle >= 0.85 && (sameVenueIdentity(venueA, venueB) || venueSim >= 0.5)
    if (sameShow) return decision('separate', 40, 'session', ['Start times are different sessions'])
    return decision('separate', 30, 'title', ['Different listings'])
  }
  if (!organiserAgrees(a.organiserName, b.organiserName)) {
    return decision('separate', 45, 'organiser', ['Organiser names disagree'])
  }

  const place = { venueName: a.venueName, address: a.address }
  const otherPlace = { venueName: b.venueName, address: b.address }
  const sameVenue = venuesMatch(a.venueName, b.venueName)
  // A tour subtitle can share a street with a different room. The street link stays
  // for an identical title, which is how a street-only listing meets the named venue.
  const samePlace = sameVenue
    || (titlesEquivalent && sharesStreet(place, otherPlace))
    || pinsNear({ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng })
    || (timesEqual && suburbLabelMatch(place, otherPlace))
  if (titlesMatch && timesOpen && samePlace) {
    return decision('link', 92, sameVenue ? 'venue' : 'address', [
      'Same title and start time',
      sameVenue ? 'Same venue' : 'Shared street',
    ])
  }

  // A spelling variant of the same show ("Antartica" for "Antarctica", an
  // inserted "Music") at the same named venue at exactly the same start
  // time is the same listing posted twice. This sits ahead of the
  // same-source guard below, in the same position the identical-title
  // link above already occupies: a source that double-posts a show under
  // a variant title is the case that guard otherwise keeps apart
  // forever. Distinct sessions are already excluded above (different
  // start times), different venues and conflicting rooms returned
  // earlier, and a placeholder or suburb-only venue name is not evidence
  // two listings share a place.
  if (
    timesEqual
    && (sameVenueIdentity(venueA, venueB) || sameVenue)
    && !isWeakVenueName(a.venueName, a.address)
    && !isWeakVenueName(b.venueName, b.address)
    && !(a.status && b.status && a.status !== b.status)
    && showTitlesNear(a.title, b.title)
  ) {
    return decision('link', 92, 'venue', [
      'Near-identical title at the same venue and start time',
      'Same venue',
    ])
  }

  if (sameSource && !isSameEvent(
    { title: a.title, venueName: a.venueName, time: a.time, source: a.source ?? undefined },
    { title: b.title, venueName: b.venueName, time: b.time, source: b.source ?? undefined },
  )) {
    return decision('separate', 40, 'title', ['Same source treats this as a different listing'])
  }

  const titleSim = similarity(normalizeTitle(a.title), normalizeTitle(b.title))
  let score = 0
  if (titleSim === 1) score += 40
  else if (titleSim >= 0.85) score += 34
  else if (titleSim >= 0.6) score += 24
  else score += 8
  reasons.push(`title ${titleSim.toFixed(2)}`)

  const canonical = sameVenueIdentity(venueA, venueB)
  if (canonical) score += 30
  else if (venueSim >= 0.5) score += 22
  else if (!normalizeVenue(a.venueName) || !normalizeVenue(b.venueName)) score += 8
  reasons.push(canonical ? 'canonical venue' : `venue ${venueSim.toFixed(2)}`)

  if (ta != null && tb != null && ta === tb) score += 20
  else if (ta != null && tb != null) score += 16
  else score += 8
  if (a.organiserName && b.organiserName) score += 8
  score = Math.min(97, score)

  const corroborated = canonical || (titleSim >= 0.85 && venueSim >= 0.5 && (ta == null || tb == null || Math.abs(ta - tb) <= SESSION_MINUTES))
  const result = band(score, corroborated, [], canonical ? 'venue' : 'title', reasons)
  if (a.status && b.status && a.status !== b.status) result.contradictions.push('status')
  return result
}

export type CatalogueAudit = {
  valid: number
  alreadyPresent: number
  confirmedNew: number
  additionalSessions: number
  enrichmentOpportunities: number
  uncertain: number
  cancelledOrOutdated: number
  /** Confirmed new occurrences divided by valid occurrences. Null when nothing was valid. */
  uniqueRate: number | null
}

function bestMatch(row: IdentityEvent, pool: IdentityEvent[]): { decision: DuplicateDecision; other: IdentityEvent } | null {
  let best: { decision: DuplicateDecision; other: IdentityEvent } | null = null
  for (const other of pool) {
    const found = decideDuplicate(row, other)
    if (!best || found.confidence > best.decision.confidence || (found.confidence === best.decision.confidence && found.action === 'link' && best.decision.action !== 'link')) {
      best = { decision: found, other }
    }
  }
  return best
}

function hasText(value?: string | null): boolean {
  return !!value && value.trim().length > 0
}

/**
 * Compare one source sample with listings already on the board.
 * Comparison is limited to the same calendar date. A later occurrence is a new row.
 */
export function compareCatalogue(source: IdentityEvent[], catalogue: IdentityEvent[]): CatalogueAudit {
  const byDate = new Map<string, IdentityEvent[]>()
  for (const row of catalogue) {
    const list = byDate.get(row.date) ?? []
    list.push(row)
    byDate.set(row.date, list)
  }
  const audit: CatalogueAudit = {
    valid: 0,
    alreadyPresent: 0,
    confirmedNew: 0,
    additionalSessions: 0,
    enrichmentOpportunities: 0,
    uncertain: 0,
    cancelledOrOutdated: 0,
    uniqueRate: null,
  }
  for (const row of source) {
    if (!row.title?.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)) continue
    if (row.status === 'CANCELLED' || row.status === 'POSTPONED' || row.status === 'RESCHEDULED') {
      audit.cancelledOrOutdated++
      continue
    }
    audit.valid++
    const pool = byDate.get(row.date) ?? []
    const found = bestMatch(row, pool)
    const match = found?.decision ?? null
    if (!match || match.action === 'separate') {
      if (match?.layer === 'session') audit.additionalSessions++
      audit.confirmedNew++
      continue
    }
    if (match.action === 'review') {
      audit.uncertain++
      continue
    }
    audit.alreadyPresent++
    const other = found?.other
    if (other && ((hasText(row.time) && !hasText(other.time)) || (hasText(row.address) && !hasText(other.address)) || (hasText(row.price) && !hasText(other.price)) || (hasText(row.url) && !hasText(other.url)))) {
      audit.enrichmentOpportunities++
    }
  }
  audit.uniqueRate = audit.valid ? audit.confirmedNew / audit.valid : null
  return audit
}
