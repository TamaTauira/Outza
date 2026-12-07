import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  IOS_INSTALL_DISMISSED_KEY,
  isIosDevice,
  isIosSafari,
  isStandalone,
  shouldShowIosInstallGuidance,
  type IosInstallSignals,
} from './ios-install'

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const IPAD_SAFARI =
  'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const IPADOS_DESKTOP =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
const IPHONE_CHROME =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.108 Mobile/15E148 Safari/604.1'
const IPHONE_GOOGLE_APP =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/379.0.786762118 Mobile/15E148 Safari/604.1'
const IPHONE_DUCKDUCKGO =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 DuckDuckGo/7 Safari/625.1.15'
const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36'
const DESKTOP_SAFARI =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15'
const DESKTOP_CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

const base: IosInstallSignals = {
  userAgent: IPHONE_SAFARI,
  maxTouchPoints: 5,
  displayModeStandalone: false,
  navigatorStandalone: false,
  dismissedAt: null,
}

test('iPhone Safari, not installed, never dismissed: guidance shows', () => {
  assert.equal(shouldShowIosInstallGuidance(base), true)
})

test('iPad Safari: guidance shows', () => {
  assert.equal(shouldShowIosInstallGuidance({ ...base, userAgent: IPAD_SAFARI }), true)
})

test('iPadOS desktop-class agent (Macintosh UA + multi-touch): guidance shows', () => {
  assert.equal(shouldShowIosInstallGuidance({ ...base, userAgent: IPADOS_DESKTOP, maxTouchPoints: 5 }), true)
})

test('Android Chrome: guidance never shows (native prompt territory)', () => {
  assert.equal(shouldShowIosInstallGuidance({ ...base, userAgent: ANDROID_CHROME }), false)
})

test('desktop Safari without touch: guidance never shows', () => {
  assert.equal(shouldShowIosInstallGuidance({ ...base, userAgent: DESKTOP_SAFARI, maxTouchPoints: 0 }), false)
})

test('desktop Chrome: guidance never shows', () => {
  assert.equal(shouldShowIosInstallGuidance({ ...base, userAgent: DESKTOP_CHROME, maxTouchPoints: 0 }), false)
})

test('Chrome on iOS (CriOS): guidance never shows — no Safari Share route', () => {
  assert.equal(shouldShowIosInstallGuidance({ ...base, userAgent: IPHONE_CHROME }), false)
})

test('Google app webview (GSA, still carries the Safari token): guidance never shows', () => {
  assert.equal(isIosSafari(IPHONE_GOOGLE_APP), false)
  assert.equal(shouldShowIosInstallGuidance({ ...base, userAgent: IPHONE_GOOGLE_APP }), false)
})

test('DuckDuckGo on iOS (DuckDuckGo token, still carries the Safari token): guidance never shows', () => {
  assert.equal(isIosSafari(IPHONE_DUCKDUCKGO), false)
  assert.equal(shouldShowIosInstallGuidance({ ...base, userAgent: IPHONE_DUCKDUCKGO }), false)
})

test('regression pin: genuine iPhone Safari and iPad Safari still pass the gate', () => {
  assert.equal(isIosSafari(IPHONE_SAFARI), true)
  assert.equal(isIosSafari(IPAD_SAFARI), true)
  assert.equal(shouldShowIosInstallGuidance(base), true)
  assert.equal(shouldShowIosInstallGuidance({ ...base, userAgent: IPAD_SAFARI }), true)
})

test('already installed (display-mode: standalone): guidance never shows', () => {
  assert.equal(shouldShowIosInstallGuidance({ ...base, displayModeStandalone: true }), false)
})

test('already installed (navigator.standalone): guidance never shows', () => {
  assert.equal(shouldShowIosInstallGuidance({ ...base, navigatorStandalone: true }), false)
})

test('dismissed once: guidance never shows again (re-ask rule is NEVER)', () => {
  assert.equal(
    shouldShowIosInstallGuidance({ ...base, dismissedAt: '2026-12-08T00:00:00.000Z' }),
    false,
  )
})

test('isIosDevice: iPhone/iPad agents and touch iPadOS only', () => {
  assert.equal(isIosDevice(IPHONE_SAFARI, 5), true)
  assert.equal(isIosDevice(IPAD_SAFARI, 5), true)
  assert.equal(isIosDevice(IPADOS_DESKTOP, 5), true)
  assert.equal(isIosDevice(IPADOS_DESKTOP, 0), false)
  assert.equal(isIosDevice(ANDROID_CHROME, 5), false)
  assert.equal(isIosDevice(DESKTOP_CHROME, 0), false)
})

test('isIosSafari: Safari yes, CriOS and desktop Chrome no', () => {
  assert.equal(isIosSafari(IPHONE_SAFARI), true)
  assert.equal(isIosSafari(IPHONE_CHROME), false)
  assert.equal(isIosSafari(DESKTOP_CHROME), false)
})

test('isStandalone: either signal is enough', () => {
  assert.equal(isStandalone({ displayModeStandalone: true }), true)
  assert.equal(isStandalone({ displayModeStandalone: false, navigatorStandalone: true }), true)
  assert.equal(isStandalone({ displayModeStandalone: false, navigatorStandalone: false }), false)
  assert.equal(isStandalone({ displayModeStandalone: false }), false)
})

test('the dismissal key is stable (renaming it would re-nag every past dismisser)', () => {
  assert.equal(IOS_INSTALL_DISMISSED_KEY, 'vp-ios-install-dismissed-at')
})
