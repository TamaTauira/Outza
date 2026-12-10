import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  ASK_COLUMN_PX,
  ASK_GLOW_REACH_PX,
  ASK_ORB_PX,
  ITINERARY_COLUMN_PX,
  MIN_ORB_LABEL_CLEARANCE_PX,
  askOrbItineraryClearancePx,
  askOrbItineraryOverlapPx,
  askOrbPaintedItineraryOverlapPx,
  boxOverlapPx,
  horizontalOverlapPx,
  navColumnWidths,
} from './bottom-nav'

// C1 (Ruthless Audit v3, owner-approved 2026-12-04): the bottom nav
// physically could not display its own labels — the raised Ask orb
// overlapped the adjacent item and "Itinerary" rendered with its first
// letter occluded ("tinerary") at 390px and 375px, in both themes, and
// the signed-in Saved badge collided with the Menu avatar's space.
// The fix is geometry, and it lives in components/bottom-nav.css:
// (a) the Ask orb is 52px, centred in a fixed 54px Ask column
//     (x-centre ±27px), with its raise lowered;
// (b) nav labels are 11px at letter-spacing 0 and Itinerary holds a
//     fixed 64px column funded by the other tabs sharing what remains;
// (c) the Saved badge's right edge sits inside the Saved icon box, so
//     the badge stays inside the Saved column, clear of the Menu tab.
// These pins hold the CSS to those numbers, and the geometry helpers in
// lib/bottom-nav.ts prove the orb/label overlap is 0px at the asserted
// widths. The rendered assertion lives in e2e/bottom-nav.spec.ts.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const css = read('../components/bottom-nav.css')

/** The declaration body of the rule whose selector is exactly `selector`. */
function ruleBody(selector: string): string {
  const wanted = selector.replace(/\{\s*$/, '').trim()
  // Compare whole selectors, never substrings: a prefixed rule such as
  // `body:has(.vp-ticket-bar) .vp-ask-face` contains the `.vp-ask-face`
  // substring but is not the base rule, and PR #696 adding it ahead of the
  // base rule silently re-pointed a first-match lookup at its body. Walk
  // rule by rule and match a comma-separated selector part in full, so a
  // more specific rule can never shadow the base rule again.
  let pos = 0
  for (;;) {
    const open = css.indexOf('{', pos)
    assert.ok(open >= 0, `bottom-nav.css must keep a rule for ${selector}`)
    const close = css.indexOf('}', open)
    assert.ok(close > open, `the ${selector} rule must have a body`)
    const selectorText = css.slice(pos, open).replace(/\/\*[\s\S]*?\*\//g, '')
    if (selectorText.split(',').some((part) => part.trim() === wanted)) {
      return css.slice(open + 1, close)
    }
    pos = close + 1
  }
}

test('the Ask orb is 44px and its raise is lowered (C1a, V4 C1)', () => {
  const face = ruleBody('.vp-ask-face {')
  assert.ok(face.includes('width: 2.75rem'), 'the Ask face must be 2.75rem (44px) wide')
  assert.ok(face.includes('height: 2.75rem'), 'the Ask face must be 2.75rem (44px) tall')
  assert.ok(face.includes('bottom: 1.625rem'), 'the Ask face bottom must be 1.625rem so its top and 14px protrusion are unchanged')
  assert.ok(
    face.includes('box-shadow: 0 2px 6px rgba(240, 90, 157, 0.35)'),
    'the P1-tightened orb glow shadow must not regress',
  )
  assert.ok(css.includes('--vp-ask-raise: 1.375rem'), 'the nav raise token must be lowered to 1.375rem')
  assert.ok(!css.includes('--vp-ask-raise: 1.65rem'), 'the old 1.65rem raise must not come back')
  assert.ok(!css.includes('width: 2.4rem'), 'the orb must not shrink below 44px at narrow widths — 44px is the size')
  assert.ok(!css.includes('width: 2.15rem'), 'the orb must not shrink below 44px at narrow widths — 44px is the size')
  assert.ok(!css.includes('width: 3.25rem'), 'the 52px face must not come back — its painted glow reached the Itinerary label (V4 C1)')
})

test('the Ask column is fixed at 54px so the orb stays inside it (C1a)', () => {
  const ask = ruleBody('.vp-ask {')
  assert.ok(ask.includes('flex: 0 0 3.375rem'), 'the Ask column must be fixed at 3.375rem (54px, x-centre ±27px)')
  assert.equal(ASK_ORB_PX, 44)
  assert.equal(ASK_COLUMN_PX, 54)
  assert.ok(ASK_ORB_PX <= ASK_COLUMN_PX - 10, 'the orb must keep at least 5px of slack per side inside its column (V4 C1)')
})

test('nav labels are 11px at letter-spacing 0 and Itinerary holds 64px (C1b)', () => {
  const label = ruleBody('.vp-tab-label {')
  assert.ok(label.includes('font-size: 11px'), 'nav labels must be 11px')
  assert.ok(label.includes('letter-spacing: 0'), 'nav labels must have letter-spacing 0')
  const itinerary = ruleBody('.vp-bottom-tab--itinerary')
  assert.ok(itinerary.includes('flex: 0 0 4rem'), 'the Itinerary column must be fixed at 4rem (64px)')
  assert.equal(ITINERARY_COLUMN_PX, 64)
  assert.ok(!css.includes('@container'), 'the old negative-tracking container squeeze must not come back')
})

test('the Saved badge stays inside the Saved column (C1c)', () => {
  const badge = ruleBody('.vp-bottom-count {')
  assert.ok(badge.includes('right: 0.1rem'), "the badge's right edge must sit inside the Saved icon box")
  assert.ok(!badge.includes('right: -'), "the badge must not spill past the icon box towards the Menu tab again")
})

test('orb PAINTED box and Itinerary label overlap is 0px, with >=14px element clearance, at 390px and 375px (V4 C1)', () => {
  // The v3 version of this contract measured only the element box,
  // which excludes the glow shadow's paint — the painted orb reached
  // the label and the finding regressed. These assertions are on the
  // painted box and on real clearance, and they fail on the 52px orb.
  assert.equal(ASK_GLOW_REACH_PX, 12, 'the painted reach is 2x the 6px glow blur')
  for (const width of [390, 375]) {
    assert.equal(
      askOrbPaintedItineraryOverlapPx(width),
      0,
      `orb painted-box / label overlap must be 0px at ${width}px`,
    )
    assert.ok(
      askOrbItineraryClearancePx(width) >= MIN_ORB_LABEL_CLEARANCE_PX,
      `orb/label element clearance must be >=${MIN_ORB_LABEL_CLEARANCE_PX}px at ${width}px (got ${askOrbItineraryClearancePx(width)})`,
    )
  }
})

test('orb and Itinerary label overlap is 0px at 390px and 375px (C1)', () => {
  for (const width of [390, 375]) {
    assert.equal(askOrbItineraryOverlapPx(width), 0, `orb/label overlap must be 0px at ${width}px`)
    const widths = navColumnWidths(width)
    assert.ok(Math.abs(widths.reduce((a, b) => a + b, 0) - width) < 0.001, 'the seven columns must sum to the viewport width')
    assert.equal(widths[3], ASK_COLUMN_PX)
    assert.equal(widths[4], ITINERARY_COLUMN_PX)
    assert.ok(widths[0] >= 51, `the flexible tabs must keep at least 51px at ${width}px`)
  }
})

test('the overlap helpers measure real overlaps', () => {
  assert.equal(horizontalOverlapPx({ left: 0, right: 10 }, { left: 10, right: 20 }), 0)
  assert.equal(horizontalOverlapPx({ left: 0, right: 10 }, { left: 8, right: 20 }), 2)
  assert.equal(
    boxOverlapPx({ left: 0, right: 10, top: 0, bottom: 10 }, { left: 5, right: 15, top: 20, bottom: 30 }),
    0,
    'boxes that clear vertically do not overlap even when their x ranges cross',
  )
  assert.equal(
    boxOverlapPx({ left: 0, right: 10, top: 0, bottom: 10 }, { left: 5, right: 15, top: 5, bottom: 30 }),
    5,
  )
})
