'use client'

import { useEffect, type RefObject } from 'react'
import { isTextEntryField, obscuredBottomInset } from '@/lib/bottom-nav'

/**
 * A text-entry field has focus, so the software keyboard is (or is about to
 * be) the overlay in play. Narrower than a general focus check on purpose:
 * buttons, checkboxes and focus resting inside a sheet open no keyboard, and
 * the bottom-inset sync must keep working while a sheet is open.
 */
function keyboardLikely() {
  const el = document.activeElement
  if (!(el instanceof HTMLElement)) return false
  return isTextEntryField({
    tag: el.tagName,
    type: el instanceof HTMLInputElement ? el.type : undefined,
    isContentEditable: el.isContentEditable,
  })
}

/**
 * Chrome on iOS paints its expanded bottom toolbar over the page instead of
 * shrinking the viewport, which buried a fixed bottom bar's label row at
 * rest. Measure the covered strip and hand it to the CSS as --vp-bottom-inset
 * so the bar pads itself clear of the toolbar (see --vp-safe-bottom in
 * bottom-nav.css). Safari resizes the viewport rather than covering it, so
 * the inset stays 0 there.
 *
 * One publisher serves whichever fixed bottom bar the page carries — the
 * consumer bar or the promoter tab bar — and while that bar is not displayed
 * (desktop and tablet widths) the inset is held at 0.
 */
export function useBottomInsetPublisher(barRef: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const root = document.documentElement
    let last = -1
    let blurTimer = 0
    let blurredAt = 0
    let barShown = true
    const checkShown = () => {
      const bar = barRef.current
      barShown = !!bar && getComputedStyle(bar).display !== 'none'
    }
    const syncNow = () => {
      const vv = window.visualViewport
      const next = !barShown
        ? 0
        : obscuredBottomInset({
            innerHeight: window.innerHeight,
            vvHeight: vv ? vv.height : null,
            vvOffsetTop: vv ? vv.offsetTop : 0,
            vvScale: vv ? vv.scale : null,
            keyboardLikely: keyboardLikely(),
          })
      if (next === last) return
      last = next
      root.style.setProperty('--vp-bottom-inset', `${next}px`)
    }
    // While a keyboard is animating away after a blur, the visual viewport
    // is still keyboard-shaped; measuring then would clamp the bar to the
    // cap. Hold viewport-driven syncs until the close has had time to
    // finish, then measure once.
    const sync = () => {
      if (!keyboardLikely() && blurredAt && Date.now() - blurredAt < 500) return
      syncNow()
    }
    const onFocusIn = () => {
      blurredAt = 0
      window.clearTimeout(blurTimer)
      checkShown()
      syncNow()
    }
    const onFocusOut = () => {
      blurredAt = Date.now()
      window.clearTimeout(blurTimer)
      blurTimer = window.setTimeout(() => {
        blurredAt = 0
        syncNow()
      }, 350)
    }
    const onResize = () => {
      checkShown()
      sync()
    }
    checkShown()
    syncNow()
    const vv = window.visualViewport
    vv?.addEventListener('resize', sync)
    vv?.addEventListener('scroll', sync)
    window.addEventListener('resize', onResize)
    document.addEventListener('focusin', onFocusIn)
    document.addEventListener('focusout', onFocusOut)
    return () => {
      window.clearTimeout(blurTimer)
      vv?.removeEventListener('resize', sync)
      vv?.removeEventListener('scroll', sync)
      window.removeEventListener('resize', onResize)
      document.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut)
      root.style.removeProperty('--vp-bottom-inset')
    }
  }, [barRef])
}
