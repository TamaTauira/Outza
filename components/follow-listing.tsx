'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { Check, Plus } from 'lucide-react'
import { Chip } from '@/components/ui/chip'
import { cn } from '@/lib/utils'
import { venueKey } from '@/lib/together'
import { looksLikeStreetAddress } from '@/lib/place'

/** Follow an interest tag (stored with account categories) or a venue. Signed-in only. */
export function FollowListing({ category, venueName, city, className }: { category?: string | null; venueName?: string | null; city?: string | null; className?: string }) {
  const { data: session, status } = useSession() || {}
  const router = useRouter()
  const [tags, setTags] = useState<string[]>([])
  const [venues, setVenues] = useState<string[]>([])
  const [emailOptIn, setEmailOptIn] = useState(false)
  const [loaded, setLoaded] = useState(false)
  // H4 (Ruthless Audit v3): some listings carry a street address in the
  // venue-name field ("3/323 Darling St"). Following a street address is
  // meaningless, so the venue chip is suppressed for those; the category
  // chip ("Follow Arts & Culture") is unaffected.
  const followableVenue = venueName && !looksLikeStreetAddress(venueName) ? venueName : null
  const key = followableVenue ? venueKey(followableVenue, city) : ''

  useEffect(() => {
    if (status !== 'authenticated') return
    // Re-arm the gate on every (re)fetch — e.g. after a sign-out/sign-in as a
    // different account — so a previous account's state never renders (PRO-19).
    setLoaded(false)
    let cancel = false
    fetch('/api/me/follows').then((r) => r.json()).then((d) => {
      if (cancel) return
      setTags(d?.tags ?? [])
      setVenues((d?.venues ?? []).map((v: { venueKey: string }) => v.venueKey))
      setEmailOptIn(d?.emailOptIn === true)
    }).catch(() => {}).finally(() => { if (!cancel) setLoaded(true) })
    return () => { cancel = true }
  }, [status])

  const goLogin = () => router.push(`/login?next=${encodeURIComponent(window.location.pathname)}`)

  const toggle = async (kind: 'tag' | 'venue', value: string, on: boolean) => {
    if (!session?.user) { goLogin(); return }
    const res = await fetch('/api/me/follows', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, value, city, follow: !on }),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(data?.error ?? 'Could not update that'); return }
    if (kind === 'tag') setTags(data.tags ?? [])
    else setVenues((list) => on ? list.filter((item) => item !== key) : [...list, key])
    toast.success(on ? 'Unfollowed' : `Following — new dates now feed your home page${emailOptIn ? ' and your digest' : ''}.`)
  }

  // Until the follows fetch lands the chips would render "+ Follow" and then
  // flip to "Following" (PRO-19). Hold them, the same way the session-loading
  // state above already holds them, until the real state is known.
  if (status === 'loading' || (status === 'authenticated' && !loaded) || (!category && !followableVenue)) return null
  const tagOn = !!category && tags.includes(category)
  const venueOn = !!key && venues.includes(key)

  return (
    <div className={cn('flex flex-wrap gap-2', className)}>
      {category && (
        <Chip pressed={tagOn} onClick={() => toggle('tag', category, tagOn)}>
          {tagOn ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
          {tagOn ? `Following ${category}` : `Follow ${category} — get new dates first`}
        </Chip>
      )}
      {followableVenue && (
        <Chip pressed={venueOn} onClick={() => toggle('venue', followableVenue, venueOn)}>
          {venueOn ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
          {venueOn ? `Following ${followableVenue}` : `Follow ${followableVenue} — get new dates first`}
        </Chip>
      )}
    </div>
  )
}
