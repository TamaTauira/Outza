/** Client-safe constants for local business recommendations. */
import { safeHttpUrl } from './safe-url'
export const LOCAL_AD_KINDS = [
  { key: 'DINING', label: 'Dinner', hint: 'Restaurant or pre-show dining' },
  { key: 'BAR', label: 'Bar', hint: 'Drinks before or after' },
  { key: 'PARKING', label: 'Parking', hint: 'Car park or parking service' },
  { key: 'EXPERIENCE', label: 'Experience', hint: 'Tours, activities, things to do nearby' },
  { key: 'SERVICE', label: 'Service', hint: 'Transport, accommodation and other services' },
] as const
export type LocalAdKind = (typeof LOCAL_AD_KINDS)[number]['key']
export const isLocalAdKind = (k: unknown): k is LocalAdKind => LOCAL_AD_KINDS.some((x) => x.key === k)
export const kindLabel = (k: string) => LOCAL_AD_KINDS.find((x) => x.key === k)?.label ?? 'Local pick'

/**
 * The description as the server measures it (PRO-22): trimmed, with runs of
 * whitespace collapsed. The purchase form counts this normalised length so
 * its counter, alert and submit guard judge exactly what validateLocalAd
 * in lib/local-ads will judge — never stricter, never looser.
 */
export const normaliseBlurb = (s: string) => s.trim().replace(/\s+/g, ' ')

/**
 * The business name as the server measures it: trimmed, with runs of
 * whitespace collapsed — the same normalisation validateLocalAd applies
 * before its 2–60 length check, so the form's counter and guard judge
 * exactly what the server will judge.
 */
export const normaliseBusinessName = (s: string) => s.trim().replace(/\s+/g, ' ')

/** The address as the server measures it: trimmed, nothing else. */
export const normaliseAddress = (s: string) => s.trim()

/**
 * The website/booking link as the server stores it, before the length
 * limit is applied: trimmed, https:// assumed when missing, then parsed
 * and serialised. Null when it does not parse as an http(s) URL with a
 * dotted host. validateLocalAd refuses a purchase whose serialised form
 * exceeds LIMITS.url, so the form counts this length — never the raw
 * text.
 */
export function serialiseLocalAdUrl(raw: string): string | null {
  let s = raw.trim()
  if (!s) return null
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`
  // Shared URL judgement (RED 792 Low/M8): credentials and
  // private hosts refuse, a legitimate non-default port stays.
  const clean = safeHttpUrl(s)
  if (!clean || !/^https?:\/\//i.test(clean)) return null
  try { return new URL(clean).toString() } catch { return null }
}

/** One live recommendation per event. A second purchase is refused so ads cannot stack on the same listing. */
export const MAX_ADS_PER_EVENT = 1
export const LIMITS = { businessName: 60, blurb: 160, address: 120, url: 300 }

/**
 * Who sees the "Make a night of it" slot on an event page (PRO-21). Tama's
 * call, 2026-11-29: everyone — signed-out visitors, plain consumer accounts
 * and promoters alike — so a venue owner on a plain account can see the
 * product exists. Visibility is not the purchase gate: the checkout API
 * still requires a signed-in promoter (401 signed-out, 403 non-promoter),
 * so this decision depends only on the slot's own state, never the role.
 */
export function localAdSlotVisibility({ adCount, slotsLeft, youHaveOne }: { adCount: number; slotsLeft: number; youHaveOne: boolean }) {
  return {
    // Render when there is a live recommendation to show or a slot to sell.
    showSection: adCount > 0 || slotsLeft > 0,
    // "Put your venue here" renders for every audience while a slot is
    // free and the viewer has not already taken it.
    showBuyButton: slotsLeft > 0 && !youHaveOne,
  }
}

/** Ads run until the end of the event's final day (plus a day of grace for late finishes). */
export const adEndsAt = (ev: { date: Date; endDate: Date | null }) => new Date((ev.endDate ?? ev.date).getTime() + 24 * 3600e3)

/** Event statuses that can still take a local recommendation. */
export const LOCAL_AD_BOOKABLE_STATUSES: readonly string[] = ['SCHEDULED', 'RESCHEDULED']

/**
 * Whether an event can still take a local recommendation — one definition,
 * two enforcers. Checkout validation (validateLocalAd in lib/local-ads)
 * refuses an unbookable event with a 409; the public slot feed reports
 * slotsLeft: 0 for one, so an ended event's page keeps showing any live
 * recommendations but never offers a purchase checkout would refuse.
 */
export function localAdEventBookable(ev: { date: Date; endDate: Date | null; status: string }, now: Date = new Date()) {
  return adEndsAt(ev) > now && LOCAL_AD_BOOKABLE_STATUSES.includes(ev.status)
}
