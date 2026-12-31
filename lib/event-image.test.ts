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
  // The scale is the effective stretch: the shipped gap stretch, moved
  // toward the strip-cap stretch by the wide factor (see the wide test).
  assert.ok(css.includes('.vp-melt-top { transform: scale(1.2, calc(-1 * var(--vp-deepy-eff, calc(1 + (var(--vp-gap-y, 0px) + 34px) / var(--vp-img-h, 1px))))); transform-origin: 50% 0; }'))
  assert.ok(css.includes('.vp-melt-bottom { transform: scale(1.2, calc(-1 * var(--vp-deepy-eff, calc(1 + (var(--vp-gap-y, 0px) + 34px) / var(--vp-img-h, 1px))))); transform-origin: 50% 100%; }'))
  assert.ok(css.includes('.vp-melt-left { transform: scale(calc(-1 * var(--vp-deepx-eff, calc(1 + (var(--vp-gap-x, 0px) + 34px) / var(--vp-img-w, 1px)))), 1.2); transform-origin: 0 50%; }'))
  assert.ok(css.includes('.vp-melt-right { transform: scale(calc(-1 * var(--vp-deepx-eff, calc(1 + (var(--vp-gap-x, 0px) + 34px) / var(--vp-img-w, 1px)))), 1.2); transform-origin: 100% 50%; }'))
  assert.ok(css.includes('--vp-sd-x: calc(1 + (var(--vp-gap-x, 0px) + 34px) / var(--vp-img-w, 1px))'))
  assert.ok(css.includes('--vp-sd-y: calc(1 + (var(--vp-gap-y, 0px) + 34px) / var(--vp-img-h, 1px))'))
  assert.ok(css.includes('@supports (width: calc(1cqh * 2)) and (transform: scale(calc(1 + 1px / 1px)))'))
  // The shipped card blur (floor 20px, gap x 0.45, cap 46px, plus the
  // wide-band term) is the first argument of the min; the second is the
  // wide-gated strip-window cap, which equals the shipped blur while
  // the wide factor is 0 (see the wide test).
  assert.ok(css.includes('blur(calc(min(clamp(20px, calc(var(--vp-gap-y, 24px) * 0.45), 46px) + min(var(--vp-wide-y, 0) * var(--vp-gap-y, 0px) * 0.4, 54px), clamp(20px, calc(var(--vp-gap-y, 24px) * 0.45), 46px) * (1 - var(--vp-wide-y, 0)) + var(--vp-wide-y, 0) * var(--vp-gap-y, 0px) / var(--vp-deepy-eff, calc(1 + (var(--vp-gap-y, 0px) + 34px) / var(--vp-img-h, 1px))))))'))
  assert.ok(css.includes('blur(calc(min(clamp(20px, calc(var(--vp-gap-x, 24px) * 0.45), 46px) + min(var(--vp-wide-x, 0) * var(--vp-gap-x, 0px) * 0.4, 54px), clamp(20px, calc(var(--vp-gap-x, 24px) * 0.45), 46px) * (1 - var(--vp-wide-x, 0)) + var(--vp-wide-x, 0) * var(--vp-gap-x, 0px) / var(--vp-deepx-eff, calc(1 + (var(--vp-gap-x, 0px) + 34px) / var(--vp-img-w, 1px))))))'))
})

test('the soft copies mask out with distance from the seam, on all four sides', () => {
  const css = read('../app/globals.css')
  assert.ok(css.includes('.vp-melt-top.vp-melt-soft'))
  // The mask sits on the melt core, whose doubled box puts the seam at
  // the gradient's 50% point: full strength is held to the seam, then the
  // stop — the nearest of the frame edge, the copy's own end and the
  // wide-regime reach cap — so the soft copy never ends mid-band with a
  // step when the gap outgrows it, and never spans a hero band either.
  // At card geometry the cap (120px) sits past the frame edge, so the
  // stop there is still the nearer of gap and image size, as shipped.
  assert.ok(css.includes('mask-image: linear-gradient(to bottom, #000 0, #000 50%, transparent calc(50% + min(var(--vp-gap-y, 0px), var(--vp-img-h, 0px), calc(30px + (1 - var(--vp-wide-y, 0)) * 90px)) * 1.05 / var(--vp-softy-eff, 1.05)))'))
  assert.ok(css.includes('mask-image: linear-gradient(to top, #000 0, #000 50%, transparent calc(50% + min(var(--vp-gap-y, 0px), var(--vp-img-h, 0px), calc(30px + (1 - var(--vp-wide-y, 0)) * 90px)) * 1.05 / var(--vp-softy-eff, 1.05)))'))
  assert.ok(css.includes('mask-image: linear-gradient(to right, #000 0, #000 50%, transparent calc(50% + min(var(--vp-gap-x, 0px), var(--vp-img-w, 0px), calc(30px + (1 - var(--vp-wide-x, 0)) * 90px)) * 1.05 / var(--vp-softx-eff, 1.05)))'))
  assert.ok(css.includes('mask-image: linear-gradient(to left, #000 0, #000 50%, transparent calc(50% + min(var(--vp-gap-x, 0px), var(--vp-img-w, 0px), calc(30px + (1 - var(--vp-wide-x, 0)) * 90px)) * 1.05 / var(--vp-softx-eff, 1.05)))'))
})

test('wide bands strengthen the melt with distance; card geometry is untouched', () => {
  const css = read('../app/globals.css')
  // The wide factor per axis is 0 up to a 40px gap and 1 at 80px, and it
  // is continuous in the gap, so no frame size flips the treatment
  // stepwise. Every term it drives is 0 at card geometry, where the
  // computed filters are exactly the shipped ones.
  assert.ok(css.includes('--vp-wide-x: clamp(0, calc((var(--vp-gap-x) - 40px) / 40px), 1)'))
  assert.ok(css.includes('--vp-wide-y: clamp(0, calc((var(--vp-gap-y) - 40px) / 40px), 1)'))
  // The deep copies fade toward the frame edge in the wide regime (both
  // stops opaque when the factor is 0, so the mask is a no-op on cards).
  // The full gradient is pinned per side: direction, axis vars, the
  // full-strength hold to the core's seam (its 50% point) and the
  // stretch-corrected stop past it (the gap divided by the copy's flip
  // stretch, so the fade completes at the frame edge, not past it).
  assert.ok(css.includes('mask-image: linear-gradient(to bottom, #000 0, #000 50%, rgb(0 0 0 / calc(1 - var(--vp-wide-y, 0) * 0.55)) calc(50% + min(var(--vp-gap-y, 0px) / var(--vp-deepy-eff, calc(1 + (var(--vp-gap-y, 0px) + 34px) / var(--vp-img-h, 1px))), var(--vp-img-h, 0px))))'))
  assert.ok(css.includes('mask-image: linear-gradient(to top, #000 0, #000 50%, rgb(0 0 0 / calc(1 - var(--vp-wide-y, 0) * 0.55)) calc(50% + min(var(--vp-gap-y, 0px) / var(--vp-deepy-eff, calc(1 + (var(--vp-gap-y, 0px) + 34px) / var(--vp-img-h, 1px))), var(--vp-img-h, 0px))))'))
  assert.ok(css.includes('mask-image: linear-gradient(to right, #000 0, #000 50%, rgb(0 0 0 / calc(1 - var(--vp-wide-x, 0) * 0.55)) calc(50% + min(var(--vp-gap-x, 0px) / var(--vp-deepx-eff, calc(1 + (var(--vp-gap-x, 0px) + 34px) / var(--vp-img-w, 1px))), var(--vp-img-w, 0px))))'))
  assert.ok(css.includes('mask-image: linear-gradient(to left, #000 0, #000 50%, rgb(0 0 0 / calc(1 - var(--vp-wide-x, 0) * 0.55)) calc(50% + min(var(--vp-gap-x, 0px) / var(--vp-deepx-eff, calc(1 + (var(--vp-gap-x, 0px) + 34px) / var(--vp-img-w, 1px))), var(--vp-img-w, 0px))))'))
  // The dark vignette dim relaxes in the wide regime, so the seam does
  // not read as a brightness step; on cards it stays the shipped 0.8.
  assert.ok(css.includes('brightness(calc(0.8 + var(--vp-wide-y, 0) * 0.12))'))
  assert.ok(css.includes('brightness(calc(0.8 + var(--vp-wide-x, 0) * 0.12))'))
  // The soft copies blur harder in the wide regime; on cards the added
  // term is 0 and they keep their shipped 3px.
  assert.ok(css.includes('blur(calc(3px + var(--vp-wide-y, 0) * min(8px, 0.025 * var(--vp-img-h, 1px))))'))
  assert.ok(css.includes('blur(calc(3px + var(--vp-wide-x, 0) * min(8px, 0.025 * var(--vp-img-w, 1px))))'))
  // The strip cap: the stretch that would make the band's window exactly
  // 12% of the photo, and the effective stretches that move from the
  // shipped values toward it as the wide factor rises — at factor 0 the
  // effective stretches are exactly the shipped ones, so card geometry
  // computes identically.
  assert.ok(css.includes('--vp-strip-x: calc(var(--vp-gap-x, 0px) / (0.12 * var(--vp-img-w, 1px)))'))
  assert.ok(css.includes('--vp-strip-y: calc(var(--vp-gap-y, 0px) / (0.12 * var(--vp-img-h, 1px)))'))
  assert.ok(css.includes('--vp-deepx-eff: calc(var(--vp-sd-x) + var(--vp-wide-x, 0) * max(0, var(--vp-strip-x) - var(--vp-sd-x)))'))
  assert.ok(css.includes('--vp-deepy-eff: calc(var(--vp-sd-y) + var(--vp-wide-y, 0) * max(0, var(--vp-strip-y) - var(--vp-sd-y)))'))
  assert.ok(css.includes('--vp-softx-eff: calc(1.05 + var(--vp-wide-x, 0) * max(0, var(--vp-strip-x) - 1.05))'))
  assert.ok(css.includes('--vp-softy-eff: calc(1.05 + var(--vp-wide-y, 0) * max(0, var(--vp-strip-y) - 1.05))'))
  // The soft copies stretch on the flip axis only in the wide regime;
  // the cross axis keeps its shipped 1.05, so the band stays registered
  // with the sharp layer's rows and columns.
  assert.ok(css.includes('.vp-melt-left.vp-melt-soft {\n  transform: scale(calc(-1 * var(--vp-softx-eff, 1.05)), 1.05);\n}'))
  assert.ok(css.includes('.vp-melt-top.vp-melt-soft {\n  transform: scale(1.05, calc(-1 * var(--vp-softy-eff, 1.05)));\n}'))
})

test('the twin sits inside the filtered core, so no engine has to include overflowing content in the filter group', () => {
  const tsx = read('../components/event-image.tsx')
  const map = read('../components/map-view.tsx')
  const css = read('../app/globals.css')
  // Both melt emitters wrap main + twin in the core span.
  assert.ok(tsx.includes('className="vp-melt-core"'))
  assert.ok(map.includes('class="vp-melt-core"'))
  // The core's box spans both halves of the copy, per side, so the twin
  // is inside the filtered element's own box (WebKit clips content that
  // overflows a filtered element out of the filter group; the band
  // washed toward the surface colour on iPhone Safari while the twin
  // parked outside the filtered span).
  assert.ok(css.includes('.vp-melt-top .vp-melt-core { left: 0; top: -100%; width: 100%; height: 200%; }'))
  assert.ok(css.includes('.vp-melt-bottom .vp-melt-core { left: 0; top: 0; width: 100%; height: 200%; }'))
  assert.ok(css.includes('.vp-melt-left .vp-melt-core { top: 0; left: -100%; width: 200%; height: 100%; }'))
  assert.ok(css.includes('.vp-melt-right .vp-melt-core { top: 0; left: 0; width: 200%; height: 100%; }'))
  // The filters ride on the core, not the copy span.
  assert.ok(css.includes('.vp-melt-deep > .vp-melt-core { filter: blur(24px) saturate(1.06); }'))
  assert.ok(css.includes('.vp-melt-soft > .vp-melt-core { filter: blur(3px) saturate(1.03); }'))
  // And each copy's painting is bounded to its own box, the bound one
  // engine's filter-region clipping used to supply for free.
  assert.ok(css.includes('.vp-melt-img { -webkit-clip-path: inset(-3px); clip-path: inset(-3px); }'))
  // The main copy and the twin each occupy their half of the core, per
  // side — a swapped half would put the seam where the photo's edge is
  // not while every other pin still matched.
  assert.ok(css.includes('.vp-melt-top .vp-melt-main { left: 0; bottom: 0; width: 100%; height: 50%; }'))
  assert.ok(css.includes('.vp-melt-top .vp-melt-twin { left: 0; top: 0; width: 100%; height: 50%; transform: scaleY(-1); }'))
  assert.ok(css.includes('.vp-melt-bottom .vp-melt-main { left: 0; top: 0; width: 100%; height: 50%; }'))
  assert.ok(css.includes('.vp-melt-bottom .vp-melt-twin { left: 0; bottom: 0; width: 100%; height: 50%; transform: scaleY(-1); }'))
  assert.ok(css.includes('.vp-melt-left .vp-melt-main { top: 0; right: 0; width: 50%; height: 100%; }'))
  assert.ok(css.includes('.vp-melt-left .vp-melt-twin { top: 0; left: 0; width: 50%; height: 100%; transform: scaleX(-1); }'))
  assert.ok(css.includes('.vp-melt-right .vp-melt-main { top: 0; left: 0; width: 50%; height: 100%; }'))
  assert.ok(css.includes('.vp-melt-right .vp-melt-twin { top: 0; right: 0; width: 50%; height: 100%; transform: scaleX(-1); }'))
  // The per-axis and dark filter overrides ride on the core too — the
  // base values above are superseded by these in every real render.
  assert.ok(css.includes('.vp-melt-bottom.vp-melt-deep > .vp-melt-core { filter: blur(calc(min(clamp(20px, calc(var(--vp-gap-y, 24px) * 0.45), 46px)'))
  assert.ok(css.includes('.dark .vp-melt-bottom.vp-melt-deep > .vp-melt-core { filter: blur(calc(min(clamp(20px, calc(var(--vp-gap-y, 24px) * 0.45), 46px) + min(var(--vp-wide-y, 0) * var(--vp-gap-y, 0px) * 0.4, 54px), clamp(20px, calc(var(--vp-gap-y, 24px) * 0.45), 46px) * (1 - var(--vp-wide-y, 0)) + var(--vp-wide-y, 0) * var(--vp-gap-y, 0px) / var(--vp-deepy-eff, calc(1 + (var(--vp-gap-y, 0px) + 34px) / var(--vp-img-h, 1px)))))) saturate(1.1) brightness(calc(0.8 + var(--vp-wide-y, 0) * 0.12)); }'))
  assert.ok(css.includes('.dark .vp-melt-bottom.vp-melt-soft > .vp-melt-core { filter: blur(calc(3px + var(--vp-wide-y, 0) * min(8px, 0.025 * var(--vp-img-h, 1px)))) saturate(1.05); }'))
  // Each mask gradient is bound to its core selector: the same gradient
  // string hung back on the copy span (the placement WebKit broke) must
  // not satisfy these pins.
  assert.ok(css.includes('.vp-melt-top.vp-melt-deep > .vp-melt-core {\n  -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 50%,'))
  assert.ok(css.includes('.vp-melt-bottom.vp-melt-deep > .vp-melt-core {\n  -webkit-mask-image: linear-gradient(to top, #000 0, #000 50%,'))
  assert.ok(css.includes('.vp-melt-left.vp-melt-deep > .vp-melt-core {\n  -webkit-mask-image: linear-gradient(to right, #000 0, #000 50%,'))
  assert.ok(css.includes('.vp-melt-right.vp-melt-deep > .vp-melt-core {\n  -webkit-mask-image: linear-gradient(to left, #000 0, #000 50%,'))
  assert.ok(css.includes('.vp-melt-top.vp-melt-soft > .vp-melt-core {\n  -webkit-mask-image: linear-gradient(to bottom, #000 0, #000 50%,'))
  assert.ok(css.includes('.vp-melt-bottom.vp-melt-soft > .vp-melt-core {\n  -webkit-mask-image: linear-gradient(to top, #000 0, #000 50%,'))
  assert.ok(css.includes('.vp-melt-left.vp-melt-soft > .vp-melt-core {\n  -webkit-mask-image: linear-gradient(to right, #000 0, #000 50%,'))
  assert.ok(css.includes('.vp-melt-right.vp-melt-soft > .vp-melt-core {\n  -webkit-mask-image: linear-gradient(to left, #000 0, #000 50%,'))
})

test('melt copies load a fixed-width optimizer rendition, never the raw original', () => {
  const tsx = read('../components/event-image.tsx')
  // For an optimizable stage the raw src is the full-size original; the
  // copies are lazy, so a multi-megapixel download left the bands bare
  // surface long after the sharp layer painted (white slab at 390px).
  // The copies share the sharp layer's optimizer at one fixed width,
  // and follow it back to the direct source when the optimizer is
  // bypassed after an error.
  assert.ok(tsx.includes('`/_next/image?url=${encodeURIComponent(stage.src)}&w=${meltWidth}&q=75`'))
  // Square is 750, not 640: the 1 Jan 2027 ladder trim removed
  // 640 from deviceSizes and the optimizer 400s manual widths
  // outside the ladder (census in lib/cost-egress.test.ts).
  assert.ok(tsx.includes("const meltWidth = kind === 'hero' ? 1200 : kind === 'square' ? 750 : 480"))
  // The gate mirrors StageImage's optimizer condition exactly — a
  // srcSet stage is served direct, and the directFor bypass must
  // reach the copies too — and both call sites use the rendition.
  assert.ok(tsx.includes('const meltSrc = optimized && !stage.srcSet'))
  assert.equal(tsx.split('src={meltSrc}').length - 1, 2)
  assert.ok(tsx.includes('src={meltSrc}'))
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
