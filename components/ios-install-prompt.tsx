'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Share, X } from 'lucide-react'
import {
  IOS_INSTALL_DISMISSED_KEY,
  shouldShowIosInstallGuidance,
} from '@/lib/ios-install'

/**
 * iOS Add-to-Home-Screen guidance — BANNER VARIANT (Phase 1, Batch 3).
 *
 * The alternative presentation to the bottom sheet of PR 670, built so the
 * owner can pick between the two from rendered captures. Everything
 * except the presentation is shared with the sheet version: the same
 * gate (lib/ios-install.ts — iOS Safari only, not standalone, never
 * after dismissal), the same home-page-only placement, and the same
 * dismissal key, so a dismissal given to either variant is honoured
 * by both and the re-ask rule is unchanged: NEVER. Because this
 * component persists across client-side navigation, the render is
 * guarded by the route as well as by visibility, so the strip can
 * never follow a visitor off the home page.
 *
 * The presentation is the VerifyEmailBanner strip, in its exact visual
 * family: a full-width band (border-b, bg-primary/10, one message line,
 * the same round X dismissal at the right). Two placement facts shape
 * it. First, it is page content, not a modal: nothing is trapped,
 * stacked or overlaid, and there is no timed appearance — an in-flow
 * strip renders as soon as eligibility resolves, exactly as the verify
 * banner does, because a delayed strip would shove the page down
 * mid-read. Second, this component mounts in providers.tsx, OUTSIDE
 * the page: the fixed site header reserves its own space with an
 * in-page spacer, which cannot cover a providers-level strip, so the
 * strip offsets itself by the header's own token
 * (--vp-header-offset) and sits directly beneath the header instead of
 * underneath it. The row does not wrap: the message takes the row and
 * wraps internally, so the X stays on the message's row at phone
 * widths rather than dropping to a line of its own.
 *
 * Copy: the sheet's three steps are compressed into one line. The
 * third tap ("Add") is the confirmation button in iOS's own Add to
 * Home Screen dialog, which the second tap opens — no step is lost,
 * but the compression is part of the owner's pick (see BANNER-NOTE).
 */
export function IosInstallPrompt() {
  const pathname = usePathname()
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (pathname !== '/') { setVisible(false); return }
    let dismissedAt: string | null = null
    try { dismissedAt = localStorage.getItem(IOS_INSTALL_DISMISSED_KEY) } catch { dismissedAt = null }
    const nav = window.navigator as Navigator & { standalone?: boolean }
    setVisible(shouldShowIosInstallGuidance({
      userAgent: nav.userAgent,
      maxTouchPoints: nav.maxTouchPoints ?? 0,
      displayModeStandalone: window.matchMedia('(display-mode: standalone)').matches,
      navigatorStandalone: nav.standalone,
      dismissedAt,
    }))
  }, [pathname])

  function close() {
    try { localStorage.setItem(IOS_INSTALL_DISMISSED_KEY, new Date().toISOString()) } catch {}
    setVisible(false)
  }

  if (!visible || pathname !== '/') return null

  return (
    <div className="mt-[var(--vp-header-offset)] border-b border-border bg-primary/10 py-2 text-sm text-foreground">
      <div className="vp-wrap flex items-center justify-between gap-2 px-4 sm:px-6">
        <p className="flex min-w-0 flex-1 items-center gap-2">
          <Share className="h-4 w-4 shrink-0 text-primary" aria-hidden />
          <span>Keep VibePeep on your Home Screen — tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>.</span>
        </p>
        <div className="flex items-center gap-1">
          <button type="button" onClick={close} aria-label="Dismiss" className="inline-flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground hover:text-foreground">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  )
}
