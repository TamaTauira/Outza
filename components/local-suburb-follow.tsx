'use client'

import { useEffect, useState } from 'react'
import { Bell, Check } from 'lucide-react'
import { clearSuburbSeen, isFollowed, readSuburbFollows, toggleFollow, writeSuburbFollows } from '@/lib/local-follows'
import { cn } from '@/lib/utils'

/**
 * Follow a suburb for Local's "new near you" (R-51). Device-held, like
 * guest saves: the follow lives in this browser and the Local board shows
 * what has appeared in followed suburbs since the last visit. The caption
 * says so rather than implying an account sync that does not exist.
 */
export function LocalSuburbFollow({ city, suburb, className }: { city: string; suburb: string; className?: string }) {
  const [following, setFollowing] = useState<boolean | null>(null)

  useEffect(() => {
    setFollowing(isFollowed(readSuburbFollows(), city, suburb))
  }, [city, suburb])

  if (!suburb || following === null) return null

  const toggle = () => {
    const next = toggleFollow(readSuburbFollows(), city, suburb)
    writeSuburbFollows(next)
    const now = isFollowed(next, city, suburb)
    // Unfollowing drops the seen baseline too, so a later re-follow starts
    // honestly from that day instead of resurrecting stale "new" claims.
    if (!now) clearSuburbSeen(city, suburb)
    setFollowing(now)
  }

  return (
    <div className={className}>
      <button
        type="button"
        onClick={toggle}
        aria-pressed={following}
        className={cn(
          'inline-flex h-11 items-center gap-2 rounded-full px-4 text-sm font-semibold transition',
          following ? 'bg-primary/10 text-primary' : 'bg-muted text-foreground hover:bg-muted/70',
        )}
      >
        {following ? <Check className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
        {following ? `Following ${suburb}` : `Follow ${suburb}`}
      </button>
      <p className="mt-2 text-xs text-muted-foreground">New {suburb} listings show up under “New near you” on the Local board. Follows live on this device.</p>
    </div>
  )
}
