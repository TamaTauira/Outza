'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { Share } from 'lucide-react'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import {
  IOS_INSTALL_DISMISSED_KEY,
  shouldShowIosInstallGuidance,
} from '@/lib/ios-install'

/**
 * iOS Add-to-Home-Screen guidance (Phase 1, Batch 3).
 *
 * Same shell as the join door (components/join-prompt.tsx): the shared
 * BottomSheet, the vp-ask-sheet styling, a "Not now" dismissal. It is
 * the only install surface iOS gets — Safari has no install prompt, so
 * without this the iOS install funnel is zero.
 *
 * Placement: the home page only, opening once shortly after first
 * paint. Home is the first surface a first-time visitor lands on and
 * the page the installed app opens to (manifest start_url "/"), so the
 * guidance and the thing it installs are the same surface. It never
 * opens on any other route, and the gate itself (lib/ios-install.ts,
 * unit-tested incl. every negative case) restricts it to iOS Safari
 * visitors who are not already installed and have never dismissed it.
 *
 * Dismissal — sheet close, swipe away, or "Not now" — is persisted on
 * this device and is final: the re-ask rule is NEVER (see
 * lib/ios-install.ts for the reasoning). A fresh check runs on every
 * home mount, so a dismissal written by any close path is honoured
 * from the next visit on, and an already-installed launch (standalone)
 * can never see the sheet at all.
 */
export function IosInstallPrompt() {
  const pathname = usePathname()
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (pathname !== '/') return
    let dismissedAt: string | null = null
    try { dismissedAt = localStorage.getItem(IOS_INSTALL_DISMISSED_KEY) } catch { dismissedAt = null }
    const nav = window.navigator as Navigator & { standalone?: boolean }
    const eligible = shouldShowIosInstallGuidance({
      userAgent: nav.userAgent,
      maxTouchPoints: nav.maxTouchPoints ?? 0,
      displayModeStandalone: window.matchMedia('(display-mode: standalone)').matches,
      navigatorStandalone: nav.standalone,
      dismissedAt,
    })
    if (!eligible) return
    // A beat after first paint: the page the visitor came for renders
    // first, the guidance follows — never the other way round.
    const timer = window.setTimeout(() => setOpen(true), 1200)
    return () => window.clearTimeout(timer)
  }, [pathname])

  function close() {
    try { localStorage.setItem(IOS_INSTALL_DISMISSED_KEY, new Date().toISOString()) } catch {}
    setOpen(false)
  }

  return (
    <BottomSheet
      open={open}
      onOpenChange={(next) => { if (!next) close() }}
      title="Keep VibePeep on your Home Screen"
      description="No download, no app store. Add VibePeep to your Home Screen and it opens like an app, straight to what's on."
      className="vp-ask-sheet"
    >
      <ol className="flex flex-col gap-3 text-sm">
        <li className="flex items-center gap-3">
          <Share className="h-5 w-5 shrink-0 text-primary" aria-hidden />
          <span>Tap <strong>Share</strong> in Safari&rsquo;s toolbar.</span>
        </li>
        <li className="flex items-center gap-3">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center font-display font-bold text-primary" aria-hidden>2</span>
          <span>Tap <strong>Add to Home Screen</strong>.</span>
        </li>
        <li className="flex items-center gap-3">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center font-display font-bold text-primary" aria-hidden>3</span>
          <span>Tap <strong>Add</strong> — done.</span>
        </li>
      </ol>
      <button type="button" className="mt-4 min-h-11 w-full text-sm font-medium text-muted-foreground hover:text-foreground" onClick={close}>
        Not now
      </button>
    </BottomSheet>
  )
}
