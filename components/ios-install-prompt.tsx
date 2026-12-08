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
 * by both and the re-ask rule is unchanged: NEVER.
 *
 * The presentation is the VerifyEmailBanner strip, in its exact visual
 * family: an in-flow full-width band at the top of the page (this
 * component mounts in providers.tsx where that banner also lives),
 * border-b, bg-primary/10, one message line, and the same round X
 * dismissal at the right. It is page content, not a modal: nothing is
 * trapped, stacked or overlaid, and there is no timed appearance — an
 * in-flow strip renders as soon as eligibility resolves, exactly as
 * the verify banner does, because a delayed strip would shove the
 * page down mid-read.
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
    if (pathname !== '/') return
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

  if (!visible) return null

  return (
    <div className="border-b border-border bg-primary/10 py-2 text-sm text-foreground">
      <div className="vp-wrap flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6">
        <p className="flex items-center gap-2">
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
