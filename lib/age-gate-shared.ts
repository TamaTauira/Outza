// Client-safe decision logic for the mandatory age step
// (components/age-gate.tsx), kept pure so the bounce rules can be
// unit-tested without a browser or a session provider.
//
// Why this exists: the declaration flow and the route guard read the
// SESSION copy of the age state, while the /age-check server page
// reads the account row. The session copy is cached in the JWT for
// SESSION_REVALIDATE_MS (auth.ts) unless the session is refreshed
// through NextAuth's update() CALLED WITH DATA — update({}) is the
// trigger-'update' path that bypasses the cache and re-reads the
// row, while a bare update() is only a GET refetch that the cache
// answers (next-auth 5.0.0-beta.32 SessionProvider: data ===
// undefined skips the POST body entirely). When a declaration had
// saved to the row but the session still said 'unascertained', the
// server page forwarded the person on and the guard bounced them
// straight back, ~3 times a second, forever. Both ends now confirm
// against a FORCED revalidation before acting on 'unascertained':
// the form does not navigate until a refreshed session confirms the
// declaration landed, and the guard does not bounce until a forced
// revalidation still reports 'unascertained'. Neither end ever
// trusts a client-supplied age state, and nothing here ascertains
// anyone: the only source of truth is the session the server issues
// after re-reading the account row.

/** The minimal shape of a session user these decisions read. */
export type AgeGateSessionUser = {
  ageState?: string | null
  role?: string | null
} | null | undefined

/** The minimal shape of a session snapshot update() resolves with. */
export type AgeSessionSnapshot = {
  user?: AgeGateSessionUser
} | null | undefined

/**
 * Whether a pathname stays open to an unascertained signed-in
 * account. The list itself lives with the guard in
 * components/age-gate.tsx (the legal pages, the auth doors and the
 * age step itself) and is passed in, so there is one source for it.
 */
export function isAgeGateOpenPath(pathname: string, openPaths: readonly string[]): boolean {
  return openPaths.some((p) => pathname === p || pathname.startsWith(`${p}/`))
}

/**
 * True only for the accounts the gate exists for: a signed-in
 * event-goer or promoter whose session reports no declared year.
 * Operator-side roles (PARTNER, ADMIN) are never gated, and a settled
 * state ('adult' or 'child') never is either.
 */
export function sessionUserNeedsAgeGate(user: AgeGateSessionUser): boolean {
  if (!user || user.ageState !== 'unascertained') return false
  return user.role === 'CONSUMER' || user.role === 'PROMOTER'
}

/**
 * How many user-less revalidations (the update() call threw, or
 * resolved without a user) the guard tolerates for one pathname in
 * one episode before it stops asking. A session that PERSISTENTLY
 * answers without a user — a broken session endpoint, a cookie the
 * server keeps half-answering — would otherwise re-fire a session
 * POST on every effect re-run for as long as the person sits on a
 * gated page: each POST can change the session snapshot's identity,
 * which re-runs the effect, which POSTs again (red review N1 on
 * PR #765: churn, though never a gate bypass and never a navigation
 * loop). Three strikes is generous for a transient failure and
 * final for a persistent one; arriving at /age-check re-arms the
 * guard, and a revalidation that returns a user is recorded as
 * before, so the bound counts a pathname's user-less answers
 * since its last definitive answer (the caller's single-slot
 * record means interleaved navigation between pathnames can
 * only loosen that count, never tighten it).
 *
 * The bound's cost, stated plainly: if a session that has spent
 * its three strikes later RECOVERS on the same pathname — the
 * endpoint starts answering with a user again — and that user is
 * still unascertained, the guard will not bounce them from this
 * pathname for the rest of the episode (navigating elsewhere
 * starts a fresh count there, and a visit to /age-check re-arms
 * it). That fail-open is accepted because
 * the alternative is the unbounded POST churn this bound exists
 * to stop, and because the bounce is a routing convenience, not
 * the protection itself: every protective gate keys off the
 * stored year server-side, so the account stays child-grade
 * whether or not it is routed to the age step.
 */
export const GUARD_MAX_USERLESS_REVALIDATIONS = 3

/**
 * Whether the guard may start a forced revalidation for a pathname.
 * Bounded per EPISODE: at most one revalidation is in flight or
 * completed-with-a-definitive-answer for a pathname at a time — the
 * caller records the pathname while one is in flight, and keeps it
 * recorded once a revalidation returns a session carrying a user.
 * The bound is NOT once per mount: a failed or empty revalidation
 * records nothing, so a later effect run (session or pathname
 * change only — no timers, no polling) may retry; and arriving at
 * /age-check resets the record, deliberately re-arming the guard so
 * a still-unascertained account returning to a gated page is
 * checked — and bounced — again (A -> B -> A revalidates). The one
 * hard stop is the user-less bound below: after
 * GUARD_MAX_USERLESS_REVALIDATIONS consecutive user-less answers
 * for the pathname, no further revalidation starts for it this
 * episode.
 */
export function guardShouldRevalidate(input: {
  pathname: string
  revalidatedPathname: string | null
  revalidatingPathname: string | null
  bouncedPathname: string | null
  userlessAttempts?: number
}): boolean {
  if (input.bouncedPathname === input.pathname) return false
  if (input.revalidatedPathname === input.pathname) return false
  if (input.revalidatingPathname === input.pathname) return false
  if ((input.userlessAttempts ?? 0) >= GUARD_MAX_USERLESS_REVALIDATIONS) return false
  return true
}

export type AgeRefreshOutcome =
  | { outcome: 'ascertained'; ageState: string; attempts: number }
  | { outcome: 'still-unascertained'; attempts: number }
  | { outcome: 'no-session'; attempts: number }
  | { outcome: 'unreachable'; attempts: number }

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * After a successful declaration PATCH, refresh the session through
 * the trigger-'update' path (which re-reads the account row) and
 * CONFIRM the refreshed age state before the caller navigates.
 *
 * The injected update is ALWAYS called with a defined argument
 * (update({})): in next-auth 5.0.0-beta.32 a bare update() performs
 * a plain GET refetch of /api/auth/session, which the JWT cache in
 * auth.ts answers without re-reading the row — only the
 * data-carrying call POSTs and runs the jwt callback with trigger
 * 'update', bypassing the cache. The empty object is safe to send:
 * auth.ts's jwt callback never reads the client-supplied session
 * payload; on trigger 'update' it re-reads the account row and
 * rebuilds every token field from it.
 *
 * A single update() whose result is never read is what allowed the
 * bounce loop: the refresh could race or fail silently and the
 * navigation happened anyway. Here the returned session is the
 * evidence: 'ascertained' only when a refreshed session reports one
 * of the settled states the server actually issues ('adult' or
 * 'child', per AgeState in lib/profile-shared.ts) — any other string
 * is not trusted as settled. A still-'unascertained' answer is
 * retried a bounded number of times (the first refresh can race the
 * write's visibility); a rejected update() counts as an attempt.
 * After the attempts are spent the caller stays put — it never
 * navigates on an unconfirmed state. The spent outcome distinguishes
 * WHY nothing was confirmed: 'no-session' only when an attempt
 * resolved and no session exists (the sign-in really has ended);
 * 'unreachable' when every attempt rejected, so the caller can ask
 * for a retry instead of announcing a sign-in that may be fine.
 */
export async function refreshAgeStateAfterDeclaration(
  update: (data: Record<string, unknown>) => Promise<AgeSessionSnapshot>,
  opts: {
    maxAttempts?: number
    delaysMs?: number[]
    sleep?: (ms: number) => Promise<void>
  } = {},
): Promise<AgeRefreshOutcome> {
  const maxAttempts = Math.max(1, opts.maxAttempts ?? 3)
  const delaysMs = opts.delaysMs ?? [300, 700]
  const sleep = opts.sleep ?? defaultSleep
  let sawSession = false
  // Whether any attempt RESOLVED at all. A rejected update() (a
  // network drop, a CSRF refusal) proves nothing about the session:
  // when every attempt rejects, the honest outcome is 'unreachable',
  // not 'no-session' — the form's no-session copy tells the person
  // their sign-in has ended, and showing it for a transient failure
  // sends them to sign in again for no reason (PR #765 Low).
  let sawResolution = false
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) await sleep(delaysMs[attempt - 2] ?? delaysMs[delaysMs.length - 1] ?? 0)
    let session: AgeSessionSnapshot
    try {
      session = await update({})
    } catch {
      continue
    }
    sawResolution = true
    if (session?.user) {
      sawSession = true
      const state = session.user.ageState
      if (state === 'adult' || state === 'child') {
        return { outcome: 'ascertained', ageState: state, attempts: attempt }
      }
    }
  }
  if (sawSession) return { outcome: 'still-unascertained', attempts: maxAttempts }
  return sawResolution
    ? { outcome: 'no-session', attempts: maxAttempts }
    : { outcome: 'unreachable', attempts: maxAttempts }
}
