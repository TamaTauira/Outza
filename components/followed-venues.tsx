'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'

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
  const { status } = useSession()
  const [venues, setVenues] = useState<FollowedVenue[] | null>(null)

  useEffect(() => {
    if (status !== 'authenticated') {
      setVenues(null)
      return
    }
    let cancel = false
    fetch('/api/me/follows')
      .then((r) => r.json())
      .then((d) => {
        if (!cancel) setVenues(Array.isArray(d?.venues) ? d.venues : [])
      })
      .catch(() => {
        if (!cancel) setVenues([])
      })
    return () => {
      cancel = true
    }
  }, [status])

  if (!venues || venues.length === 0) return null

  const unfollow = async (venue: FollowedVenue) => {
    const res = await fetch('/api/me/follows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'venue', value: venue.venueName, city: venue.city, follow: false }),
    }).catch(() => null)
    if (res?.ok) setVenues((list) => (list ?? []).filter((item) => item.venueKey !== venue.venueKey))
    else toast.error('Could not unfollow that')
  }

  return (
    <section className="mt-section" aria-labelledby="followed-venues-title">
      <h2 id="followed-venues-title" className="font-display text-h3">Venues you follow</h2>
      <p className="mt-1 text-sm text-muted-foreground">The places you asked us to keep an eye on.</p>
      <ul className="mt-4 space-y-2">
        {venues.map((venue) => (
          <li key={venue.venueKey} className="flex items-center justify-between gap-3 rounded-card border border-border bg-card px-4 py-3 text-sm">
            <Link
              href={venue.city ? `/?city=${encodeURIComponent(venue.city)}&q=${encodeURIComponent(venue.venueName)}` : `/?q=${encodeURIComponent(venue.venueName)}`}
              className="min-w-0 hover:text-primary"
            >
              <span className="block truncate font-medium">{venue.venueName}</span>
              {venue.city && <span className="block text-muted-foreground">{venue.city}</span>}
            </Link>
            <button type="button" onClick={() => { void unfollow(venue) }} className="shrink-0 rounded-full border border-border px-3 py-1 text-sm hover:bg-muted">Unfollow</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
