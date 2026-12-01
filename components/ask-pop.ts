import { BRAND_ORANGE, BRAND_PINK } from '@/lib/brand'

/**
 * Ask pop-out, Option 3 (owner pick, 2026-12-01): the Ask panel springs
 * out of the Ask button itself — a spring pop whose transform-origin sits
 * on the button, a slight tilt (-3.2deg) that settles flat, and a burst of
 * brand sparkles from the button, fanned into the screen (down from the
 * desktop header button, up from the phone's bottom-nav button).
 *
 * The curves are the staged design's, sampled into WAAPI keyframes:
 * scale 0.05 -> 1 on easeOutBack(1.7), tilt on easeOutCubic, opacity
 * ramped over the first ~40%. Sparkles are decorative: under
 * prefers-reduced-motion the whole treatment collapses to a plain fade.
 *
 * The sheet's own CSS entrance (tailwindcss-animate slide/fade) is
 * suppressed inline for the lifetime of the open, so the pop owns the
 * entrance; the exit animation is untouched. On desktop the sheet is
 * centred by a translate(-50%, -50%), which would fight a scale about
 * the button, so for the length of the pop the sheet is pinned to its
 * measured visual box (the staging's trick) and unpinned as it settles —
 * the stylesheet centring then resumes with no visible step.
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

const isVisible = (el: HTMLElement | null): el is HTMLElement => {
  if (!el) return false
  const r = el.getBoundingClientRect()
  if (r.width <= 0 || r.height <= 0) return false
  const s = window.getComputedStyle(el)
  return s.display !== 'none' && s.visibility !== 'hidden'
}

/** The Ask control that opened the sheet: header button on desktop, the
 *  bottom-nav button on phones. Whichever one is actually on screen. */
function findAskTrigger(): HTMLElement | null {
  const headerBtn = document.querySelector<HTMLElement>(
    'header.vp-site-header button[aria-label="Ask: search in your own words"]',
  )
  if (isVisible(headerBtn)) return headerBtn
  const navBtn = document.querySelector<HTMLElement>('.vp-ask')
  if (isVisible(navBtn)) return navBtn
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
  let pollTimer = 0
  let settleTimer = 0
  const animations: Animation[] = []
  let sparkleLayer: HTMLDivElement | null = null
  let pinned = false

  // The pop owns the entrance: silence the sheet's CSS animation and
  // transition, and hold it invisible until the pop starts, so it never
  // flashes up in its resting place first.
  sheet.style.setProperty('animation', 'none', 'important')
  sheet.style.setProperty('transition', 'none', 'important')
  sheet.style.opacity = '0'

  const clearInline = () => {
    sheet.style.removeProperty('animation')
    sheet.style.removeProperty('transition')
    sheet.style.removeProperty('opacity')
    sheet.style.removeProperty('transform-origin')
    if (pinned) {
      for (const prop of PIN_PROPS) sheet.style.removeProperty(prop)
      pinned = false
    }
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
    layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:100'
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

  const start = () => {
    if (cancelled) return
    const trigger = findAskTrigger()
    const F = rectOf(sheet)
    const anchor = trigger
      ? rectOf(trigger)
      : { cx: F.x + F.w / 2, cy: F.y }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (reduced || typeof sheet.animate !== 'function') {
      // Reduced motion (or no WAAPI): a plain fade, nothing else.
      sheet.style.opacity = ''
      if (reduced && typeof sheet.animate === 'function') {
        const fade = sheet.animate([{ opacity: '0' }, { opacity: '1' }], {
          duration: 180,
          easing: 'ease-out',
          fill: 'both',
        })
        animations.push(fade)
        fade.onfinish = () => fade.cancel()
      }
      return
    }

    const centred = window.matchMedia('(min-width: 1024px) and (pointer: fine)').matches
    if (centred) {
      // Pin the layout box onto the visual box so the pop's transform
      // composes from the true final geometry instead of fighting the
      // centring translate. Released again as the pop settles.
      sheet.style.setProperty('left', `${F.x}px`, 'important')
      sheet.style.setProperty('top', `${F.y}px`, 'important')
      sheet.style.setProperty('right', 'auto', 'important')
      sheet.style.setProperty('bottom', 'auto', 'important')
      sheet.style.setProperty('margin', '0', 'important')
      sheet.style.setProperty('transform', 'none', 'important')
      pinned = true
    }
    sheet.style.setProperty('transform-origin', `${anchor.cx - F.x}px ${anchor.cy - F.y}px`)

    const frames: Keyframe[] = []
    for (let s = 0; s <= PANEL_STEPS; s++) {
      const t = s / PANEL_STEPS
      const scale = lerp(0.05, 1, easeOutBack(t, 1.7))
      const rot = lerp(-3.2, 0, easeOutCubic(t))
      frames.push({
        offset: t,
        transform: `scale(${scale}) rotate(${rot}deg)`,
        opacity: String(clamp(t * 2.6, 0, 1)),
      })
    }
    sheet.style.opacity = ''
    const pop = sheet.animate(frames, { duration: POP_MS, easing: 'linear', fill: 'both' })
    animations.push(pop)
    pop.onfinish = () => {
      // Settle: hand the sheet back to its stylesheet geometry. The
      // entrance suppression stays until close so the CSS entrance
      // animation cannot replay underneath.
      pop.cancel()
      sheet.style.removeProperty('transform-origin')
      if (pinned) {
        for (const prop of PIN_PROPS) sheet.style.removeProperty(prop)
        pinned = false
      }
    }

    if (trigger) burstSparkles(anchor, anchor.cy <= window.innerHeight / 2)
  }

  // Wait until the search bar has mounted (its height is the sheet's
  // resting height) before measuring, but never wait long: a slow chunk
  // still gets its pop, measured on whatever is on screen by then.
  let tries = 0
  const awaitContent = () => {
    if (cancelled) return
    if (document.getElementById('ask-search') || tries++ >= 30) {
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
    for (const anim of animations) anim.cancel()
    dropSparkles()
    clearInline()
  }
}
