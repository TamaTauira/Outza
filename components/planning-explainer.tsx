'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Bookmark, Users, X } from 'lucide-react'
import { CalendarPlusIcon } from '@/components/calendar-plus-icon'

const SEEN_KEY = 'vp-planning-explainer-v1'

/**
 * One short picture of how the three planning drawers fit together
 * (B10 / R-52), shown once at the first encounter with any of them and
 * never again after dismissal. Saved is the collection, the Itinerary
 * is the plan, Together is the group version — the distinction is the
 * product rule, so the copy keeps the three firmly apart.
 */
export function PlanningExplainer() {
  const [show, setShow] = useState(false)

  useEffect(() => {
    try { setShow(localStorage.getItem(SEEN_KEY) !== 'seen') } catch { setShow(false) }
  }, [])

  if (!show) return null

  const dismiss = () => {
    try { localStorage.setItem(SEEN_KEY, 'seen') } catch {}
    setShow(false)
  }

  const rows = [
    { Icon: Bookmark, name: 'Saved', line: 'The keepers you like the look of. No date pressure — they wait here until you’re ready.', href: '/saved' },
    { Icon: CalendarPlusIcon, name: 'Itinerary', line: 'One day, stop by stop: times, travel and the order you’ll do them in.', href: '/itinerary' },
    { Icon: Users, name: 'Together', line: 'A shortlist you share with your people, so the group can vote.', href: '/together' },
  ]

  return (
    <section aria-label="How Saved, Itinerary and Together fit together" className="mt-[var(--vp-card-gap)] rounded-card border border-border bg-card p-card shadow-vp-sm">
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
  )
}
