/** Shared cache for public listings. Long enough to skip repeat reads, short of 15 minutes. */
export const PUBLIC_S_MAXAGE_SECONDS = 600
export const PUBLIC_SWR_SECONDS = 300
/** Data cache and ISR window for the same public listings. */
export const PUBLIC_REVALIDATE_SECONDS = 600
/** Invalidated after a listings ingest so the next origin read is fresh. */
export const PUBLIC_EVENT_TAG = 'events-public'
/**
 * The warm-only families — suburb lists/totals, the topic
 * totals the city counts read through, and the city/topic
 * landing data — ride their own tag,
 * invalidated only by the totals warm that refills them. They
 * used to share PUBLIC_EVENT_TAG, so any off-day invalidation
 * (daily quality merge, promoter edit, moderation, ops apply)
 * wiped the warmed entries with no refill until the next
 * 48-hour burst — counts absent for up to ~48 hours in a cold
 * process. On their own tag they survive off-day invalidations
 * and stay bounded by their payload computedAt age judgement
 * (50 hours, lib/seo-server) instead. The guide model rides
 * this tag too, so the warm and a moderation bust can expire
 * it for refill; it is never on the public tag.
 */
export const SUBURB_EVENT_TAG = 'events-suburbs'
/**
 * The moderation-bust epoch entry (lib/public-cache): a held or
 * removed listing must leave the guide pages promptly, but the
 * warm-only families cannot refill in a render, so expiring
 * their tag alone would leave last-good memo/fallback serves
 * carrying the listing for up to the 50-hour cadence bound.
 * The epoch is the shared instant of the last moderation-class
 * bust; guide reads refuse any payload or memo computed at or
 * before it, so they degrade (no list/count/model) until the
 * warm stores a post-bust computation.
 */
export const MODERATION_EVENT_TAG = 'events-moderation'

/** CDN cache for public JSON that does not depend on the signed-in visitor. */
export function publicCacheHeaders(seconds = PUBLIC_S_MAXAGE_SECONDS, swr = PUBLIC_SWR_SECONDS): Record<string, string> {
  const shared = `public, s-maxage=${seconds}, stale-while-revalidate=${swr}`
  return {
    'Cache-Control': `public, max-age=30, s-maxage=${seconds}, stale-while-revalidate=${swr}`,
    'Vercel-CDN-Cache-Control': shared,
  }
}

export const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store' }

/** Auth.js session cookie. Reading it off the request does not by itself personalise the body. */
export function hasSessionCookie(cookies: { name: string }[]): boolean {
  return cookies.some((cookie) => cookie.name === 'authjs.session-token' || cookie.name === '__Secure-authjs.session-token')
}
