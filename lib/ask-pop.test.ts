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

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const pop = read('../components/ask-pop.ts')
const sheet = read('../components/ask-sheet.tsx')

test('AskSheet runs the pop while the sheet is open', () => {
  assert.ok(sheet.includes("import { runAskPop } from '@/components/ask-pop'"), 'AskSheet must import the pop engine')
  assert.ok(sheet.includes('runAskPop(sheet)'), 'AskSheet must run the pop on the mounted sheet')
  assert.ok(sheet.includes('teardown?.()'), 'AskSheet must tear the pop down on close')
})

test('the pop keeps the staged Option 3 motion', () => {
  assert.ok(pop.includes('easeOutBack(t, 1.7)'), 'the spring overshoot stays at the staged 1.7')
  assert.ok(pop.includes('lerp(0.05, 1, easeOutBack(t, 1.7))'), 'the panel still springs from 5% scale')
  assert.ok(pop.includes('lerp(-3.2, 0, easeOutCubic(t))'), 'the tilt still starts at -3.2deg and settles flat')
  assert.ok(pop.includes('transform-origin'), 'the pop still anchors on the button via transform-origin')
  assert.ok(pop.includes('SPARKLE_COUNT = 12'), 'the burst still fires twelve sparkles')
})

test('sparkles take the brand pair from the token file', () => {
  assert.ok(pop.includes("from '@/lib/brand'"), 'sparkle colours must come from lib/brand')
  assert.ok(pop.includes('BRAND_ORANGE') && pop.includes('BRAND_PINK'), 'both brand colours must burst')
  assert.ok(!pop.includes('#FF7A35') && !pop.includes('#F05A9D'), 'raw brand hex stays in lib/brand.ts')
})

test('reduced motion collapses the treatment to a fade', () => {
  assert.ok(
    pop.includes("matchMedia('(prefers-reduced-motion: reduce)')"),
    'the pop must check prefers-reduced-motion',
  )
  const burstCall = pop.indexOf('burstSparkles(anchor')
  const reducedGate = pop.indexOf('if (reduced ||')
  assert.ok(reducedGate >= 0 && burstCall > reducedGate, 'the reduced-motion gate must sit before the sparkle burst')
})
