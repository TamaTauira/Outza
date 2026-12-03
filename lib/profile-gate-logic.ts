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
 * - The home break is the FIRST home stay of the session only: the
 *   first period spent on the home route after the session begins
 *   (which covers the post-join landing). Once the member leaves
 *   home, no later return may present the gate this session — a
 *   return home is itself the end of a task elsewhere (e.g. saving
 *   on an event page), so presenting there would ambush the member
 *   on the home surface exactly as the original defect did on the
 *   event page. Within that first stay the other rules still apply,
 *   so a presentation deferred by an open layer may still land later
 *   in the same stay.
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

/**
 * First-home-stay tracking. Module scope, like the dismissal latch
 * above, so it survives the gate component's remounts across soft
 * navigations: the stay is a property of the session, not of one
 * mount. States: the session has not reached home yet ('before'),
 * the member is in their first period on the home route ('active'),
 * or that period has ended ('ended') — after which no return home
 * this session can ever present the gate. An unknown route (null /
 * undefined pathname) changes nothing.
 */
type HomeStay = 'before' | 'active' | 'ended'

let homeStay: HomeStay = 'before'

export function noteRoute(pathname: string | null | undefined): void {
  if (isGateBreakPath(pathname)) {
    if (homeStay === 'before') homeStay = 'active'
  } else if (pathname != null) {
    if (homeStay === 'active') homeStay = 'ended'
  }
}

export function firstHomeStayActive(): boolean {
  return homeStay === 'active'
}

export interface GatePresentation {
  needed: boolean
  dismissed: boolean
  pathname: string | null | undefined
  firstStay: boolean
  otherLayerOpen: boolean
}

export function shouldPresentGate(input: GatePresentation): boolean {
  if (!input.needed || input.dismissed) return false
  if (!isGateBreakPath(input.pathname)) return false
  if (!input.firstStay) return false
  if (input.otherLayerOpen) return false
  return true
}
