'use client'

import { useEffect, useRef, useState } from 'react'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { boardCityForPlace } from '@/lib/cities'
import { listenForOneReconnect } from '@/lib/client-fetch'

type FollowedVenue = { venueKey: string; venueName: string; city: string | null }

/**
 * The venues this account follows (PRO-18). Follows could be made from
 * event pages but were listed only inside the account page's Following
 * card — which promoter accounts never see, as that page hides the card
 * for them. They belong with the rest of a person's keepers, here on
 * /saved, next to Collections. Renders nothing for guests, while
 * loading, or when no venue is followed.
 */
export function FollowedVenues() {
  const { data, status } = useSession()
  const userId = status === 'authenticated' ? (data?.user?.id ?? null) : null
  // The list is tagged with the account it was loaded for, and only
  // ever rendered for that account: an account change cannot paint
  // the previous person's venues for even one frame.
  const [owned, setOwned] = useState<{ userId: string; venues: FollowedVenue[] } | null>(null)
  const missed = useRef(false)
  const venues = owned && userId && owned.userId === userId ? owned.venues : null

  useEffect(() => {
    // Keyed on the account, not just the signed-in state: if the person
    // changes while this stays mounted, the new account's venues are
    // fetched (the render guard above hides the old account's list in
    // the meantime), and the retry flag starts fresh for them.
    missed.current = false
    if (!userId) return
    let cancel = false
    const load = async () => {
      try {
        const r = await fetch('/api/me/follows')
        const d = await r.json().catch(() => null)
        if (cancel) return
        if (!r.ok || !Array.isArray(d?.venues)) throw new Error('follows unavailable')
        missed.current = false
        setOwned({ userId, venues: d.venues as FollowedVenue[] })
      } catch {
        // A failed load keeps whatever is already shown and retries
        // once on reconnect, rather than presenting as "no follows".
        if (!cancel) missed.current = true
      }
    }
    void load()
    const stop = listenForOneReconnect(() => {
      void load()
    }, () => missed.current)
    return () => {
      cancel = true
      stop()
    }
  }, [userId])

  if (!venues || venues.length === 0) return null

  const unfollow = async (venue: FollowedVenue) => {
    const res = await fetch('/api/me/follows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'venue', value: venue.venueName, city: venue.city, follow: false }),
    }).catch(() => null)
    if (res?.ok) setOwned((cur) => (cur && userId && cur.userId === userId ? { ...cur, venues: cur.venues.filter((item) => item.venueKey !== venue.venueKey) } : cur))
    else toast.error('Could not unfollow that')
  }

  return (
    <section className="mt-section" aria-labelledby="followed-venues-title">
      <h2 id="followed-venues-title" className="font-display text-h3">Venues you follow</h2>
      <p className="mt-1 text-sm text-muted-foreground">The places you asked us to keep an eye on.</p>
      <ul className="mt-4 space-y-2">
        {venues.map((venue) => {
          // A follow's stored city can be an ingest-only place (a
          // Newcastle venue files to the Sydney board); the board only
          // honours catalogue names, so map it to its board first.
          const board = boardCityForPlace(venue.city)
          const href = board ? `/?city=${encodeURIComponent(board)}&q=${encodeURIComponent(venue.venueName)}` : `/?q=${encodeURIComponent(venue.venueName)}`
          return (
            <li key={venue.venueKey} className="flex items-center justify-between gap-3 rounded-card border border-border bg-card px-4 py-3 text-sm">
              {/* A plain anchor, not a client Link: the board ingests
                  ?city=/?q= on document load, and an in-app navigation
                  that restores the board does not re-run that ingestion —
                  the venue search would silently never apply. */}
              <a href={href} className="min-w-0 hover:text-primary">
                <span className="block truncate font-medium">{venue.venueName}</span>
                {venue.city && <span className="block text-muted-foreground">{venue.city}</span>}
              </a>
              <button type="button" onClick={() => { void unfollow(venue) }} className="shrink-0 rounded-full border border-border px-3 py-1 text-sm hover:bg-muted">Unfollow</button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
