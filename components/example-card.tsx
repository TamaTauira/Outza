'use client'

import { useEffect, useState, type ReactNode } from 'react'
import { useSession } from 'next-auth/react'
import { X } from 'lucide-react'
import { exampleCardVisible, exampleDismissedKey, exampleHasRealKey, type PlanningSurface } from '@/lib/planning-empty'

function useExampleUserId() {
  const { data, status } = useSession() || {}
  const userId = status === 'authenticated' ? (data?.user?.id ?? null) : null
  return { userId, status }
}

/**
 * Set the per-account, per-surface "has had a real item" latch the
 * first time real data is observed for this account + surface. Once
 * set, the example card never returns on that surface — even when the
 * surface empties again.
 */
function useSetExampleLatch(surface: PlanningSurface, hasRealItem: boolean) {
  const { userId, status } = useExampleUserId()
  useEffect(() => {
    if (status === 'loading' || !hasRealItem) return
    try { localStorage.setItem(exampleHasRealKey(userId, surface), 'seen') } catch {}
  }, [userId, surface, status, hasRealItem])
}

/**
 * Latch observer for surfaces whose example card renders only inside
 * an empty branch (Itinerary, Together) — there the card itself can
 * never observe `hasRealItem` becoming true. Parents render this at
 * page level, fed by the real data BEFORE branch gating, so the latch
 * is set the moment a first real stop/plan exists; Saved renders it
 * from the board's real save list for the same reason.
 */
export function ExampleCardLatch({ surface, hasRealItem }: { surface: PlanningSurface; hasRealItem: boolean }) {
  useSetExampleLatch(surface, hasRealItem)
  return null
}

/**
 * The one example card per planning surface (audit v3 N12). Example
 * content used to fill a new member's Saved, Itinerary and Together
 * pages; now it collapses into this single card, honestly labelled as
 * an example. It renders only while the surface holds no real item of
 * the member's own AND has never held one: the parent passes
 * `hasRealItem` from the real data (saves / stops / plans), the first
 * real item sets the persisted latch (exampleHasRealKey, per account
 * and per surface), and emptying the surface again never brings the
 * card back. Tapping to clear dismisses it, persisted per account and
 * per surface under the codebase's `:user:<id>` localStorage pattern
 * (lib/planning-empty).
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
  const { userId, status } = useExampleUserId()
  useSetExampleLatch(surface, hasRealItem)
  // Hidden until the dismissal check for this account has run, so a
  // member who already cleared the example never sees it flash back.
  const [dismissed, setDismissed] = useState(true)
  // Same starts-hidden pattern for the latch: until the latch check
  // for the resolved account has run, assume a real item was seen, so
  // a member who once had one never sees the example flash back.
  const [hasHadRealItem, setHasHadRealItem] = useState(true)

  useEffect(() => {
    if (status === 'loading') return
    try { setDismissed(localStorage.getItem(exampleDismissedKey(userId, surface)) === 'dismissed') } catch { setDismissed(false) }
    try { setHasHadRealItem(hasRealItem || localStorage.getItem(exampleHasRealKey(userId, surface)) === 'seen') } catch { setHasHadRealItem(hasRealItem) }
  }, [userId, surface, status, hasRealItem])

  if (!exampleCardVisible(hasRealItem, dismissed, hasHadRealItem)) return null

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
