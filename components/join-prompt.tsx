'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { BottomSheet } from '@/components/ui/bottom-sheet'
import { Button } from '@/components/ui/button'
import { JOIN_EVENT } from '@/lib/saved'
import { safeNextPath } from '@/lib/safe-next'

/**
 * The join door, shown once when a signed-out visitor saves a second event
 * (lib/saved.ts dispatches JOIN_EVENT). The saves are already kept on this
 * device either way — joining is what carries them into an account.
 */
export function JoinPrompt() {
  const [open, setOpen] = useState(false)
  const [next, setNext] = useState('/')

  useEffect(() => {
    const onOpen = (e: Event) => {
      const detail = (e as CustomEvent<{ next?: string }>).detail
      setNext(safeNextPath(detail?.next ?? null, '/'))
      setOpen(true)
    }
    window.addEventListener(JOIN_EVENT, onOpen)
    return () => window.removeEventListener(JOIN_EVENT, onOpen)
  }, [])

  const q = next !== '/' ? `?next=${encodeURIComponent(next)}` : ''
  return (
    <BottomSheet
      open={open}
      onOpenChange={setOpen}
      title="Join free to save this"
      description="Your saves live on this device for now. Join free to keep them on every device — plus a reminder the day before."
      className="vp-ask-sheet"
    >
      <div className="flex flex-col gap-2">
        <Button asChild className="h-11 w-full">
          <Link href={`/signup${q}`} onClick={() => setOpen(false)}>Join free</Link>
        </Button>
        <Button asChild variant="outline" className="h-11 w-full">
          <Link href={`/login${q}`} onClick={() => setOpen(false)}>Sign in</Link>
        </Button>
        <button type="button" className="min-h-11 text-sm font-medium text-muted-foreground hover:text-foreground" onClick={() => setOpen(false)}>
          Not now
        </button>
      </div>
    </BottomSheet>
  )
}
