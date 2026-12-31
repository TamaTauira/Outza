import { createHash, randomUUID } from 'node:crypto'
import { peekRateLimit, refundRateLimit, resetRateLimit, takeRateLimit } from '@/lib/upload-rate-limit'
import { normaliseEmailIdentity } from '@/lib/email-normalise'
import { canonicalIp, clientIpFromHeaders } from '@/lib/report-rate-limit'

/**
 * Failure throttling for the credential doors (RT-C29): POST /api/auth/login
 * and the Auth.js credentials authorize() in auth.ts share this module, so a
 * prober cannot walk around the limit by switching doors — the browser
 * sign-in goes through authorize(), the check endpoint is the other path to
 * the same bcrypt compare. Signup and forgot-password take the generic
 * attempt cap below (blue's fix family for the same finding).
 *
 * Shape: only FAILED compares count. Before a compare runs, the live
 * failure counts are peeked (never taken): at 5 failures for one email in
 * 15 minutes, or 30 for one client IP in 15 minutes, further attempts are
 * refused without running bcrypt at all, until the window ends. A success
 * clears the email counter, so a person who finally remembers their
 * password starts clean; the IP counter is never cleared by a success
 * (addresses are shared). Refusals are logged ([login-throttled]) — before
 * this module a password-spraying run left no trace anywhere.
 *
 * The bounds are deliberately small-windowed: the worst case of the
 * per-email bound is that someone who knows a victim's address can keep
 * that address's credential door shut in rolling 15-minute stretches
 * (Google sign-in is untouched). The alternative — no per-account bound —
 * is the finding itself: unlimited offline-speed guessing against any one
 * account from rotating addresses. The per-IP bound is set well above any
 * plausible shared-address failure rate (30 genuine failures from one
 * household or office in 15 minutes) and only bites scripted volume.
 *
 * The IP comes from the platform's forwarding headers via
 * clientIpFromHeaders (lib/report-rate-limit): on Vercel the first source,
 * x-vercel-forwarded-for, is edge-set and cannot be spoofed by the client,
 * so rotating forged X-Forwarded-For values does not rotate the key. With
 * no usable header the IP bound is skipped and the email bound still holds.
 *
 * Like the rest of the rate-limit family, a broken counter store fails
 * OPEN (and logs): sign-in availability outranks the throttle, and the
 * failure is visible in the same logs the throttle writes to. The one
 * exception is the password-change reservation below: that caller is
 * already signed in, so a counter error refuses the change honestly
 * (503) rather than opening unlimited current-password guessing.
 */

export const LOGIN_EMAIL_FAILURE_LIMIT = 5
export const LOGIN_IP_FAILURE_LIMIT = 30
export const LOGIN_WINDOW_MS = 15 * 60 * 1000
export const SIGNUP_IP_LIMIT_PER_HOUR = 20
export const FORGOT_IP_LIMIT_PER_HOUR = 10
export const FORGOT_EMAIL_LIMIT_PER_HOUR = 5
export const AUTH_ATTEMPT_WINDOW_MS = 60 * 60 * 1000
/** Password-change current-password failures: same bounds and window
 *  as the login throttle, separate counters (a typo'd current password
 *  must not lock the sign-in door, and login failures must not lock a
 *  signed-in person out of changing their password). */
export const PASSWORD_CHANGE_ACCOUNT_FAILURE_LIMIT = 5
export const PASSWORD_CHANGE_IP_FAILURE_LIMIT = 30

function hashKey(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 32)
}

/** Counter key for one email's failures. The address is normalised the way
 *  the doors store it and hashed, so raw addresses never sit in the shared
 *  counter table and case/whitespace variants share one allowance. */
export function loginEmailKey(email: string): string {
  return `login:email:${hashKey(email.trim().toLowerCase())}`
}

export function loginIpKey(ip: string): string {
  return `login:ip:${hashKey(canonicalIp(ip) ?? ip)}`
}

export function signupIpKey(ip: string): string {
  return `signup:ip:${hashKey(canonicalIp(ip) ?? ip)}`
}

export function forgotIpKey(ip: string): string {
  return `forgot:ip:${hashKey(canonicalIp(ip) ?? ip)}`
}

/** Keyed on the normalised inbox identity, not the typed spelling:
 *  plus-tag and Gmail dot variants of one inbox share one allowance,
 *  so they cannot multiply the per-email cap (or flood one inbox
 *  past it). A degenerate spelling normalises to '' and shares the
 *  empty bucket rather than minting a fresh one per variant. */
export function forgotEmailKey(email: string): string {
  return `forgot:email:${hashKey(normaliseEmailIdentity(email))}`
}

/** Counter key for one account's failed current-password compares. */
export function passwordChangeAccountKey(userId: string): string {
  return `pwchange:account:${hashKey(userId)}`
}

/** Counter key for one IP's failed current-password compares. A
 *  missing IP shares the single 'unknown' bucket rather than skipping
 *  the bound — fail closed, the register/forgot posture. */
export function passwordChangeIpKey(ip: string | null): string {
  return `pwchange:ip:${hashKey(ip ? (canonicalIp(ip) ?? ip) : 'unknown')}`
}

/** The client IP for a login-family request, in the platform trust order.
 *  Accepts anything with a headers.get shape (a route's Request, or the
 *  request Auth.js hands authorize()); null when there is nothing usable. */
export function loginRequestIp(req?: { headers?: { get(name: string): string | null } } | null): string | null {
  if (!req?.headers?.get) return null
  return clientIpFromHeaders((name) => req.headers!.get(name))
}

export type LoginThrottleDecision = { throttled: boolean; scope: 'email' | 'ip' | null; retryAfterSec: number }

/** Pure: throttled once either live failure count has reached its bound.
 *  The email bound is judged first — it is the tighter, account-specific
 *  signal, and its retry-after is the one a locked-out owner waits on. */
export function loginThrottleDecision(emailCount: number, ipCount: number, emailRetryAfterSec: number, ipRetryAfterSec: number): LoginThrottleDecision {
  if (emailCount >= LOGIN_EMAIL_FAILURE_LIMIT) return { throttled: true, scope: 'email', retryAfterSec: emailRetryAfterSec }
  if (ipCount >= LOGIN_IP_FAILURE_LIMIT) return { throttled: true, scope: 'ip', retryAfterSec: ipRetryAfterSec }
  return { throttled: false, scope: null, retryAfterSec: 0 }
}

/** Judge the two failure counters before a password compare runs. */
export async function checkLoginThrottle(email: string, ip: string | null): Promise<LoginThrottleDecision> {
  try {
    const emailPeek = await peekRateLimit(loginEmailKey(email), LOGIN_WINDOW_MS)
    const ipPeek = ip ? await peekRateLimit(loginIpKey(ip), LOGIN_WINDOW_MS) : { count: 0, retryAfterSec: 0 }
    return loginThrottleDecision(emailPeek.count, ipPeek.count, emailPeek.retryAfterSec, ipPeek.retryAfterSec)
  } catch (err) {
    console.error('[login-rate-limit] counter read failed; not throttling', err instanceof Error ? err.message : err)
    return { throttled: false, scope: null, retryAfterSec: 0 }
  }
}

/** Count one failed compare against the email (always) and the IP (when known). */
export async function recordLoginFailure(email: string, ip: string | null): Promise<void> {
  try {
    await takeRateLimit(loginEmailKey(email), LOGIN_EMAIL_FAILURE_LIMIT, LOGIN_WINDOW_MS)
    if (ip) await takeRateLimit(loginIpKey(ip), LOGIN_IP_FAILURE_LIMIT, LOGIN_WINDOW_MS)
  } catch (err) {
    console.error('[login-rate-limit] failure count failed', err instanceof Error ? err.message : err)
  }
}

/** A successful sign-in wipes the email's failure count. The IP count is
 *  left alone: the address may be shared with the failures' real source. */
export async function clearLoginFailures(email: string): Promise<void> {
  try {
    await resetRateLimit(loginEmailKey(email))
  } catch (err) {
    console.error('[login-rate-limit] failure clear failed', err instanceof Error ? err.message : err)
  }
}

/** The burst record: one line per refused attempt while a bound is tripped. */
export function logLoginThrottled(decision: LoginThrottleDecision): void {
  console.warn('[login-throttled]', JSON.stringify({ scope: decision.scope, retryAfterSec: decision.retryAfterSec, at: new Date().toISOString() }))
}

export type PasswordChangeThrottleDecision = { throttled: boolean; scope: 'account' | 'ip' | null; retryAfterSec: number }

/** Pure: the account bound judged first, mirroring loginThrottleDecision. */
export function passwordChangeThrottleDecision(accountCount: number, ipCount: number, accountRetryAfterSec: number, ipRetryAfterSec: number): PasswordChangeThrottleDecision {
  if (accountCount >= PASSWORD_CHANGE_ACCOUNT_FAILURE_LIMIT) return { throttled: true, scope: 'account', retryAfterSec: accountRetryAfterSec }
  if (ipCount >= PASSWORD_CHANGE_IP_FAILURE_LIMIT) return { throttled: true, scope: 'ip', retryAfterSec: ipRetryAfterSec }
  return { throttled: false, scope: null, retryAfterSec: 0 }
}

export type PasswordChangeReservation =
  | { ok: true; refund: () => Promise<void> }
  | { ok: false; throttled: true; scope: 'account' | 'ip'; retryAfterSec: number }
  | { ok: false; throttled: false; unavailable: true }

/**
 * Reserve one current-password guess BEFORE the bcrypt compare runs:
 * both counters are taken atomically (the upsert in takeRateLimit),
 * so parallel guesses cannot all peek "under the bound" and compare
 * together — at most the account bound's worth of compares run per
 * window however the requests interleave. The reservation is the
 * failure count: a failed compare keeps it, a successful one refunds
 * it (the returned refund gives both takes back, inside their exact
 * windows), so only failures stay counted, exactly as the old
 * check-then-record shape intended but could not enforce.
 *
 * Account first: an account-refused guess never spends the IP
 * allowance. An IP refusal refunds the account take, so a shared
 * address at its bound does not burn the account's own allowance.
 *
 * A counter-store error fails CLOSED here, unlike the login door:
 * the caller is already signed in and can retry, while failing open
 * would hand a stolen session unlimited guesses for as long as the
 * store is down. The caller answers an honest 503.
 */
/** Refund one reservation take, retrying a transient store error a
 *  bounded number of times: a single failed refund leaves a
 *  successful password change counted as a failure guess, and enough
 *  of those lock the account's change door. Never throws — the
 *  final failure is logged, as before. */
async function refundWithRetry(key: string, windowStart: Date): Promise<void> {
  // One id per logical refund, minted before the retry loop and
  // reused by every attempt: refundRateLimit's marker makes the
  // decrement land at most once however many attempts run, so an
  // ambiguous store error (committed, then the connection dropped)
  // cannot refund the same reservation twice.
  const refundId = randomUUID()
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await refundRateLimit(key, windowStart, refundId)
      return
    } catch (err) {
      if (attempt === 3) {
        console.error('[login-rate-limit] password-change refund failed', err instanceof Error ? err.message : err)
      }
    }
  }
}

export async function reservePasswordChangeAttempt(userId: string, ip: string | null): Promise<PasswordChangeReservation> {
  const accountKey = passwordChangeAccountKey(userId)
  const ipKey = passwordChangeIpKey(ip)
  let account: Awaited<ReturnType<typeof takeRateLimit>>
  try {
    account = await takeRateLimit(accountKey, PASSWORD_CHANGE_ACCOUNT_FAILURE_LIMIT, LOGIN_WINDOW_MS)
  } catch (err) {
    console.error('[login-rate-limit] password-change counter failed; refusing change', err instanceof Error ? err.message : err)
    return { ok: false, throttled: false, unavailable: true }
  }
  if (!account.allowed) {
    return { ok: false, throttled: true, scope: 'account', retryAfterSec: account.retryAfterSec }
  }
  let ipTake: Awaited<ReturnType<typeof takeRateLimit>>
  try {
    ipTake = await takeRateLimit(ipKey, PASSWORD_CHANGE_IP_FAILURE_LIMIT, LOGIN_WINDOW_MS)
  } catch (err) {
    console.error('[login-rate-limit] password-change counter failed; refusing change', err instanceof Error ? err.message : err)
    await refundWithRetry(accountKey, account.windowStart)
    return { ok: false, throttled: false, unavailable: true }
  }
  if (!ipTake.allowed) {
    await refundWithRetry(accountKey, account.windowStart)
    return { ok: false, throttled: true, scope: 'ip', retryAfterSec: ipTake.retryAfterSec }
  }
  let refunded = false
  return {
    ok: true,
    refund: async () => {
      if (refunded) return
      refunded = true
      await Promise.all([
        refundWithRetry(accountKey, account.windowStart),
        refundWithRetry(ipKey, ipTake.windowStart),
      ])
    },
  }
}

/** The burst record for a refused password-change attempt. */
export function logPasswordChangeThrottled(decision: { scope: 'account' | 'ip' | null; retryAfterSec: number }): void {
  console.warn('[password-change-throttled]', JSON.stringify({ scope: decision.scope, retryAfterSec: decision.retryAfterSec, at: new Date().toISOString() }))
}

/**
 * Generic attempt cap for the sibling auth surfaces (signup,
 * forgot-password): counts every attempt, not just failures. Same store,
 * same fail-open stance as the rest of the family.
 */
export async function takeAuthAttempt(
  key: string,
  limit: number,
): Promise<{ allowed: boolean; retryAfterSec: number; unavailable?: boolean }> {
  try {
    const v = await takeRateLimit(key, limit, AUTH_ATTEMPT_WINDOW_MS)
    return { allowed: v.allowed, retryAfterSec: v.retryAfterSec }
  } catch (err) {
    console.error('[login-rate-limit] attempt counter failed; allowing', err instanceof Error ? err.message : err)
    // Still fail-open for the doors that chose availability, but the
    // error is now visible in the verdict: a door whose issuance
    // must not run uncounted (forgot-password) refuses on it.
    return { allowed: true, retryAfterSec: 0, unavailable: true }
  }
}
