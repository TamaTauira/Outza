'use client'

import { signOut } from 'next-auth/react'

/**
 * Sign out, and mean it. The stock client signOut first fetches a CSRF token
 * and then posts it; when either request fails (a dropped connection, the
 * shared database under load) the promise rejects and the click simply does
 * nothing — the first "Sign out" tap sometimes appeared to be ignored
 * (E2E-40). Retry once, then fall back to a hard navigation so the tap is
 * never a dead end.
 */
export async function signOutAndRedirect(redirectTo: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await signOut({ redirectTo })
      return
    } catch {
      // One retry, then the fallback below.
    }
  }
  window.location.href = redirectTo
}
