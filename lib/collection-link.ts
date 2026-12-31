import { titleHeldBack } from './community-shared'
import { isCancelledStatus } from './status-judgement'
import { isDateStr, isTimeStr } from './local-shared'
import { safeHttpUrl } from './safe-url'

export type CollectionLinkEvent = {
  id: string; status?: string | null; hidden?: boolean; duplicateOfId?: string | null
  title: string; date: string; time: string | null; venueName: string
  suburb: string | null; city?: string | null; category?: string | null
  imageUrl?: string | null; isFree?: boolean; price?: string | null; href?: string | null
}

/** Status variants judge the same however a token spells them. */
export function snapshotStatusHeld(raw: Record<string, unknown>): boolean {
  const norm = (v: unknown) => typeof v === 'string' ? v.trim().toLowerCase().replace(/[\s_-]+/g, '') : ''
  if (isCancelledStatus(typeof raw.status === 'string' ? raw.status : null)) return true
  if (['hidden','deleted','removed','review','inreview','unapproved','rejected','duplicate'].includes(norm(raw.status))) return true
  if (['review','inreview','hidden','unapproved','rejected'].includes(norm(raw.moderationStatus))) return true
  if (raw.approvalState != null && norm(raw.approvalState) !== 'approved') return true
  if (raw.hidden === true || raw.hidden === 1 || norm(raw.hidden) === 'true' || norm(raw.hidden) === 'yes') return true
  if (raw.deletedAt != null && raw.deletedAt !== '' && raw.deletedAt !== false) return true
  if (raw.duplicateOfId != null && raw.duplicateOfId !== '' && raw.duplicateOfId !== false) return true
  return false
}

export function sanitiseCollectionLinkEvent<T extends CollectionLinkEvent>(event: T): T {
  const href = typeof event.href === 'string' ? event.href.trim() : null
  return { ...event, imageUrl: safeHttpUrl(event.imageUrl),
    href: href && /^\/(events|local)\//.test(href) && !href.includes('\\') && !/[\s\x00-\x1f]/.test(href) ? href : null }
}

export function encodeCollectionLink(collection: { name: string; events: CollectionLinkEvent[] }): string {
  const events = collection.events
    .filter((event) => !snapshotStatusHeld(event as unknown as Record<string, unknown>) && !titleHeldBack(event.title))
    .slice(0, 40).map(sanitiseCollectionLinkEvent)
  const payload = { name: collection.name.slice(0, 80), events }
  return btoa(unescape(encodeURIComponent(JSON.stringify(payload)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function decodeCollectionLink(token: unknown): { name: string; events: CollectionLinkEvent[] } | null {
  if (typeof token !== 'string' || !token || token.length > 200_000 || !/^[A-Za-z0-9_-]+$/.test(token)) return null
  try {
    const padded = token.replace(/-/g, '+').replace(/_/g, '/')
    const json = decodeURIComponent(escape(atob(padded)))
    const parsed = JSON.parse(json) as { name?: unknown; events?: unknown }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.name !== 'string' || !parsed.name.trim() || !Array.isArray(parsed.events)) return null
    const text = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : null)
    const events = parsed.events.flatMap((raw) => {
      if (!raw || typeof raw !== 'object') return []
      const event = raw as Record<string, unknown>
      if (typeof event.id !== 'string' || !/^[\w-]{1,128}$/.test(event.id)
        || typeof event.title !== 'string' || titleHeldBack(event.title)
        || !isDateStr(event.date) || (event.time != null && !isTimeStr(event.time))
        || snapshotStatusHeld(event)) return []
      return [{
        id: event.id, title: event.title.slice(0, 300), date: event.date,
        time: isTimeStr(event.time) ? event.time : null,
        venueName: text(event.venueName, 200) ?? '', suburb: text(event.suburb, 120),
        city: text(event.city, 80), category: text(event.category, 80),
        imageUrl: safeHttpUrl(text(event.imageUrl, 1000)), isFree: event.isFree === true,
        price: text(event.price, 80),
        href: (() => { const h = text(event.href, 500)?.trim(); return h && /^\/(events|local)\//.test(h) && !h.includes('\\') ? h : null })(),
      }]
    }).slice(0, 40)
    return { name: titleHeldBack(parsed.name) ? 'Shared collection' : parsed.name.slice(0, 80), events }
  } catch { return null }
}
