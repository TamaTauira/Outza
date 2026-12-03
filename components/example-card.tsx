'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useSession } from 'next-auth/react'
import { X } from 'lucide-react'
import { exampleCardVisible, exampleDismissedKey, type PlanningSurface } from '@/lib/planning-empty'

/**
 * The one example card per planning surface (audit v3 N12). Example
 * content used to fill a new member's Saved, Itinerary and Together
 * pages; now it collapses into this single card, honestly labelled as
 * an example. It renders only while the surface holds no real item of
 * the member's own — the parent passes `hasRealItem` from the real
 * data (saves / stops / plans), so the first real item removes the
 * card permanently with no flag involved — and tapping to clear
 * dismisses it, persisted per account and per surface under the
 * codebase's `:user:<id>` localStorage pattern (lib/planning-empty).
 */
export function ExampleCard({ surface, hasRealItem, invite, label, children }: {
  surface: PlanningSurface
  hasRealItem: boolean
  /** The card's invitation line; tapping it clears the card. */
  invite: string
  /** Accessible name for the card, e.g. "Example collections". */
  label: string
  children: ReactNode
}) {
  const { data, status } = useSession() || {}
  const userId = status === 'authenticated' ? (data?.user?.id ?? null) : null
  // Hidden until the dismissal check for this account has run, so a
  // member who already cleared the example never sees it flash back.
  const [dismissed, setDismissed] = useState(true)

  useEffect(() => {
    if (status === 'loading') return
    try { setDismissed(localStorage.getItem(exampleDismissedKey(userId, surface)) === 'dismissed') } catch { setDismissed(false) }
  }, [userId, surface, status])

  if (!exampleCardVisible(hasRealItem, dismissed)) return null

  const clear = () => {
    try { localStorage.setItem(exampleDismissedKey(userId, surface), 'dismissed') } catch {}
    setDismissed(true)
  }

  return (
    <section aria-label={label} className="mt-hero rounded-card border border-dashed border-border bg-card p-card shadow-vp-sm">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="vp-eyebrow text-muted-foreground">Example</p>
          <button type="button" onClick={clear} className="mt-1 text-left font-display text-h3 font-semibold hover:text-primary">
            {invite}
          </button>
        </div>
        <button type="button" onClick={clear} aria-label="Clear the example" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted">
          <X className="h-4 w-4" aria-hidden />
        </button>
      </div>
      <div className="mt-3">{children}</div>
    </section>
  )
}
