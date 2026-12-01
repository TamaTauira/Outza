import { BRAND_ORANGE, BRAND_PINK } from '@/lib/brand'

/**
 * Ask pop-out, Option 3 (owner pick, 2026-12-01): the Ask panel springs
 * out of the Ask button itself — a spring pop whose transform-origin sits
 * on the button, a slight tilt (-3.2deg) that settles flat, and a burst of
 * brand sparkles from the button, fanned into the screen (down from the
 * desktop header button, up from the phone's bottom-nav button). The
 * scrim ramps up over the pop the way the staging framed it.
 *
 * The curves are the staged design's, sampled into WAAPI keyframes:
 * scale 0.05 -> 1 on easeOutBack(1.7), tilt on easeOutCubic, opacity
 * ramped over the first ~40%. POP_MS is 650ms — the rig staged the
 * motion in discrete steps rather than real time, and 650ms sits in
 * that range while staying snappy. Sparkles are decorative: under
 * prefers-reduced-motion the whole treatment collapses to a plain fade,
 * and without WAAPI the panel simply appears.
 *
 * The sheet's own CSS entrance (tailwindcss-animate slide/fade) is
 * suppressed inline for the lifetime of the open, so the pop owns the
 * entrance; the exit animation is untouched. On desktop the sheet is
 * centred by a translate(-50%, -50%), which would fight a scale about
 * the button, so for the length of the pop the sheet is pinned to its
 * measured visual box (the staging's trick) and unpinned as it settles —
 * the stylesheet centring then resumes with no visible step. If the
 * sheet grows while the pop runs (the search bar swapping in), a
 * ResizeObserver re-pins around the same centre so nothing snaps.
 */

const POP_MS = 650
const PANEL_STEPS = 28
const SPARKLE_STEPS = 20
const SPARKLE_COUNT = 12
const SPARKLE_LAYER_ID = 'vp-ask-sparkles'
const STAR_PATH = 'M12 0 L14.5 9.5 L24 12 L14.5 14.5 L12 24 L9.5 14.5 L0 12 L9.5 9.5 Z'

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const easeOutCubic = (t: number) => 1 - Math.pow(1 - t, 3)
const easeOutBack = (t: number, c1: number) => {
  const c3 = c1 + 1
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2)
}

type Rect = { x: number; y: number; w: number; h: number; cx: number; cy: number }

const rectOf = (el: Element): Rect => {
  const r = el.getBoundingClientRect()
  return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }
}

/** On screen and usable as an anchor: real size, not hidden, and its
 *  centre inside the viewport (a scrolled-away bottom nav fails this). */
const isUsableTrigger = (el: HTMLElement | null): el is HTMLElement => {
  if (!el) return false
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return false
  const s = window.getComputedStyle(el)
  if (s.display === 'none' || s.visibility === 'hidden') return false
  const cx = r.x + r.width / 2
  const cy = r.y + r.height / 2
  return cx >= -8 && cx <= window.innerWidth + 8 && cy >= -8 && cy <= window.innerHeight + 8
}

/**
 * The Ask control that opened the sheet. Which one leads depends on the
 * sheet's own mode: the centred desktop panel belongs to the header
 * button; the docked sheet belongs to the bottom-nav button — on tablets
 * both can be visible at once, and the wrong one would put the pop at
 * the far end of the screen from the tap.
 */
function findAskTrigger(centred: boolean): HTMLElement | null {
  const headerBtn =
    document.querySelector<HTMLElement>(
      'header.vp-site-header button[aria-label="Ask: search in your own words"]',
    ) ?? document.querySelector<HTMLElement>('header.vp-site-header button[aria-label^="Ask"]')
  const navBtn = document.querySelector<HTMLElement>('.vp-ask')
  const order = centred ? [headerBtn, navBtn] : [navBtn, headerBtn]
  for (const candidate of order) {
    if (isUsableTrigger(candidate)) return candidate
  }
  return null
}

const PIN_PROPS = ['left', 'top', 'right', 'bottom', 'margin', 'transform'] as const

/**
 * Runs the pop on an already-mounted Ask sheet. Returns a teardown that
 * cancels the pop, removes the sparkles and restores every inline style
 * it touched — call it when the sheet closes or unmounts.
 */
export function runAskPop(sheet: HTMLElement): () => void {
  let cancelled = false
  let started = false
  let pollTimer = 0
  let settleTimer = 0
  const animations: Animation[] = []
  let sparkleLayer: HTMLDivElement | null = null
  let pinned = false
  let sheetAnim: Animation | null = null
  let popAnim: Animation | null = null
  let overlay: HTMLElement | null = null
  let overlayAnim: Animation | null = null
  let resizeObs: ResizeObserver | null = null

  // The pop owns the entrance: silence the sheet's CSS animation and
  // transition, and hold it invisible until the pop starts, so it never
  // flashes up in its resting place first. The hold is `visibility`, so
  // the unseen sheet is also out of the tab order and hit-testing.
  sheet.style.setProperty('animation', 'none', 'important')
  sheet.style.setProperty('transition', 'none', 'important')
  sheet.style.visibility = 'hidden'

  const unpin = () => {
    if (!pinned) return
    for (const prop of PIN_PROPS) sheet.style.removeProperty(prop)
    pinned = false
  }

  const releaseOverlay = () => {
    overlayAnim?.cancel()
    overlayAnim = null
    overlay?.style.removeProperty('animation')
    overlay?.style.removeProperty('transition')
    overlay = null
  }

  const dropSparkles = () => {
    sparkleLayer?.remove()
    sparkleLayer = null
  }

  const burstSparkles = (origin: { cx: number; cy: number }, fanDown: boolean) => {
    dropSparkles()
    document.getElementById(SPARKLE_LAYER_ID)?.remove()
    const layer = document.createElement('div')
    layer.id = SPARKLE_LAYER_ID
    layer.setAttribute('aria-hidden', 'true')
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:99999'
    document.body.appendChild(layer)
    sparkleLayer = layer

    const NS = 'http://www.w3.org/2000/svg'
    const cols = [BRAND_ORANGE, BRAND_PINK]
    for (let i = 0; i < SPARKLE_COUNT; i++) {
      // Fan into the screen: 12deg..168deg from a top button, mirrored to
      // 192deg..348deg from a bottom one, so nothing flies off-edge.
      const sweep = 12 + i * (156 / (SPARKLE_COUNT - 1)) + (i % 3) * 5
      const ang = ((fanDown ? sweep : sweep + 180) * Math.PI) / 180
      const dist = 52 + ((i * 41) % 86)
      const size = 10 + ((i * 7) % 13)
      const dx = Math.cos(ang) * dist
      const dy = Math.sin(ang) * dist + (fanDown ? 12 : -12)
      const rot = (i % 2 ? 1 : -1) * (40 + ((i * 29) % 80))

      const el = document.createElementNS(NS, 'svg')
      el.setAttribute('viewBox', '0 0 24 24')
      el.innerHTML =
        i % 3 === 2
          ? `<circle cx="12" cy="12" r="6" fill="${cols[i % 2]}"/>`
          : `<path d="${STAR_PATH}" fill="${cols[i % 2]}"/>`
      el.style.cssText = `position:fixed;left:0;top:0;width:${size}px;height:${size}px;overflow:visible`
      layer.appendChild(el)

      const frames: Keyframe[] = []
      for (let s = 0; s <= SPARKLE_STEPS; s++) {
        const t = s / SPARKLE_STEPS
        const pe = easeOutCubic(clamp(t * 1.25, 0, 1))
        const po = t < 0.18 ? t / 0.18 : clamp(1 - (t - 0.55) / 0.45, 0, 1)
        const x = origin.cx + dx * pe - size / 2
        const y = origin.cy + dy * pe - size / 2
        frames.push({
          offset: t,
          transform: `translate(${x}px, ${y}px) rotate(${rot * pe}deg) scale(${0.4 + 0.6 * pe})`,
          opacity: String(po),
        })
      }
      animations.push(el.animate(frames, { duration: POP_MS, easing: 'linear', fill: 'both' }))
    }
    settleTimer = window.setTimeout(dropSparkles, POP_MS + 60)
  }

  /** The scrim ramps up over the pop, as staged, instead of snapping to
   *  full darkness on its own CSS fade while the panel is still small. */
  const rampOverlay = () => {
    const found =
      sheet.parentElement?.querySelector<HTMLElement>('.vp-sheet-overlay') ??
      document.querySelector<HTMLElement>('.vp-sheet-overlay')
    if (!found || typeof found.animate !== 'function') return
    overlay = found
    overlay.style.setProperty('animation', 'none', 'important')
    overlay.style.setProperty('transition', 'none', 'important')
    const frames: Keyframe[] = []
    for (let s = 0; s <= PANEL_STEPS; s++) {
      const t = s / PANEL_STEPS
      frames.push({ offset: t, opacity: String(clamp(t * 1.7, 0, 1)) })
    }
    overlayAnim = overlay.animate(frames, { duration: POP_MS, easing: 'linear', fill: 'both' })
    animations.push(overlayAnim)
    overlayAnim.onfinish = () => {
      // The ramp's end state is the scrim's natural opacity, so handing
      // back is invisible — but the inline suppression stays until
      // teardown, or the overlay's own CSS fade would replay from zero.
      overlayAnim?.cancel()
      overlayAnim = null
    }
  }

  const start = () => {
    if (cancelled) return
    started = true
    const centred = window.matchMedia('(min-width: 1024px) and (pointer: fine)').matches
    const trigger = findAskTrigger(centred)
    const F = rectOf(sheet)
    const anchor = trigger ? rectOf(trigger) : { cx: F.x + F.w / 2, cy: F.y }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    sheet.style.removeProperty('visibility')

    if (reduced || typeof sheet.animate !== 'function') {
      // Reduced motion: a plain fade, nothing else. No WAAPI at all:
      // the panel simply appears (its CSS entrance stays suppressed).
      if (reduced && typeof sheet.animate === 'function') {
        const fade = sheet.animate([{ opacity: '0' }, { opacity: '1' }], {
          duration: 180,
          easing: 'ease-out',
          fill: 'both',
        })
        animations.push(fade)
        sheetAnim = fade
        fade.onfinish = () => fade.cancel()
      }
      return
    }

    if (centred) {
      // Pin the layout box onto the visual box so the pop's transform
      // composes from the true final geometry instead of fighting the
      // centring translate. Released again as the pop settles.
      sheet.style.setProperty('left', `${F.x}px`, 'important')
      sheet.style.setProperty('top', `${F.y}px`, 'important')
      sheet.style.setProperty('right', 'auto', 'important')
      sheet.style.setProperty('bottom', 'auto', 'important')
      sheet.style.setProperty('margin', '0', 'important')
      // The transform pin must NOT be !important: an !important declaration
      // outranks the WAAPI animation in the cascade, so the pop's scale
      // and tilt would never render (the panel would just appear, as the
      // first production audit caught). A plain inline style still beats
      // the stylesheet's centring translate, and the animation overrides
      // it while the pop runs.
      sheet.style.setProperty('transform', 'none')
      pinned = true

      // If the sheet grows mid-pop (the real search bar swapping in for
      // the loading line), re-pin around the same centre and re-anchor
      // the origin, so the settle does not snap to a new height.
      let lastW = sheet.offsetWidth
      let lastH = sheet.offsetHeight
      resizeObs = new ResizeObserver(() => {
        if (!pinned) return
        const w = sheet.offsetWidth
        const h = sheet.offsetHeight
        if (w === lastW && h === lastH) return
        lastW = w
        lastH = h
        const left = F.cx - w / 2
        const top = F.cy - h / 2
        sheet.style.setProperty('left', `${left}px`, 'important')
        sheet.style.setProperty('top', `${top}px`, 'important')
        sheet.style.setProperty('transform-origin', `${anchor.cx - left}px ${anchor.cy - top}px`)
      })
      resizeObs.observe(sheet)
    }
    sheet.style.setProperty('transform-origin', `${anchor.cx - F.x}px ${anchor.cy - F.y}px`)

    // The tilt is staged for a pivot just outside the panel. A pivot far
    // from the box would swing the far edge in a wide arc, so the tilt
    // is damped as the pivot's distance outside the box grows.
    const outsideX = Math.max(F.x - anchor.cx, anchor.cx - (F.x + F.w), 0)
    const outsideY = Math.max(F.y - anchor.cy, anchor.cy - (F.y + F.h), 0)
    const outside = Math.hypot(outsideX, outsideY)
    const tiltAmp = 3.2 * (outside <= 90 ? 1 : Math.max(0.45, 90 / outside))

    const frames: Keyframe[] = []
    for (let s = 0; s <= PANEL_STEPS; s++) {
      const t = s / PANEL_STEPS
      const scale = lerp(0.05, 1, easeOutBack(t, 1.7))
      const rot = lerp(-tiltAmp, 0, easeOutCubic(t))
      frames.push({
        offset: t,
        transform: `scale(${scale}) rotate(${rot}deg)`,
        opacity: String(clamp(t * 2.6, 0, 1)),
      })
    }
    const pop = sheet.animate(frames, { duration: POP_MS, easing: 'linear', fill: 'both' })
    animations.push(pop)
    sheetAnim = pop
    popAnim = pop
    pop.onfinish = () => {
      // Settle: hand the sheet back to its stylesheet geometry. The
      // entrance suppression stays until close so the CSS entrance
      // animation cannot replay underneath.
      resizeObs?.disconnect()
      pop.cancel()
      sheet.style.removeProperty('transform-origin')
      unpin()
    }

    rampOverlay()
    if (trigger) burstSparkles(anchor, anchor.cy <= window.innerHeight / 2)
  }

  // Wait until the search bar has mounted (its height is the sheet's
  // resting height) before measuring, but never wait long: a slow chunk
  // still gets its pop, measured on whatever is on screen by then, and
  // the ResizeObserver above absorbs a late swap-in on desktop.
  let tries = 0
  const awaitContent = () => {
    if (cancelled) return
    if (document.getElementById('ask-search') || tries++ >= 14) {
      start()
      return
    }
    pollTimer = window.setTimeout(awaitContent, 30)
  }
  awaitContent()

  return () => {
    cancelled = true
    window.clearTimeout(pollTimer)
    window.clearTimeout(settleTimer)
    resizeObs?.disconnect()

    if (!started) {
      // Closed before the pop ever ran: the sheet was never seen. Keep
      // the visibility hold on the departing node so it cannot flash
      // into view just to perform its exit; the node unmounts with the
      // exit and takes the hold with it.
      for (const anim of animations) anim.cancel()
      dropSparkles()
      releaseOverlay()
      sheet.style.removeProperty('animation')
      sheet.style.removeProperty('transition')
      return
    }

    // Closed mid-pop: freeze the live pose inline before cancelling, so
    // the exit animation (whose keyframes only set the end state) sets
    // off from where the panel actually is instead of snapping to full
    // size first. Two compositions matter: the frozen matrix was made
    // on the pinned box, which carries no centring translate, so for
    // the centred case the translate is composed back in; and the
    // button transform-origin stays in place, or the same matrix would
    // render a different pose. Both frozen values are plain inline
    // styles, so the exit animation overrides them as it runs. If the
    // pop already settled, this is a no-op handover.
    const cs = window.getComputedStyle(sheet)
    const midPop = popAnim !== null && (popAnim.playState === 'running' || popAnim.playState === 'paused')
    const midFade =
      !midPop && sheetAnim !== null && (sheetAnim.playState === 'running' || sheetAnim.playState === 'paused')
    const frozen =
      midPop || midFade
        ? { transform: (midPop && pinned ? 'translate(-50%, -50%) ' : '') + cs.transform, opacity: cs.opacity }
        : null
    for (const anim of animations) anim.cancel()
    dropSparkles()
    releaseOverlay()
    unpin()
    if (frozen) {
      sheet.style.transform = frozen.transform
      sheet.style.opacity = frozen.opacity
    } else {
      sheet.style.removeProperty('transform-origin')
    }
    sheet.style.removeProperty('animation')
    sheet.style.removeProperty('transition')
    sheet.style.removeProperty('visibility')
  }
}
