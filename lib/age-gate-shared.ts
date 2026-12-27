// Client-safe decision logic for the mandatory age step
// (components/age-gate.tsx), kept pure so the bounce rules can be
// unit-tested without a browser or a session provider.
//
// Why this exists: the declaration flow and the route guard read the
// SESSION copy of the age state, while the /age-check server page
// reads the account row. The session copy is cached in the JWT for
// SESSION_REVALIDATE_MS (auth.ts) unless the session is refreshed
// through NextAuth's update() — the trigger-'update' path that
// bypasses the cache and re-reads the row. When a declaration had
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
 * Paths that stay open to an unascertained signed-in account: the
 * legal pages (a person must be able to read what they are agreeing
 * to), the auth doors and the age step itself.
 */
export const AGE_GATE_OPEN_PATHS = [
  '/age-check', '/login', '/signup', '/terms', '/privacy', '/disclaimer',
  '/legal', '/refunds', '/unsubscribe', '/digest/confirm', '/verify-email',
]

export function isAgeGateOpenPath(pathname: string): boolean {
  return AGE_GATE_OPEN_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))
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
 * Whether the guard may start its ONE forced revalidation for a
 * pathname. Bounded by construction: at most one revalidation per
 * pathname per mount — the caller records the pathname before
 * starting and this stays false for it afterwards, whether the
 * revalidation settles the state, confirms the gate, or fails.
 */
export function guardShouldRevalidate(input: {
  pathname: string
  revalidatedPathname: string | null
  revalidatingPathname: string | null
  bouncedPathname: string | null
}): boolean {
  if (input.bouncedPathname === input.pathname) return false
  if (input.revalidatedPathname === input.pathname) return false
  if (input.revalidatingPathname === input.pathname) return false
  return true
}

export type AgeRefreshOutcome =
  | { outcome: 'ascertained'; ageState: string; attempts: number }
  | { outcome: 'still-unascertained'; attempts: number }
  | { outcome: 'no-session'; attempts: number }

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * After a successful declaration PATCH, refresh the session through
 * the trigger-'update' path (which re-reads the account row) and
 * CONFIRM the refreshed age state before the caller navigates.
 *
 * A single update() whose result is never read is what allowed the
 * bounce loop: the refresh could race or fail silently and the
 * navigation happened anyway. Here the returned session is the
 * evidence: 'ascertained' only when a refreshed session reports a
 * settled state. A still-'unascertained' answer is retried a bounded
 * number of times (the first refresh can race the write's
 * visibility); a rejected update() counts as an attempt. After the
 * attempts are spent the caller stays put — it never navigates on an
 * unconfirmed state.
 */
export async function refreshAgeStateAfterDeclaration(
  update: () => Promise<AgeSessionSnapshot>,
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
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) await sleep(delaysMs[attempt - 2] ?? delaysMs[delaysMs.length - 1] ?? 0)
    let session: AgeSessionSnapshot
    try {
      session = await update()
    } catch {
      continue
    }
    if (session?.user) {
      sawSession = true
      const state = session.user.ageState
      if (typeof state === 'string' && state !== 'unascertained') {
        return { outcome: 'ascertained', ageState: state, attempts: attempt }
      }
    }
  }
  return sawSession
    ? { outcome: 'still-unascertained', attempts: maxAttempts }
    : { outcome: 'no-session', attempts: maxAttempts }
}
