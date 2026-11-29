'use client'

import type { MouseEvent, ReactNode } from 'react'
import { useRouter } from 'next/navigation'
import { returnToEvents, returnToPage } from '@/lib/scroll-memory'

/**
 * Back to the events list the reader came from, with its scroll position
 * and board state restored (E2E-36). returnToEvents does a real Back when
 * this tab came from a list; otherwise it opens the last list in-app —
 * never a full-page reload, which threw away every restored value.
 */
export function BackToEventsLink({ className, children }: { className?: string; children: ReactNode }) {
  const router = useRouter()
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    returnToEvents(router)
  }
  return <a href="/" onClick={onClick} className={className}>{children}</a>
}

/** Back to a specific list (Local, a venue, a city guide) at the scroll position the reader left. */
export function BackLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  const router = useRouter()
  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    returnToPage(router, href)
  }
  return <a href={href} onClick={onClick} className={className}>{children}</a>
}
