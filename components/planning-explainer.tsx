'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { Bookmark, Users, X } from 'lucide-react'
import { CalendarPlusIcon } from '@/components/calendar-plus-icon'
import { LEGACY_EXPLAINER_SEEN_KEY, SURFACE_LINES, explainerSeenKey, explainerShouldShow, type PlanningSurface } from '@/lib/planning-empty'

/**
 * The head of a planning surface's empty state (audit v3 N11).
 *
 * Every surface leads with its OWN line (SURFACE_LINES) — Saved,
 * Itinerary and Together no longer open with the identical shared
 * explainer, which never taught anyone the difference. The shared
 * "Three ways to keep a plan" picture is kept, but only for the FIRST
 * of the three surfaces a member ever sees empty: the first showing
 * spends it, for every surface, under a per-account key (the
 * codebase's `:user:<id>` localStorage pattern, lib/planning-empty) —
 * never a global flag another account on this device could inherit.
 * The pre-N11 global key (vp-planning-explainer-v1) is honoured only
 * for the guest bucket: it cannot be attributed to any one account,
 * so a signed-in account's showing is governed by its own v2 key
 * alone and one account's legacy spend never denies another's.
 *
 * The showing is spent only when the explainer actually becomes
 * visible on a genuinely empty, loaded surface: the parent passes
 * `ready` from its data hook (useSaved/useItinerary start as empty
 * arrays and populate on their first sync), and until `ready` is true
 * this component neither renders the explainer nor writes the seen
 * flag — a member WITH saves/stops never burns their one showing on
 * the initial not-yet-loaded flash. Together passes ready once its
 * plans fetch has resolved, the same pattern.
 */
export function PlanningExplainer({ surface, ready = true }: { surface: PlanningSurface; ready?: boolean }) {
  const { data, status } = useSession() || {}
  const userId = status === 'authenticated' ? (data?.user?.id ?? null) : null
  const [showExplainer, setShowExplainer] = useState(false)

  useEffect(() => {
    // Wait for the session to resolve: deciding under the guest scope
    // and then re-deciding as the account would either flash the
    // explainer at a member who already spent it or spend a guest's
    // showing on the account's key.
    if (status === 'loading') return
    try {
      const seenScoped = localStorage.getItem(explainerSeenKey(userId)) === 'seen'
      const seenLegacy = localStorage.getItem(LEGACY_EXPLAINER_SEEN_KEY) === 'seen'
      // Not ready (the surface's data has not loaded yet): render
      // nothing and spend nothing — the empty list may be a phantom.
      // The legacy flag applies only to the guest bucket (!userId).
      if (!explainerShouldShow(ready, seenScoped, seenLegacy, !userId)) { setShowExplainer(false); return }
      // The showing itself spends the once — not the dismissal — so
      // the next surface this member empties into shows its own line
      // only, whether or not they tap this one away.
      localStorage.setItem(explainerSeenKey(userId), 'seen')
      setShowExplainer(true)
    } catch { setShowExplainer(false) }
  }, [userId, status, ready])

  const dismiss = () => setShowExplainer(false)

  const rows = [
    { Icon: Bookmark, name: 'Saved', line: 'The keepers you like the look of. No date pressure — they wait here until you’re ready.', href: '/saved' },
    { Icon: CalendarPlusIcon, name: 'Itinerary', line: 'One day, stop by stop: times, travel and the order you’ll do them in.', href: '/itinerary' },
    { Icon: Users, name: 'Together', line: 'A shortlist you share with your people, so the group can vote.', href: '/together' },
  ]

  return (
    <div className="mt-[var(--vp-card-gap)]">
      <p className="font-display text-h3 font-semibold">{SURFACE_LINES[surface]}</p>
      {showExplainer && (
        <section aria-label="How Saved, Itinerary and Together fit together" className="mt-3 rounded-card border border-border bg-card p-card shadow-vp-sm">
          <div className="flex items-start justify-between gap-3">
            <h2 className="font-display text-h3">Three ways to keep a plan</h2>
            <button type="button" onClick={dismiss} aria-label="Dismiss this explainer" className="grid h-9 w-9 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-muted">
              <X className="h-4 w-4" aria-hidden />
            </button>
          </div>
          <ul className="mt-3 grid gap-3 sm:grid-cols-3">
            {rows.map(({ Icon, name, line, href }) => (
              <li key={name} className="flex gap-3">
                <Icon className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden />
                <p className="text-sm">
                  <Link href={href} className="inline-block py-1.5 font-semibold leading-7 hover:text-primary">{name}</Link>
                  <span className="mt-0.5 block text-muted-foreground">{line}</span>
                </p>
              </li>
            ))}
          </ul>
          <button type="button" onClick={dismiss} className="mt-4 text-sm font-semibold text-primary hover:underline">Got it</button>
        </section>
      )}
    </div>
  )
}
