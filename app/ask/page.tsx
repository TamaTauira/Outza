'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

/**
 * /ask is a real route (R-50): Ask itself lives in the sheet the bottom
 * nav owns, so this page lands on Explore and opens the sheet there —
 * a shared or bookmarked /ask link reaches the feature, not the 404.
 * A ?q= rides along as the question. The dispatch retries briefly,
 * the way the sheet's own focus effect polls for its input, because
 * the nav's listener mounts with the page chrome.
 */
export default function AskPage() {
  const router = useRouter()

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q')?.trim() ?? ''
    router.replace('/')
    let stopped = false
    let tries = 0
    const tick = () => {
      if (stopped) return
      // The nav is mounted once Explore's chrome paints; dispatching
      // before then would be lost, so wait for the Ask button to exist.
      if (document.querySelector('nav.vp-bottom-nav') || tries > 40) {
        window.dispatchEvent(new CustomEvent('vp-open-ask', { detail: q ? { q } : {} }))
        return
      }
      tries += 1
      window.setTimeout(tick, 50)
    }
    const start = window.setTimeout(tick, 60)
    return () => { stopped = true; window.clearTimeout(start) }
  }, [router])

  return (
    <main className="vp-wrap vp-page-top px-4 pb-16 text-center sm:px-6">
      <h1 className="font-display text-h1">Opening Ask…</h1>
      <p className="mt-2 text-muted-foreground">
        If it doesn’t open, <Link href="/" className="font-semibold text-primary underline underline-offset-2">head to Explore</Link> and tap Ask.
      </p>
    </main>
  )
}
