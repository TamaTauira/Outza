/**
 * RT-C25: a global cross-origin check for API mutations. Until now the
 * cookie-authenticated API relied on SameSite=Lax plus the JSON
 * content-type preflight to keep cross-site posts out. This adds the
 * missing layer in the threat model it can actually address —
 * browser-driven CSRF: a page on another origin makes the victim's
 * browser send a mutating request with the victim's cookies. A server
 * calling the API directly can put any Origin it likes on the wire, so
 * this is not (and does not claim to be) an authentication control.
 *
 * The rule, applied in proxy.ts to every /api request:
 * - Only mutating methods (POST/PUT/PATCH/DELETE) are checked; reads
 *   change nothing.
 * - If an Origin header is present, its host must equal the request's
 *   own host — true for every same-origin call the site's own pages
 *   make, on production, on a preview deployment, or after a domain
 *   cut-over, with no allowlist to keep in step. An unparseable Origin
 *   (including the literal "null" an opaque origin sends) is blocked.
 * - With no Origin, a Referer header gets the same host test.
 * - With neither header the caller is not a browser driving a page —
 *   cron runners, webhook senders, server-to-server jobs — and the
 *   request is allowed through to its own authentication.
 *
 * Exempt by path, because their callers are not the site's browser
 * session and each carries a stronger credential of its own:
 * - /api/auth/* — Auth.js runs its own CSRF-token flow; sign-in must
 *   not depend on this check.
 * - /api/cron/* — CRON_SECRET-authenticated, called by schedulers.
 * - /api/webhooks/* — Stripe/Resend, signature-authenticated.
 * Everything else — including secret-or-session routes like
 * /api/refresh-events — stays in scope: their browser callers are
 * same-origin and pass, their server callers send no Origin and pass.
 */

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

export function originCheckExempt(pathname: string): boolean {
  return (
    pathname === '/api/auth' ||
    pathname.startsWith('/api/auth/') ||
    pathname === '/api/cron' ||
    pathname.startsWith('/api/cron/') ||
    pathname === '/api/webhooks' ||
    pathname.startsWith('/api/webhooks/')
  )
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).host
  } catch {
    return null
  }
}

export function crossOriginBlocked(input: {
  method: string
  pathname: string
  host: string | null
  origin: string | null
  referer: string | null
}): boolean {
  if (!MUTATING_METHODS.has(input.method.toUpperCase())) return false
  if (!input.pathname.startsWith('/api/')) return false
  if (originCheckExempt(input.pathname)) return false
  if (!input.host) return false
  if (input.origin) return hostOf(input.origin) !== input.host
  if (input.referer) return hostOf(input.referer) !== input.host
  return false
}
