'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

/**
 * /ask is a real route (R-50): Ask itself lives in the sheet the bottom
 * nav owns, and the nav only mounts with the Explore tree — so the open
 * intent cannot be dispatched from this page (it unmounts the moment
 * the navigation commits, and an event with no listener is dropped).
 * Instead the intent rides across in sessionStorage, and the BottomNav
 * checks for it on mount: /ask sets the flag, lands on Explore, and
 * the sheet opens there. A ?q= rides along as the question.
 */
export default function AskPage() {
  const router = useRouter()

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('q')?.trim() ?? ''
    try { window.sessionStorage.setItem('vp-ask-open', JSON.stringify({ q, t: Date.now() })) } catch { /* private mode: the fallback link below still works */ }
    router.replace('/')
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
