import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isMarketingPath, isTextEntryField, navShouldHide, obscuredBottomInset, roamBottomChrome, shouldPopSaved, wantsBottomNav } from './bottom-nav'

const phone = { pointerCoarse: true, horizontalSegments: 1 }
const tablet = { pointerCoarse: true, horizontalSegments: 1 }
const desktop = { pointerCoarse: false, horizontalSegments: 1 }

test('bottom nav covers phones and a side-by-side span', () => {
  assert.equal(wantsBottomNav({ ...phone, width: 320, height: 568 }), true)
  assert.equal(wantsBottomNav({ ...phone, width: 375, height: 667 }), true)
  assert.equal(wantsBottomNav({ ...phone, width: 390, height: 844 }), true)
  assert.equal(wantsBottomNav({ ...phone, width: 430, height: 932 }), true)
  assert.equal(wantsBottomNav({ ...phone, width: 667, height: 375 }), true)
  assert.equal(wantsBottomNav({ ...phone, width: 344, height: 882 }), true)
  assert.equal(wantsBottomNav({ ...phone, width: 690, height: 829 }), true)
  assert.equal(wantsBottomNav({ ...tablet, width: 507, height: 1024 }), true)
  assert.equal(wantsBottomNav({ ...phone, width: 540, height: 720 }), true)
  assert.equal(wantsBottomNav({ ...desktop, width: 1080, height: 720, horizontalSegments: 2 }), true)
  assert.equal(wantsBottomNav({ ...tablet, width: 1114, height: 720, horizontalSegments: 2 }), true)
})

test('tablets and desktop keep the header links', () => {
  assert.equal(wantsBottomNav({ ...phone, width: 932, height: 430 }), false)
  assert.equal(wantsBottomNav({ ...tablet, width: 768, height: 1024 }), false)
  assert.equal(wantsBottomNav({ ...tablet, width: 820, height: 1180 }), false)
  assert.equal(wantsBottomNav({ ...tablet, width: 834, height: 1194 }), false)
  assert.equal(wantsBottomNav({ ...tablet, width: 884, height: 1104 }), false)
  assert.equal(wantsBottomNav({ ...tablet, width: 1024, height: 1366 }), false)
  assert.equal(wantsBottomNav({ ...tablet, width: 1024, height: 768 }), false)
  assert.equal(wantsBottomNav({ ...tablet, width: 1180, height: 820 }), false)
  assert.equal(wantsBottomNav({ ...tablet, width: 1194, height: 834 }), false)
  assert.equal(wantsBottomNav({ ...tablet, width: 1366, height: 1024 }), false)
  assert.equal(wantsBottomNav({ ...desktop, width: 1280, height: 800 }), false)
  assert.equal(wantsBottomNav({ ...desktop, width: 1440, height: 900 }), false)
  assert.equal(wantsBottomNav({ ...desktop, width: 1100, height: 1400 }), false)
  assert.equal(wantsBottomNav({ ...desktop, width: 900, height: 800 }), false)
})

test('the marketing routes belong to no consumer tab', () => {
  // The marketing header mounts this nav on /promoters, /pricing and
  // /local-ads; tabCurrent reports no current tab on any of them.
  assert.equal(isMarketingPath('/promoters'), true)
  assert.equal(isMarketingPath('/pricing'), true)
  assert.equal(isMarketingPath('/local-ads'), true)
  assert.equal(isMarketingPath('/promoters/anything'), true)
  // Consumer routes are untouched — '/local-ads' is not '/local'.
  assert.equal(isMarketingPath('/'), false)
  assert.equal(isMarketingPath('/local'), false)
  assert.equal(isMarketingPath('/local/some-listing'), false)
  assert.equal(isMarketingPath('/saved'), false)
  assert.equal(isMarketingPath('/together'), false)
  assert.equal(isMarketingPath('/itinerary'), false)
  assert.equal(isMarketingPath('/account'), false)
  assert.equal(isMarketingPath(null), false)
})

test('the bar hides on the way down and returns on the way up, at the ends, and while locked', () => {
  const page = { viewportH: 844, scrollH: 2400, locked: false }
  assert.equal(navShouldHide({ ...page, scrollY: 400, delta: 20 }), true)
  assert.equal(navShouldHide({ ...page, scrollY: 380, delta: -12 }), false)
  assert.equal(navShouldHide({ ...page, scrollY: 400, delta: 2 }), null)
  assert.equal(navShouldHide({ ...page, scrollY: 0, delta: 30 }), false)
  assert.equal(navShouldHide({ ...page, scrollY: 2000, delta: 30 }), false)
  assert.equal(navShouldHide({ ...page, scrollY: 400, delta: 30, locked: true }), false)
  assert.equal(navShouldHide({ scrollY: 100, delta: 40, viewportH: 800, scrollH: 810, locked: false }), false)
})

test('the saved badge pops only when a live count grows', () => {
  assert.equal(shouldPopSaved(null, 1, true), false)
  assert.equal(shouldPopSaved(0, 3, false), false)
  assert.equal(shouldPopSaved(0, 0, true), false)
  assert.equal(shouldPopSaved(2, 1, true), false)
  assert.equal(shouldPopSaved(0, 1, true), true)
  assert.equal(shouldPopSaved(4, 5, true), true)
})

test('browser chrome over the viewport bottom becomes a bar inset, keyboards and zoom do not', () => {
  const base = { innerHeight: 844, vvOffsetTop: 0, vvScale: 1, keyboardLikely: false }
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 844 }), 0)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 782 }), 62)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 800, vvOffsetTop: 20 }), 24)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 782.6 }), 61)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 684.6 }), 159)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 900 }), 0)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: null }), 0)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: Number.NaN }), 0)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 500, keyboardLikely: true }), 0)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 400, vvScale: 2 }), 0)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 782, vvScale: 0.5 }), 0)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 782, vvScale: 1.02 }), 0)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 782, vvScale: Number.NaN }), 0)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 782, vvScale: null }), 0)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 782, vvScale: 1.005 }), 62)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 400 }), 160)
  assert.equal(obscuredBottomInset({ ...base, vvHeight: 0 }), 0)
})

test('only text-entry fields count as a likely keyboard', () => {
  assert.equal(isTextEntryField(null), false)
  assert.equal(isTextEntryField({ tag: 'INPUT', type: 'text', isContentEditable: false }), true)
  assert.equal(isTextEntryField({ tag: 'INPUT', type: 'search', isContentEditable: false }), true)
  assert.equal(isTextEntryField({ tag: 'INPUT', type: undefined, isContentEditable: false }), true)
  assert.equal(isTextEntryField({ tag: 'INPUT', type: 'checkbox', isContentEditable: false }), false)
  assert.equal(isTextEntryField({ tag: 'INPUT', type: 'radio', isContentEditable: false }), false)
  assert.equal(isTextEntryField({ tag: 'INPUT', type: 'range', isContentEditable: false }), false)
  assert.equal(isTextEntryField({ tag: 'TEXTAREA', type: undefined, isContentEditable: false }), true)
  assert.equal(isTextEntryField({ tag: 'SELECT', type: undefined, isContentEditable: false }), true)
  assert.equal(isTextEntryField({ tag: 'BUTTON', type: 'button', isContentEditable: false }), false)
  assert.equal(isTextEntryField({ tag: 'A', type: undefined, isContentEditable: false }), false)
  assert.equal(isTextEntryField({ tag: 'DIV', type: undefined, isContentEditable: true }), true)
})

test('mascot chrome clears the bar and stays put on desktop', () => {
  assert.equal(roamBottomChrome({ mobile: false, map: false, navOffset: 0, segmentLimited: false }), 20)
  assert.equal(roamBottomChrome({ mobile: true, map: false, navOffset: 0, segmentLimited: false }), 96)
  assert.equal(roamBottomChrome({ mobile: true, map: true, navOffset: 0, segmentLimited: false }), 176)
  const phoneNav = roamBottomChrome({ mobile: true, map: false, navOffset: 90, segmentLimited: false })
  assert.ok(phoneNav >= 90 + 96)
  const tabletNav = roamBottomChrome({ mobile: false, map: false, navOffset: 72, segmentLimited: false })
  assert.ok(tabletNav > 72)
  assert.ok(roamBottomChrome({ mobile: true, map: false, navOffset: 90, segmentLimited: true }) < 80)
})
