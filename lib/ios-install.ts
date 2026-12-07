/**
 * iOS Add-to-Home-Screen guidance gating (Phase 1, Batch 3).
 *
 * iOS Safari has no install prompt: the only route onto the Home Screen
 * is Share -> Add to Home Screen, which a first-time visitor has no
 * reason to discover on their own. These pure helpers decide whether
 * the in-product guidance (components/ios-install-prompt.tsx) may show.
 * They are deliberately pure and dependency-free so the whole contract —
 * including every negative case — is unit-tested in lib/ios-install.test.ts.
 *
 * The guidance may show ONLY when all of these hold:
 * - the device is iOS (iPhone / iPad / iPod user agent, or an iPadOS
 *   desktop-class agent: Macintosh UA with multi-touch),
 * - the browser is Safari itself (Chrome/Firefox/Edge on iOS cannot add
 *   to the Home Screen from their own menus in the same way, and their
 *   agents carry CriOS / FxiOS / EdgiOS markers),
 * - the app is not already running installed: neither the
 *   display-mode: standalone media query nor iOS's legacy
 *   navigator.standalone flag is set,
 * - the visitor has never dismissed the guidance on this device.
 *
 * Dismissal is final (see IOS_INSTALL_DISMISSED_KEY): the re-ask rule is
 * NEVER. Install polish is optional; a visitor who said "Not now" has
 * answered, and re-nagging on a timer would cost more trust than an
 * extra install is worth. The guidance can still be found nowhere else
 * because there is no second surface — that is the conservative trade
 * this batch makes on purpose.
 */

export const IOS_INSTALL_DISMISSED_KEY = 'vp-ios-install-dismissed-at'

export interface IosInstallSignals {
  /** navigator.userAgent */
  userAgent: string
  /** navigator.maxTouchPoints (iPadOS desktop-class agent detection). */
  maxTouchPoints: number
  /** matchMedia('(display-mode: standalone)').matches */
  displayModeStandalone: boolean
  /** iOS Safari's legacy (navigator as any).standalone, when present. */
  navigatorStandalone?: boolean
  /** Stored dismissal timestamp (IOS_INSTALL_DISMISSED_KEY), or null. */
  dismissedAt: string | null
}

/** iPhone / iPad / iPod agent, or iPadOS 13+ posing as a Mac (touch gives it away). */
export function isIosDevice(userAgent: string, maxTouchPoints: number): boolean {
  if (/iphone|ipad|ipod/i.test(userAgent)) return true
  return /macintosh/i.test(userAgent) && maxTouchPoints > 1
}

/**
 * Safari itself, not a third-party iOS browser and not an in-app web
 * view. Every iOS browser agent contains "Safari", so the positive test
 * alone is meaningless: the markers of the other browsers (and of the
 * common in-app web views) are what decide.
 */
export function isIosSafari(userAgent: string): boolean {
  if (!/safari/i.test(userAgent)) return false
  if (/crios|fxios|edgios|opios|mercury|duckduckgo|chrome\/|chromium/i.test(userAgent)) return false
  // In-app web views (Instagram, Facebook, the Google app) carry their
  // own markers and have no Share -> Add to Home Screen route for this
  // page. The Google app's agent (GSA/<version>) still carries the
  // Safari token, so it must be excluded explicitly.
  if (/instagram|fban|fbav|fbios|gsa\//i.test(userAgent)) return false
  return true
}

/** Already installed / running as a standalone app, by either signal. */
export function isStandalone(signals: Pick<IosInstallSignals, 'displayModeStandalone' | 'navigatorStandalone'>): boolean {
  return signals.displayModeStandalone || signals.navigatorStandalone === true
}

/** The full gate. True only for a not-yet-installed, never-dismissed iOS Safari visitor. */
export function shouldShowIosInstallGuidance(signals: IosInstallSignals): boolean {
  if (signals.dismissedAt !== null) return false
  if (isStandalone(signals)) return false
  if (!isIosDevice(signals.userAgent, signals.maxTouchPoints)) return false
  if (!isIosSafari(signals.userAgent)) return false
  return true
}
