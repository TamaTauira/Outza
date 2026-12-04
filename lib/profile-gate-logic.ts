/**
 * Presentation and dismissal rules for the post-join profile step
 * ("Make it yours": home city, birth year, postcode) — Ruthless
 * Audit v4, finding C2 (regression of v3 C6).
 *
 * v3 narrowed the gate's old mid-task ambush to a modal on the first
 * home stay of the session, but three defects survived in that
 * design, all proven by v4 with a fresh production account:
 *
 * 1. The post-sign-up landing IS the first home stay, so the card
 *    still ambushed the home landing as a full-screen intercept.
 * 2. While the modal was up, Radix set pointer-events: none on
 *    <body> and enabled only the gate's layer, so taps on a home
 *    card's Save bookmark never reached their target.
 * 3. "Skip for now" wrote only sessionStorage + an in-memory latch —
 *    nothing on the account — so the card returned on the next
 *    session, tab or browser.
 *
 * The v4 rules, kept pure so they are testable without a browser:
 *
 * - The step is needed only for a consumer with no birth year on
 *   their account. Completing it (saving a birth year) ends the need
 *   permanently, because the need is derived from the account.
 * - A skip is recorded ON THE ACCOUNT (User.profileGateDismissedAt,
 *   written via POST /api/me/profile-gate). Once the server says the
 *   step was dismissed — or it was completed — it never shows again
 *   for that account, on any device or browser.
 * - The step has exactly one permitted appearance: an INLINE card at
 *   the top of the account page. It is never a dialog, never an
 *   overlay, never mounted on home or any other surface, so there is
 *   no layer that can pause a page or eat a tap — the swallowed-tap
 *   state is impossible by construction, not just avoided.
 * - Until the additive account column is live, the dismiss route
 *   answers persisted:false; the card then falls back to a
 *   device-local flag (the verify-email banner's pattern) so a skip
 *   still holds on the device that made it. The server flag wins the
 *   merge whenever it exists.
 */

export interface ProfileGateUser {
  role?: string | null
  birthYear?: number | null
}

/** The step is needed only while the account has no birth year. */
export function profileGateNeeded(user: ProfileGateUser | null | undefined): boolean {
  return !!user && user.role === 'CONSUMER' && user.birthYear == null
}

export interface ProfileGateVisibility {
  needed: boolean
  /** The account says the step was skipped (profileGateDismissedAt). */
  serverDismissed: boolean
  /** This device recorded a skip the server could not persist yet. */
  localDismissed: boolean
}

/**
 * The inline account-page card shows only while the step is needed
 * and has never been skipped. Either dismissal record hides it; the
 * server record is the durable one and is honoured on every device.
 */
export function shouldShowProfileGate(input: ProfileGateVisibility): boolean {
  if (!input.needed) return false
  if (input.serverDismissed) return false
  if (input.localDismissed) return false
  return true
}

export interface GateStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

/** Device-local fallback record, used only until the account column is live. */
export const gateLocalDismissKey = (uid: string) => `vp-profile-step-skip:${uid}`

export function markGateLocallyDismissed(uid: string, storage?: GateStorage | null): void {
  try { storage?.setItem(gateLocalDismissKey(uid), '1') } catch {}
}

export function isGateLocallyDismissed(uid: string, storage?: GateStorage | null): boolean {
  try { return storage?.getItem(gateLocalDismissKey(uid)) === '1' } catch { return false }
}
