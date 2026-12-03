'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { Car, Compass, ExternalLink, MapPin, Store, Utensils, Wine } from 'lucide-react'
import { kindLabel } from '@/lib/local-ads-shared'

type Ad = { id: string; kind: string; businessName: string; blurb: string; address: string | null; host: string; mine: boolean }
const ICONS: Record<string, typeof Store> = { DINING: Utensils, BAR: Wine, PARKING: Car, EXPERIENCE: Compass, SERVICE: Store }

/**
 * Paid local recommendations ("Local recommendation" slots) shown on a
 * consumer event page. H4 (Ruthless Audit v3): the advertiser pitch that
 * used to sit here — the "Put your venue here · $59" buy button, the
 * purchase form and the empty-state pitch — is removed from consumer
 * event pages. Promoter doors live on /promoters (linked from the
 * sponsored line below) and the footer; this surface only displays
 * recommendations that are already live.
 */
export function LocalRecommendations({ eventId, venue }: { eventId: string; eventTitle?: string; venue: string }) {
  const { data: session } = useSession() || {}
  const role = (session?.user as { role?: string } | undefined)?.role
  const promoter = role === 'PROMOTER' || role === 'ADMIN'
  const [ads, setAds] = useState<Ad[]>([])
  const [youHaveOne, setYouHaveOne] = useState(false)
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(() => {
    fetch(`/api/local-ads?eventId=${encodeURIComponent(eventId)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => { setAds(d.ads ?? []); setYouHaveOne(!!d.youHaveOne) })
      .catch((e) => console.error('Failed to load local recommendations:', e))
      .finally(() => setLoaded(true))
  }, [eventId])

  useEffect(() => {
    load()
    const p = new URLSearchParams(window.location.search).get('ad')
    if (p === 'paid') toast.success('Payment received — your recommendation is live beneath this event.')
    if (p === 'cancelled') toast('Checkout cancelled — nothing was charged')
  }, [load])

  if (!loaded || ads.length === 0) return null

  return (
    <section className="mt-8" aria-labelledby="local-recs">
      <div className="mb-5">
        <h2 id="local-recs" className="font-display text-xl font-bold">Make a night of it</h2>
        <p className="text-sm text-muted-foreground">Dinner, drinks, parking and more near {venue}.</p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {ads.map((a) => {
          const Icon = ICONS[a.kind] ?? Store
          return (
            <a key={a.id} href={`/api/local-ads/${a.id}/go`} target="_blank" rel="sponsored noopener noreferrer" className="group rounded-xl bg-card border border-border p-5 shadow-sm hover:shadow-md transition-shadow flex flex-col">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/15 text-primary px-2.5 py-1 text-xs font-semibold"><Icon className="w-3.5 h-3.5" />Recommended · {kindLabel(a.kind)}</span>
                <span className="text-xs uppercase tracking-wide text-muted-foreground">{a.mine ? 'Your ad' : 'Sponsored'}</span>
              </div>
              <p className="mt-3 font-semibold text-foreground group-hover:text-primary transition-colors">{a.businessName}</p>
              <p className="mt-1 text-sm text-muted-foreground flex-1">{a.blurb}</p>
              {a.address && <p className="mt-3 text-xs text-muted-foreground flex items-start gap-1"><MapPin className="w-3.5 h-3.5 shrink-0 mt-px" />{a.address}</p>}
              <p className="mt-3 text-sm font-medium text-primary inline-flex items-center gap-1">Visit {a.host || 'website'} <ExternalLink className="w-3.5 h-3.5" /></p>
            </a>
          )
        })}
      </div>

      {!promoter && (
        <p className="mt-3 text-xs text-muted-foreground">Sponsored by locals nearby. <Link href="/promoters#local" className="underline">Advertise your business</Link></p>
      )}
      {promoter && youHaveOne && <p className="mt-3 text-xs text-muted-foreground">Your ad’s live here. Tweak it in your promoter dashboard.</p>}
    </section>
  )
}
