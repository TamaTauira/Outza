'use client'

import { signOut } from 'next-auth/react'
import { toast } from 'sonner'
import { flushItinerarySync } from '@/lib/itinerary'
import { purgeAccountCaches } from '@/lib/pwa'

/**
 * Sign out, and mean it. In next-auth 5.0.0-beta.32 the client signOut
 * swallows a failed CSRF fetch (it posts with an empty token), but the
 * sign-out POST itself is unwrapped: a dropped connection, or a non-JSON
 * error page returned while the shared database is under load, rejects the
 * promise — and the click handlers ignored that rejection, so the first
 * "Sign out" tap sometimes appeared to do nothing (E2E-40). Retry once
 * after a short pause, with a per-attempt timeout so a hung request also
 * recovers. If every attempt fails, say so — never fake success by
 * navigating away while the session is still live.
 */
const ATTEMPT_TIMEOUT_MS = 8000
const RETRY_DELAY_MS = 600

type SignOutFn = (options: { redirectTo: string }) => Promise<unknown>

// Note: a timed-out attempt is abandoned, not cancelled — next-auth's
// signOut takes no abort signal, so a very slow attempt can still complete
// (and navigate) during the retry. Every attempt targets the same
// redirectTo, so it can never navigate anywhere unexpected.
async function withTimeout(run: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      run,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('sign-out timed out')), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** The retry loop, injectable so it can be unit-tested without next-auth. */
export async function attemptSignOut(
  doSignOut: SignOutFn,
  redirectTo: string,
  onFailure: () => void,
  options: { attempts?: number; timeoutMs?: number; retryDelayMs?: number } = {},
): Promise<boolean> {
  const attempts = options.attempts ?? 2
  const timeoutMs = options.timeoutMs ?? ATTEMPT_TIMEOUT_MS
  const retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0 && retryDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
    }
    try {
      await withTimeout(doSignOut({ redirectTo }), timeoutMs)
      return true
    } catch {
      // Fall through to the retry, then to the failure notice.
    }
  }
  onFailure()
  return false
}

export async function signOutAndRedirect(redirectTo: string): Promise<void> {
  // Land any pending itinerary push while the session is still
  // valid: once sign-out completes, the account write would be
  // refused and the stops would wait for the next sign-in on this
  // device (B10 / R-40). Best-effort — a failed flush never blocks
  // the sign-out itself.
  await flushItinerarySync().catch(() => {})
  // Delete this account's offline caches while we still know whose they
  // are, so the next person on this browser can never be served them.
  // Best-effort, and deliberately not allowed to block sign-out: the
  // trade-off is that a failed purge leaves caches the worker clears on
  // its purge message or the next partition change, whereas a blocked
  // sign-out would trap the user in the session they asked to end.
  await purgeAccountCaches().catch(() => {})
  await attemptSignOut(
    (options) => signOut(options),
    redirectTo,
    () => toast.error('Could not sign out. Try again.'),
  )
}
