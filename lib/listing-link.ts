/**
 * Outbound listing links. Client-safe.
 * Ticket URL, then the source listing, then the organiser, then a search on that source's site.
 * Labels say where the click goes, never that VibePeep sells anything.
 * ONE label per surface slot (N6): the full label is "Tickets at organiser"
 * when a ticket link exists and "Organiser site" when it doesn't — the
 * rule depends only on the ticket link, never on which field supplied the
 * URL, so the same exit carries one name on every surface. The sticky
 * bar's short form (barLabel) is the same rule shortened for a 390px
 * bar: "Tickets" / "Organiser site".
 */
import { SOURCES } from '@/lib/quality'
import { eventPath } from '@/lib/seo'

/** Campaign and affiliate parameters. Event, session and product ids stay. */
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'fbclid', 'gclid', 'gclsrc', 'dclid', 'mc_cid', 'mc_eid', 'igshid', 'yclid',
  '_ga', '_gl', 'mkt_tok', 'fb_action_ids', 'fb_action_types', 'fb_source',
  'vero_id', '_hsenc', '_hsmi', 'hsa_cam', 'hsa_grp', 'hsa_mt', 'hsa_src',
  'hsa_ad', 'hsa_acc', 'hsa_net', 'hsa_kw', 'hsa_ver',
  'aff', 'affiliate', 'ref', 'referral', 'cmp', 'irclickid', 'clickid', 'dicbo',
])

export function isTrackingParam(key: string): boolean {
  const name = key.toLowerCase()
  return TRACKING_PARAMS.has(name) || name.startsWith('utm_') || name.startsWith('utm-')
}

/** The organiser or ticketing URL with affiliate and campaign parameters removed. */
export function stripTrackingParams(raw?: string | null): string | null {
  const url = usableUrl(raw)
  if (!url) return null
  let parsed: URL
  try { parsed = new URL(url) } catch { return url }
  let changed = false
  for (const key of [...parsed.searchParams.keys()]) {
    if (!isTrackingParam(key)) continue
    parsed.searchParams.delete(key)
    changed = true
  }
  return changed ? parsed.toString() : url
}

const TICKET_HOST = /(^|\.)(ticketmaster|ticketek|eventbrite|humanitix|moshtix|oztix|tixr|trybooking|stickytickets|eventfinda|tixel|dice)\./i

/** Brisbane City Council's old /trumba links 301 to the generic What's on page and drop the event. */
const BCC_EVENT_PAGE = 'https://www.trumba.com/calendars/brisbane-city-council'

export function bccEventIdFromUrl(raw?: string | null): string | null {
  if (!raw) return null
  let text = String(raw)
  try { text = decodeURIComponent(text) } catch { /* the raw link still gets a chance */ }
  const match = text.match(/eventid=(\d+)/i)
  return match?.[1] ?? null
}

/** Event-specific Trumba page. The council host no longer keeps the event id. */
export function bccEventPageUrl(eventId: string): string {
  return `${BCC_EVENT_PAGE}?eventid=${eventId}`
}

export function isGenericCouncilLanding(raw?: string | null): boolean {
  const url = usableUrl(raw)
  if (!url || bccEventIdFromUrl(url)) return false
  try {
    const parsed = new URL(url)
    if (!/(^|\.)brisbane\.qld\.gov\.au$/i.test(parsed.hostname)) return false
    return /\/trumba\/?$/i.test(parsed.pathname) || /what-s-on-in-brisbane\/?$/i.test(parsed.pathname)
  } catch {
    return false
  }
}

/** Point a stored council link at the event, when the id is still in the URL. */
export function rewriteCouncilListingUrl(raw?: string | null): string | null {
  const url = usableUrl(raw)
  if (!url) return null
  const id = bccEventIdFromUrl(url)
  if (!id) return url
  try {
    const host = new URL(url).hostname
    if (/(^|\.)brisbane\.qld\.gov\.au$/i.test(host) || /(^|\.)trumba\.com$/i.test(host)) return bccEventPageUrl(id)
  } catch { /* keep the original */ }
  return url
}

export function usableUrl(raw?: string | null): string | null {
  if (!raw) return null
  const trimmed = String(raw).trim()
  if (!trimmed || /^(undefined|null)$/i.test(trimmed)) return null
  let parsed: URL
  try { parsed = new URL(trimmed) } catch { return null }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (!parsed.hostname.includes('.')) return null
  if (/\/(?:undefined|null)\/?$/i.test(parsed.pathname)) return null
  return parsed.toString().slice(0, 500)
}

/** Humanitix used to glue the slug onto the hostname. Split that back into a path. */
export function repairKnownListingUrl(raw?: string | null, source?: string | null): string | null {
  const url = usableUrl(raw)
  if (!url) return null
  if (source !== 'humanitix' && !/humanitix\.com/i.test(url)) return url
  try {
    const u = new URL(url)
    const glued = /^(events\.humanitix\.com)(.+)$/i.exec(u.hostname)
    if (!glued?.[2]) return url
    const path = `${glued[2].replace(/^\/+/, '')}${u.pathname === '/' ? '' : u.pathname}`
    return usableUrl(`https://${glued[1]}/${path}${u.search}`) ?? url
  } catch {
    return url
  }
}

export function joinOriginPath(origin: string, path?: string | null): string | null {
  const raw = String(path ?? '').trim()
  if (!raw || /^(undefined|null)$/i.test(raw)) return null
  if (/^https?:\/\//i.test(raw)) return usableUrl(raw)
  let base = origin.trim()
  if (!/^https?:\/\//i.test(base)) base = `https://${base}`
  const root = base.replace(/\/+$/, '')
  const rel = raw.replace(/^\/+/, '')
  if (!rel) return null
  return usableUrl(`${root}/${rel}`)
}

export function humanitixEventUrl(hostname: unknown, slug: unknown): string | null {
  const rawSlug = String(slug ?? '').trim()
  if (!rawSlug || /^(undefined|null)$/i.test(rawSlug)) return null
  if (/^https?:\/\//i.test(rawSlug)) return usableUrl(rawSlug)
  let host = String(hostname ?? '').trim() || 'https://events.humanitix.com'
  if (!/^https?:\/\//i.test(host)) host = `https://${host}`
  return joinOriginPath(host, rawSlug)
}

export function firstListingUrl(row: Record<string, unknown> | null | undefined, keys: string[]): string | null {
  if (!row) return null
  for (const key of keys) {
    const value = row[key]
    if (typeof value === 'string') {
      const url = usableUrl(value)
      if (url) return url
    } else if (value && typeof value === 'object' && 'url' in value && typeof (value as { url?: unknown }).url === 'string') {
      const url = usableUrl((value as { url: string }).url)
      if (url) return url
    }
  }
  return null
}

/**
 * True when this URL is where someone buys a ticket.
 * Ticketing-source ticket fields count even on an unfamiliar host. A promoter ticket field does too.
 * Any other field counts only when the host is a known ticket seller.
 */
export function isTicketLink(url: string, source?: string | null, field: 'ticket' | 'source' | 'organiser' = 'ticket'): boolean {
  try {
    if (TICKET_HOST.test(new URL(url).hostname)) return true
  } catch {
    return false
  }
  if (field !== 'ticket' || !source) return false
  if (source === 'promoter') return true
  return SOURCES[source]?.kind === 'ticketing'
}

const q = (title: string) => encodeURIComponent(title.trim().slice(0, 180))

/** Search the source's own site for the event title. Unknown sources get a web search. */
export function sourceSearchUrl(source?: string | null, title?: string | null): string {
  const name = (title ?? '').trim() || 'events'
  switch (source) {
    case 'ticketmaster':
      return `https://www.ticketmaster.com.au/search?q=${q(name)}`
    case 'eventbrite':
      return `https://www.eventbrite.com.au/d/australia/events/?q=${q(name)}`
    case 'humanitix':
      return `https://humanitix.com/au/search?query=${q(name)}`
    case 'moshtix':
      return `https://www.moshtix.com.au/v2/search?query=${q(name)}`
    case 'oztix':
      return `https://www.oztix.com.au/search?q=${q(name)}`
    case 'ticketek':
      return `https://premier.ticketek.com.au/search/SearchResults.aspx?k=${q(name)}`
    case 'cityofsydney':
      return `https://whatson.cityofsydney.nsw.gov.au/search?q=${q(name)}`
    case 'brisbanecouncil':
      return `https://www.brisbane.qld.gov.au/events-arts-and-culture/what-s-on-in-brisbane/event-search?q=${q(name)}`
    case 'frontier':
      return `https://www.frontiertouring.com/?s=${q(name)}`
    case 'curated':
      return `https://www.google.com/search?q=${q(`${name} official`)}`
    case 'promoter':
      return `https://www.google.com/search?q=${q(`${name} tickets`)}`
    default:
      return `https://www.google.com/search?q=${q(`${name} tickets`)}`
  }
}

export type OutboundKind = 'ticket' | 'source' | 'organiser' | 'search'
export interface OutboundLink {
  href: string
  label: 'Tickets at organiser' | 'Organiser site' | 'More info'
  /** Short form of the same per-slot label, for the event page's sticky bar (N1/N6). */
  barLabel: 'Tickets' | 'Organiser site' | 'More info'
  kind: OutboundKind
}

export function eventOutbound(ev: {
  id?: string | null
  title?: string | null
  ticketUrl?: string | null
  sourceUrl?: string | null
  organiserUrl?: string | null
  source?: string | null
}): OutboundLink | null {
  const ticket = rewriteCouncilListingUrl(usableUrl(repairKnownListingUrl(ev.ticketUrl, ev.source)))
  const source = rewriteCouncilListingUrl(usableUrl(repairKnownListingUrl(ev.sourceUrl, ev.source)))
  const org = usableUrl(ev.organiserUrl)
  let chosen = ticket
    ? { href: ticket, field: 'ticket' as const, kind: 'source' as const }
    : source
      ? { href: source, field: 'source' as const, kind: 'source' as const }
      : org
        ? { href: org, field: 'organiser' as const, kind: 'organiser' as const }
        : null
  if (chosen && isGenericCouncilLanding(chosen.href)) chosen = null
  if (!chosen) {
    if (ev.source === 'community' && ev.id) return { href: eventPath({ id: ev.id, title: ev.title }), label: 'More info', barLabel: 'More info', kind: 'source' }
    const href = sourceSearchUrl(ev.source, ev.title)
    // A web search is not a ticket page. Callers hide the button instead of sending people to Google.
    if (/google\.com\/search/i.test(href)) return null
    return { href, label: 'Organiser site', barLabel: 'Organiser site', kind: 'search' }
  }
  const href = stripTrackingParams(chosen.href) ?? chosen.href
  if (isTicketLink(chosen.href, ev.source, chosen.field)) {
    return { href, label: 'Tickets at organiser', barLabel: 'Tickets', kind: 'ticket' }
  }
  return { href, label: 'Organiser site', barLabel: 'Organiser site', kind: chosen.kind }
}

/** Normalise URLs before they are stored. A non-ticket URL is kept as the source page, not as a ticket link. */
export function normalizeListingUrls(input: {
  source: string
  ticketUrl?: string | null
  sourceUrl?: string | null
  organiserUrl?: string | null
}): { ticketUrl: string | null; sourceUrl: string | null; organiserUrl: string | null } {
  let ticket = stripTrackingParams(rewriteCouncilListingUrl(usableUrl(repairKnownListingUrl(input.ticketUrl, input.source))))
  let source = stripTrackingParams(rewriteCouncilListingUrl(usableUrl(repairKnownListingUrl(input.sourceUrl, input.source))))
  const organiserUrl = stripTrackingParams(usableUrl(input.organiserUrl))
  if (ticket && !isTicketLink(ticket, input.source, 'ticket')) {
    if (!source) source = ticket
    ticket = null
  }
  if (!source) source = ticket ?? organiserUrl
  return { ticketUrl: ticket, sourceUrl: source, organiserUrl }
}
