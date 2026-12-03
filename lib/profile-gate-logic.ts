/**
 * Presentation and dismissal rules for the post-join profile gate
 * (components/profile-gate.tsx) — Ruthless Audit v3, finding C6.
 *
 * The gate used to present the moment its /api/me check resolved, on
 * whatever page the member happened to be using: a fresh member who
 * tapped Plan on an event page got the full-screen profile card
 * instead, the modal layer paused everything beneath it, and the taps
 * the member made (Plan, Save, the city picker) never reached their
 * targets — the save they had tapped earlier never landed either.
 * These rules are the fix, kept pure so they are testable without a
 * browser:
 *
 * - The gate may only present at a natural break: the home page load.
 *   Never on an event page, never on top of a task in progress.
 * - It may not present while another dialog layer (the event peek, a
 *   sheet) is open — presenting then would pause that layer and eat
 *   its taps the same way.
 * - "Skip for now" dismisses the gate for the rest of the session.
 *   The dismissal is latched in memory as well as in sessionStorage,
 *   so it survives a remount of the gate component and a storage
 *   write that fails (private mode, storage blocked): a skip must
 *   never silently un-happen inside the session it was given in.
 */

export interface GateStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export const gateSkipKey = (uid: string) => `vp-profile-step-skip:${uid}`

const dismissedThisSession = new Set<string>()

export function markGateDismissed(uid: string, storage?: GateStorage | null): void {
  dismissedThisSession.add(uid)
  try { storage?.setItem(gateSkipKey(uid), '1') } catch {}
}

export function isGateDismissed(uid: string, storage?: GateStorage | null): boolean {
  if (dismissedThisSession.has(uid)) return true
  try { return storage?.getItem(gateSkipKey(uid)) === '1' } catch { return false }
}

/** The one natural break the gate may use: the home page load. */
export function isGateBreakPath(pathname: string | null | undefined): boolean {
  return pathname === '/'
}

export interface GatePresentation {
  needed: boolean
  dismissed: boolean
  pathname: string | null | undefined
  otherLayerOpen: boolean
}

export function shouldPresentGate(input: GatePresentation): boolean {
  if (!input.needed || input.dismissed) return false
  if (!isGateBreakPath(input.pathname)) return false
  if (input.otherLayerOpen) return false
  return true
}
