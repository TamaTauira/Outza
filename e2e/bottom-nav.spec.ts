import { expect, test } from '@playwright/test'

/**
 * C1 (Ruthless Audit v3, owner-approved 2026-12-04): the bottom nav must
 * be able to display its own labels. At 390px and 375px, in both themes:
 *  - the Ask orb is 44px and its bounding box stays inside the Ask
 *    column (x-centre ±27px, 5px slack per side);
 *  - V4 C1: the orb's PAINTED box (element box + glow shadow reach,
 *    2x the blur radius) also clears the label — painted overlap 0px
 *    and element clearance >= 14px. The v3 version of this spec
 *    measured element boxes only, which is how the regression passed;
 *  - the full string "Itinerary" is unobstructed — the orb/label
 *    bounding-box overlap is 0px and the label is not ellipsised;
 *  - the Saved badge (signed-in sessions with saves) stays inside the
 *    Saved tab's box and never overlaps the Menu tab's box.
 * The CSS-side pins for the same geometry live in
 * lib/bottom-nav-geometry.test.ts.
 */

const ORIGIN = process.env.PLAYWRIGHT_BASE_URL || 'https://outza-outza.vercel.app'

const WIDTHS = [390, 375] as const
const THEMES = ['dark', 'light'] as const

type Box = { left: number; right: number; top: number; bottom: number; width: number; height: number }

function overlapPx(a: Box, b: Box) {
  const x = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  const y = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  return x > 0 && y > 0 ? Math.min(x, y) : 0
}

for (const width of WIDTHS) {
  for (const theme of THEMES) {
    test(`bottom nav labels are unobstructed at ${width}px (${theme})`, async ({ browser }) => {
      const context = await browser.newContext({
        ignoreHTTPSErrors: true,
        viewport: { width, height: width === 390 ? 844 : 667 },
        colorScheme: theme,
        isMobile: true,
        hasTouch: true,
      })
      const page = await context.newPage()
      await page.goto(ORIGIN + '/', { waitUntil: 'domcontentloaded', timeout: 30_000 })
      const nav = page.locator('.vp-bottom-nav')
      await expect(nav).toBeVisible()

      const boxes = await page.evaluate(() => {
        const rect = (el: Element | null) => {
          if (!el) return null
          const r = el.getBoundingClientRect()
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
        }
        const label = document.querySelector('.vp-bottom-tab--itinerary .vp-tab-label')
        const faceEl = document.querySelector('.vp-ask-face')
        const shadow = faceEl ? getComputedStyle(faceEl).boxShadow : ''
        const sm = shadow.match(/(-?[\d.]+)px\s+(-?[\d.]+)px\s+(-?[\d.]+)px/)
        const glowReach = sm ? 2 * parseFloat(sm[3]) : 0
        return {
          glowReach,
          ask: rect(document.querySelector('.vp-ask')),
          face: rect(document.querySelector('.vp-ask-face')),
          itineraryTab: rect(document.querySelector('.vp-bottom-tab--itinerary')),
          itineraryLabel: rect(label),
          itineraryText: label?.textContent ?? '',
          itineraryClipped: label ? label.scrollWidth > label.clientWidth + 0.5 : null,
          savedTab: rect(document.querySelector('a.vp-bottom-tab[href="/saved"]')),
          menuTab: rect(document.querySelector('.vp-menu')),
          badge: rect(document.querySelector('.vp-bottom-count')),
        }
      })

      expect(boxes.ask, 'the Ask button must render').not.toBeNull()
      expect(boxes.face, 'the Ask orb must render').not.toBeNull()
      expect(boxes.itineraryLabel, 'the Itinerary label must render').not.toBeNull()
      const ask = boxes.ask as Box
      const face = boxes.face as Box
      const itineraryLabel = boxes.itineraryLabel as Box

      // (a) The orb is 44px and stays inside the Ask column (x-centre ±27px).
      expect(Math.abs(face.width - 44)).toBeLessThanOrEqual(1)
      expect(Math.abs(face.height - 44)).toBeLessThanOrEqual(1)
      expect(ask.width).toBeGreaterThanOrEqual(53)
      expect(ask.width).toBeLessThanOrEqual(55)
      expect(face.left).toBeGreaterThanOrEqual(ask.left - 0.5)
      expect(face.right).toBeLessThanOrEqual(ask.right + 0.5)

      // (b) "Itinerary" renders in full, unobstructed by the orb.
      expect(boxes.itineraryText).toBe('Itinerary')
      expect((boxes.itineraryTab as Box).width).toBeGreaterThanOrEqual(63)
      expect(boxes.itineraryClipped, 'the Itinerary label must not be ellipsised').toBe(false)
      expect(overlapPx(face, itineraryLabel), 'orb/label bounding-box overlap must be 0px').toBe(0)

      // (b2) V4 C1: clearance and painted-box contract. The painted box
      // expands the element box by the glow's reach (2x blur); on the
      // 52px orb the painted right edge reached 228px vs the label's
      // 227px at 390px — a painted overlap the element-box check missed.
      const clearance = itineraryLabel.left - face.right
      expect(clearance, 'orb/label element clearance must be >= 14px').toBeGreaterThanOrEqual(14)
      const painted = {
        left: face.left - boxes.glowReach,
        right: face.right + boxes.glowReach,
        top: face.top - boxes.glowReach,
        bottom: face.bottom + boxes.glowReach,
        width: face.width + 2 * boxes.glowReach,
        height: face.height + 2 * boxes.glowReach,
      }
      expect(overlapPx(painted, itineraryLabel), 'orb PAINTED-box / label overlap must be 0px').toBe(0)

      // (c) The Saved badge, when present, stays inside the Saved tab and
      // clear of the Menu tab. Signed-out sessions render no badge; the
      // anchoring is also pinned in lib/bottom-nav-geometry.test.ts.
      if (boxes.badge && boxes.savedTab && boxes.menuTab) {
        const badge = boxes.badge as Box
        const savedTab = boxes.savedTab as Box
        const menuTab = boxes.menuTab as Box
        expect(badge.left).toBeGreaterThanOrEqual(savedTab.left - 0.5)
        expect(badge.right).toBeLessThanOrEqual(savedTab.right + 0.5)
        expect(overlapPx(badge, menuTab), 'badge/Menu bounding-box overlap must be 0px').toBe(0)
      }

      await context.close()
    })
  }
}
