import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// The white glow around the mascot bitmap used to be a CSS drop-shadow
// filter on the <img> in MascotArt. Under the stage's animated transforms,
// WebKit can clip a filter's output at the element's own box, so on some
// loads the halo stopped at a hard rectangle around him instead of fading
// out (owner report, 2026-11-29 — the same Saved empty state rendering
// with and without the box). The glow is now a background-gradient halo
// element behind the cutout: a background cannot be filter-clipped, and
// the gradient reaches fully transparent well inside its own box, so its
// edge can never show. These pins hold that — the filter rim must never
// come back, and the halo must stay dark-gated so light theme renders no
// halo, exactly as before.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('MascotArt applies no filter rim to the mascot image', () => {
  const tsx = read('../components/vibepeep-mascot.tsx')
  assert.ok(!tsx.includes('drop-shadow'), 'vibepeep-mascot.tsx must not put a drop-shadow filter on the mascot')
  assert.ok(!tsx.includes('rgba(255,255,255,0.42)'), 'the old rim shadow value must not survive in the component')
})

test('MascotArt renders a halo element behind the cutout', () => {
  const tsx = read('../components/vibepeep-mascot.tsx')
  const art = tsx.slice(tsx.indexOf('function MascotArt'), tsx.indexOf('export function VibePeepMascot'))
  assert.ok(art.includes('vp-halo'), 'MascotArt must render the .vp-halo element')
  assert.ok(art.includes('vp-art'), 'MascotArt must wrap the art in the .vp-art positioning context')
  assert.ok(
    art.indexOf('vp-halo') < art.indexOf('<Image'),
    'the halo element must come before the image so it paints behind the cutout',
  )
})

test('the halo keeps the old rim gating: dark surfaces or dark theme only', () => {
  const tsx = read('../components/vibepeep-mascot.tsx')
  // onDark shows the halo outright; every other caller gets it only under
  // the dark theme, so the light-theme render has no halo at all.
  assert.ok(
    tsx.includes("onDark ? 'block' : 'hidden dark:block'"),
    'the halo span must be display-gated exactly like the rim it replaced',
  )
})

test('the halo CSS is a background gradient that dies inside its own box', () => {
  const css = read('../components/vibepeep-mascot.css')
  const start = css.indexOf('.vp-halo')
  assert.ok(start >= 0, 'vibepeep-mascot.css must define the .vp-halo rule')
  const rule = css.slice(start, css.indexOf('}', start))
  assert.ok(rule.includes('position: absolute'), 'the halo must be positioned against the art box, out of flow')
  assert.ok(rule.includes('inset: -22%'), 'the halo must extend past the image box on every side')
  assert.ok(
    rule.includes('radial-gradient(closest-side, rgba(255, 255, 255, 0.42), rgba(255, 255, 255, 0) 72%)'),
    'the halo gradient must fade from the old rim strength to fully transparent at 72%',
  )
  assert.ok(rule.includes('pointer-events: none'), 'the halo must never intercept taps')
})
