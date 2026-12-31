import { createHash } from 'node:crypto'
import { clientIpFromHeaders } from '@/lib/report-rate-limit'
import { takeRateLimit } from '@/lib/upload-rate-limit'

/**
 * Per-IP rate limits for the public, unauthenticated endpoints that cost
 * real money or write rows / counters with no account to key on
 * (Phase 1 security report §3 F-06, Phase 2 Job 4):
 *
 * - POST /api/ai-search and POST /api/local/extract — LLM-backed, so an
 *   unbounded caller is unbounded AI Gateway spend.
 * - The public beacons (event click / event signal / venue signal /
 *   local-ads itinerary impressions) — each call increments a counter a
 *   promoter or advertiser reads as real engagement.
 * - POST /api/suggestions and POST /api/sponsorships/quote — each call
 *   writes a database row / sales lead.
 *
 * This reuses the repo's established limiter pattern rather than inventing
 * a new one: the durable Postgres fixed-window counter in
 * lib/upload-rate-limit.ts (`takeRateLimit`, shared across serverless
 * instances, no in-memory state), the platform-header client IP in
 * lib/report-rate-limit.ts (`clientIpFromHeaders` — x-vercel-forwarded-for
 * first, which Vercel's edge sets and a client cannot spoof), the IP
 * hashed before it becomes a counter key (as the report limiter does),
 * and the report limiter's fail-open posture: if the counter store errors,
 * the call is allowed and the failure is logged — a broken counter must
 * not take down a public feature. If no forwarding header is present
 * there is nothing trustworthy to key on and the bound is skipped, again
 * mirroring the report limiter.
 *
 * Header trust (latent, re-check before any hosting move): the client-IP
 * trust order above is safe because Vercel overwrites/sets those headers
 * at its edge, so a client cannot spoof the values this module keys on.
 * If the app is ever served off Vercel, or behind an appending proxy/CDN,
 * the fallback headers (x-forwarded-for, x-real-ip) become
 * client-influenceable and every limit in this module must be re-checked
 * before the move ships.
 *
 * Thresholds sit comfortably above any plausible human use and low
 * enough to bound scripted abuse:
 *
 * - ai-search, 30/minute/IP: a person refining an Ask search sends a
 *   handful of queries a minute at most; a script looping the endpoint
 *   is capped at 30 LLM calls a minute per address.
 * - local/extract, 10/minute and 60/hour per IP: each call can mean a
 *   server-side page fetch, a 10 MB PDF parse and an LLM call, and a
 *   genuine lister imports one listing at a time — a few a minute,
 *   retries included, is generous.
 * - Beacons, 120/minute/IP: one busy human session clicking through a
 *   board fires a few of these a minute across all four beacon routes
 *   combined per route scope; 120 leaves large headroom while stopping
 *   a loop from inflating engagement counters by thousands an hour.
 * - local-ads itinerary, 10/minute/IP (its own limit, not the shared
 *   beacon limit): a genuine itinerary view fires ONE call, but each
 *   call increments views for up to 40 caller-supplied ad ids, so the
 *   shared 120/minute would allow 120 x 40 = 4,800 increments a minute
 *   per IP. At 10/minute the ceiling is 10 x 40 = 400 increments a
 *   minute per IP — still generous headroom for a human opening
 *   itinerary suggestions.
 * - suggestions and sponsorship quote, 10/hour/IP: both are hand-typed
 *   forms (a suggestion is up to 4,000 chars, a quote request needs a
 *   considered note); nobody legitimately submits either ten times an
 *   hour, and ten rows an hour per address is a bounded cleanup cost.
 */

export const PUBLIC_WINDOW_MINUTE_MS = 60 * 1000
export const PUBLIC_WINDOW_HOUR_MS = 60 * 60 * 1000

export const AI_SEARCH_LIMIT_PER_MINUTE = 30
export const LOCATE_LIMIT_PER_MINUTE = 20
export const LOCAL_EXTRACT_LIMIT_PER_MINUTE = 10
export const LOCAL_EXTRACT_LIMIT_PER_HOUR = 60
export const BEACON_LIMIT_PER_MINUTE = 120
export const LOCAL_ADS_ITINERARY_LIMIT_PER_MINUTE = 10
export const SUGGESTION_LIMIT_PER_HOUR = 10
export const SPONSORSHIP_QUOTE_LIMIT_PER_HOUR = 10
export const COLLECTIONS_JUDGE_LIMIT_PER_MINUTE = 30

export type PublicLimitWindow = { limit: number; windowMs: number; label: string }

/** Counter key for one scope + IP. Namespaced per scope so allowances
 *  never share a count across endpoints, and the IP is hashed so raw
 *  addresses are never stored — the report limiter's keying, reused. */
export function publicIpKey(scope: string, ip: string): string {
  const hash = createHash('sha256').update(ip).digest('hex').slice(0, 32)
  return `public:${scope}:ip:${hash}`
}

/** The client IP for a public request, from the platform's forwarding
 *  headers in the report limiter's trust order. Null when no header
 *  carries a usable value. */
export function publicIpFromRequest(req: Request): string | null {
  return clientIpFromHeaders((name) => req.headers.get(name))
}

export type PublicRateLimitVerdict = { allowed: true } | { allowed: false; retryAfterSec: number }

/**
 * Take one call against every window for `scope`, in order. The first
 * tripped window names the verdict; earlier takes are spent either way,
 * the usual fixed-window behaviour the upload limiter documents. Fails
 * open on counter errors, and skips entirely when the request carries
 * no usable client IP — see the module comment.
 */
export async function takePublicIpLimit(req: Request, scope: string, windows: PublicLimitWindow[]): Promise<PublicRateLimitVerdict> {
  const ip = publicIpFromRequest(req)
  if (!ip) return { allowed: true }
  try {
    for (const w of windows) {
      const verdict = await takeRateLimit(`${publicIpKey(scope, ip)}:${w.label}`, w.limit, w.windowMs)
      if (!verdict.allowed) return { allowed: false, retryAfterSec: verdict.retryAfterSec }
    }
  } catch (err) {
    console.error('[public-rate-limit] IP counter failed; allowing call', err instanceof Error ? err.message : err)
  }
  return { allowed: true }
}

/** The repo's usual 429 shape for a tripped public limit (the report and
 *  upload routes' shape): an `error` message, `retryAfterSec` in the
 *  body, and the same value as the Retry-After header. */
export function publicRateLimitResponse(message: string, retryAfterSec: number): Response {
  return Response.json(
    { error: message, retryAfterSec },
    { status: 429, headers: { 'Retry-After': String(retryAfterSec) } },
  )
}
