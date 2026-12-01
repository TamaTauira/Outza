import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Ask pop-out, Option 3 (owner pick, 2026-12-01). The Ask panel used to
// arrive with the sheet's generic slide/fade; it now springs out of the
// Ask button itself — transform-origin on the button, a spring scale
// with a tilt that settles flat, and a burst of brand sparkles from the
// button. The engine is components/ask-pop.ts, staged first as
// ASKPOP_MODE=opt3 in the design rig; these pins hold the staged numbers
// and the wiring so the entrance cannot quietly revert to the old slide.
// The pins target the executable lines, not the prose around them.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const pop = read('../components/ask-pop.ts')
const sheet = read('../components/ask-sheet.tsx')

test('AskSheet runs the pop while the sheet is open', () => {
  assert.ok(sheet.includes("import { runAskPop } from '@/components/ask-pop'"), 'AskSheet must import the pop engine')
  assert.ok(sheet.includes('runAskPop(sheet)'), 'AskSheet must run the pop on the mounted sheet')
  assert.ok(sheet.includes('teardown?.()'), 'AskSheet must tear the pop down on close')
})

test('the pop keeps the staged Option 3 motion', () => {
  assert.ok(pop.includes('const POP_MS = 650'), 'the pop duration stays at 650ms')
  assert.ok(pop.includes('lerp(0.05, 1, easeOutBack(t, 1.7))'), 'the panel still springs from 5% scale on the staged spring')
  assert.ok(pop.includes('easeOutCubic(t))'), 'the tilt still settles on the staged ease-out')
  assert.ok(pop.includes('opacity: String(clamp(t * 2.6, 0, 1))'), 'the panel opacity still ramps over the first ~40%')
  assert.ok(pop.includes("setProperty('transform-origin'"), 'the pop still anchors on the button via transform-origin')
  assert.ok(pop.includes('const SPARKLE_COUNT = 12'), 'the burst still fires twelve sparkles')
  assert.ok(pop.includes('i < SPARKLE_COUNT'), 'the sparkle loop is still bound by the count')
  assert.ok(pop.includes('clamp(t * 1.7, 0, 1)'), 'the scrim still ramps over the pop as staged')
})

test('the desktop pin and the mode-aware trigger stay in place', () => {
  assert.ok(pop.includes("matchMedia('(min-width: 1024px) and (pointer: fine)')"), 'the centred mode is still the desktop panel media query')
  assert.ok(pop.includes('const PIN_PROPS'), 'the pin property set still exists')
  assert.ok(
    pop.includes("setProperty('transform', 'none')"),
    'the pin transform is a plain inline style, so the WAAPI pop can override it while it runs',
  )
  assert.ok(
    !pop.includes("setProperty('transform', 'none', 'important')"),
    'an !important pin transform outranks the WAAPI animation and the pop would never render',
  )
  assert.ok(pop.includes('for (const prop of PIN_PROPS) sheet.style.removeProperty(prop)'), 'the pin is still fully released')
  assert.ok(pop.includes('aria-label="Ask: search in your own words"'), 'the header trigger selector still matches the header button')
  assert.ok(pop.includes("querySelector<HTMLElement>('.vp-ask')"), 'the bottom-nav trigger is still looked up')
  assert.ok(pop.includes('centred ? [headerBtn, navBtn] : [navBtn, headerBtn]'), 'the trigger order still follows the sheet mode')
  assert.ok(
    pop.includes("(midPop && pinned ? 'translate(-50%, -50%) ' : '') + cs.transform"),
    'a mid-pop close still freezes the live pose with the centring translate composed back in',
  )
})

test('sparkles take the brand pair from the token file', () => {
  assert.ok(pop.includes("from '@/lib/brand'"), 'sparkle colours must come from lib/brand')
  assert.ok(pop.includes('const cols = [BRAND_ORANGE, BRAND_PINK]'), 'the burst still uses both brand colours')
  assert.ok(!pop.includes('#FF7A35') && !pop.includes('#F05A9D'), 'raw brand hex stays in lib/brand.ts')
})

test('reduced motion collapses the treatment to a fade', () => {
  assert.ok(
    pop.includes("matchMedia('(prefers-reduced-motion: reduce)')"),
    'the pop must check prefers-reduced-motion',
  )
  const gate = pop.indexOf('if (reduced ||')
  const burstCall = pop.indexOf('if (trigger) burstSparkles(anchor')
  assert.ok(gate >= 0 && burstCall > gate, 'the reduced-motion gate must sit before the sparkle burst')
  assert.ok(pop.indexOf('return', gate) < burstCall, 'the reduced branch must return before any burst can run')
  assert.ok(pop.includes('duration: 180'), 'the reduced treatment is still the 180ms fade')
})
