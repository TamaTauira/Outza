import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

// Edge-melt treatment (owner pick, 2026-11-29): the whole photo, uncropped,
// centred in the frame; each gap band is the photo's own edge mirrored
// across the seam and blurred harder with distance, on every EventImage
// surface. These pins keep the sharp layer from regressing to a cover crop,
// keep the fill from regressing to a cover-blur backdrop, and keep the
// --vp-ratio hook wired at both ends.

test('the sharp layer is contained and nothing cover-crops the photo', () => {
  const tsx = read('../components/event-image.tsx')
  const stage = tsx.slice(tsx.indexOf('function StageImage'), tsx.indexOf('function MeltImage'))
  assert.match(stage, /'object-contain'/)
  assert.equal(stage.includes('object-cover'), false)
  assert.equal(tsx.includes('vp-photo-blur'), false)
  assert.equal(tsx.includes('vp-photo-shade'), false)
})

test('the melt renders a deep and a soft copy for each of the four sides', () => {
  const tsx = read('../components/event-image.tsx')
  assert.ok(tsx.includes("const MELT_SIDES = ['top', 'bottom', 'left', 'right'] as const"))
  assert.ok(tsx.includes('vp-photo-melt'))
  assert.ok(tsx.includes('depth="deep"'))
  assert.ok(tsx.includes('depth="soft"'))
})

test('globals.css sizes the fit layer and the melt geometry from --vp-ratio', () => {
  const css = read('../app/globals.css')
  assert.ok(css.includes('.vp-photo-fit:not(.is-open)'))
  assert.ok(css.includes('aspect-ratio: var(--vp-ratio)'))
  assert.ok(css.includes('calc(100cqh * var(--vp-ratio))'))
  assert.ok(css.includes('--vp-img-w: min(100cqw, calc(100cqh * var(--vp-ratio)))'))
  assert.ok(css.includes('--vp-img-h: min(100cqh, calc(100cqw / var(--vp-ratio)))'))
  assert.ok(css.includes('--vp-gap-x: calc((100cqw - var(--vp-img-w)) / 2)'))
  assert.ok(css.includes('--vp-gap-y: calc((100cqh - var(--vp-img-h)) / 2)'))
  const base = css.slice(css.indexOf('.vp-photo-fit,'), css.indexOf('.vp-photo-feather'))
  assert.ok(base.includes('.vp-photo-fit.is-open'))
  assert.ok(base.includes('width: 100%'))
  assert.ok(base.includes('height: 100%'))
})

test('each melt side flips across its seam edge and the deep copies stretch by the gap they cross', () => {
  const css = read('../app/globals.css')
  assert.match(css, /\.vp-melt-top \{[^}]*transform-origin: 50% 0;/)
  assert.match(css, /\.vp-melt-bottom \{[^}]*transform-origin: 50% 100%;/)
  assert.match(css, /\.vp-melt-left \{[^}]*transform-origin: 0 50%;/)
  assert.match(css, /\.vp-melt-right \{[^}]*transform-origin: 100% 50%;/)
  // The flip-axis scale is negative (the mirror) and grows by the gap, so
  // the melt reaches the frame edge even when the gap is wider than the
  // photo itself; a fixed scale would leave flat surface strips there.
  assert.ok(css.includes('calc(-1 - (var(--vp-gap-y, 0px) + 34px) / var(--vp-img-h, 1px))'))
  assert.ok(css.includes('calc(-1 - (var(--vp-gap-x, 0px) + 34px) / var(--vp-img-w, 1px))'))
  assert.ok(css.includes('@supports (width: calc(1cqh * 2)) and (transform: scale(calc(1 + 1px / 1px)))'))
  assert.ok(css.includes('blur(clamp(20px, calc(var(--vp-gap-y, 24px) * 0.45), 46px))'))
  assert.ok(css.includes('blur(clamp(20px, calc(var(--vp-gap-x, 24px) * 0.45), 46px))'))
})

test('the soft copies mask out with distance from the seam, on all four sides', () => {
  const css = read('../app/globals.css')
  assert.ok(css.includes('.vp-melt-top.vp-melt-soft'))
  // The stop is the nearer of the frame edge and the copy's own end, so
  // the soft copy never ends mid-band with a step when the gap outgrows it.
  assert.ok(css.includes('mask-image: linear-gradient(to bottom, #000 0, transparent calc(min(var(--vp-gap-y, 0px), var(--vp-img-h, 0px))))'))
  assert.ok(css.includes('mask-image: linear-gradient(to top, #000 0, transparent calc(min(var(--vp-gap-y, 0px), var(--vp-img-h, 0px))))'))
  assert.ok(css.includes('mask-image: linear-gradient(to right, #000 0, transparent calc(min(var(--vp-gap-x, 0px), var(--vp-img-w, 0px))))'))
  assert.ok(css.includes('mask-image: linear-gradient(to left, #000 0, transparent calc(min(var(--vp-gap-x, 0px), var(--vp-img-w, 0px))))'))
})

test('melt copies load eagerly only for priority images and never carry a srcSet', () => {
  const tsx = read('../components/event-image.tsx')
  const melt = tsx.slice(tsx.indexOf('function MeltImage'), tsx.indexOf('function HoldingImage'))
  assert.ok(melt.includes("loading={priority ? 'eager' : 'lazy'}"))
  assert.equal(melt.includes('srcSet'), false)
})

test('EventImage still publishes the measured ratio and the is-open state', () => {
  const tsx = read('../components/event-image.tsx')
  assert.ok(tsx.includes("photoStyle['--vp-ratio'] = String(ratio)"))
  assert.ok(tsx.includes("'has-ratio'"))
  assert.ok(tsx.includes("!ratio && 'is-open'"))
  // The probed bitmap ratio outranks the stored dimensions once measured,
  // so the melt's seam sits on the photo's real edge.
  assert.ok(tsx.includes('const ratio = (probed ? probeRatio : null) ?? ratioOf(width, height)'))
})

test('a missing picture still falls back to the covering holding art', () => {
  const tsx = read('../components/event-image.tsx')
  const holding = tsx.slice(tsx.indexOf('function HoldingImage'))
  assert.ok(holding.includes('object-cover'))
})
