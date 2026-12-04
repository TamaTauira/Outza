'use client'

import { useState } from 'react'
import dynamic from 'next/dynamic'
import Image from 'next/image'
import { Accessibility, Baby, Bus, Building2, ExternalLink, Map as MapIcon } from 'lucide-react'
import { toast } from 'sonner'
import { CITY_TRANSIT } from '@/lib/city-transit'
import { descriptionFact } from '@/lib/description-text'
import { cityCentreDistanceKm, formatDistanceKm, placeLine } from '@/lib/place'
import { cityDef, displaySuburb } from '@/lib/cities'
import { cn } from '@/lib/utils'
const VenueMap = dynamic(() => import('@/components/venue-map').then((mod) => mod.VenueMap), { ssr: false })

export const TRANSIT = CITY_TRANSIT

/** Section facts come from the record's own fields; where a field is empty,
 * descriptionFact may quote a sentence of the description that itself states
 * the fact — never prose that merely mentions the topic. */

/** Shared hero frame for a real photo: short enough to avoid a giant letterboxed banner. */
export const HERO_FRAME = 'relative h-52 sm:h-60 overflow-hidden bg-muted'

/** Holding-image frame. 16:9 on a phone, 3:1 from 640px, matching the hero files. */
export const HERO_HOLD = 'relative aspect-[16/9] overflow-hidden bg-[var(--vp-banner)] sm:aspect-[3/1]'

/** Hero image plus thumbnails for any extra artwork the source supplied. */
export function EventGallery({ event, children }: { event: any; children: React.ReactNode }) {
  const extras: string[] = event?.galleryUrls ?? []
  const [sel, setSel] = useState(-1)
  if (!extras.length) return <>{children}</>
  return (
    <div>
      {sel < 0 ? children : (
        <div className={cn(HERO_FRAME, 'rounded-xl border border-border')}>
          <Image src={extras[sel]} alt={`${event.title} — image ${sel + 2}`} fill unoptimized className="object-contain" onError={() => setSel(-1)} />
        </div>
      )}
      <div className="flex gap-2 pt-2 overflow-x-auto" aria-label="Image gallery">
        <button onClick={() => setSel(-1)} className={cn('shrink-0 h-12 px-3 rounded-md text-xs font-semibold border', sel < 0 ? 'border-primary text-primary' : 'border-border')}>Main</button>
        {extras.map((u, i) => (
          <button key={u} onClick={() => setSel(i)} aria-label={`Show image ${i + 2}`} className={cn('relative shrink-0 w-20 h-12 rounded-md overflow-hidden border-2 bg-muted', sel === i ? 'border-primary' : 'border-transparent')}>
            <Image src={u} alt="" fill unoptimized className="object-cover" />
          </button>
        ))}
      </div>
    </div>
  )
}

/** Copies or shares the listing, and counts the share. Click handler only — never during render. */
export async function shareEvent(event: { id: string; title: string }, surface?: string) {
  const url = window.location.href
  fetch(`/api/events/${event.id}/signal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'SHARE', ...(surface ? { surface } : {}) }), keepalive: true }).catch((err) => console.error('Share count failed:', err))
  try {
    if (navigator.share) await navigator.share({ title: event.title, url })
    else { await navigator.clipboard.writeText(url); toast.success('Link copied. Go on, send it.') }
  } catch (err: any) { if (err?.name !== 'AbortError') console.error('Share failed:', err) }
}

function Info({ icon: Icon, title, children }: { icon: typeof Bus; title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-muted/50 px-3 py-2.5">
      <h3 className="text-sm font-semibold mb-1 flex items-center gap-1.5"><Icon className="w-3.5 h-3.5 text-primary" />{title}</h3>
      <div className="text-sm text-muted-foreground space-y-1">{children}</div>
    </div>
  )
}

/** Map, getting there, organiser, accessibility and age. Sections with nothing to say render nothing. */
export function EventExtras({ event }: { event: any }) {
  const place = placeLine(event)
  const precise = event.latitude != null && event.longitude != null && event.source !== 'promoter'
  const dest = precise ? `${event.latitude},${event.longitude}` : place
  const dir = (mode: string) => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}&travelmode=${mode}`
  const transit = TRANSIT[event.city]
  const age = event.ageRestriction || descriptionFact(event.description, 'age')
  const acc = event.accessibilityInfo || descriptionFact(event.description, 'accessibility')
  const travel = event.transportInfo || descriptionFact(event.description, 'transport')
  const organiserName = event.organiserName || null
  const organiserUrl = event.organiserUrl && event.organiserUrl !== event.ticketUrl ? event.organiserUrl : null
  const showMap = !!(place || precise)
  const showTravel = !!dest
  const showOrganiser = !!(organiserName || organiserUrl)
  const notes = [acc, age].filter(Boolean).length
  if (!showMap && !showTravel && !showOrganiser && !acc && !age) return null

  return (
    <div className="space-y-4">
      {showMap && (
        <section data-print-hide>
          <h2 className="font-display font-semibold text-base mb-2 flex items-center gap-1.5"><MapIcon className="w-4 h-4 text-primary" />Where to rock up</h2>
          <div className="relative h-40 sm:h-48 rounded-lg overflow-hidden bg-muted border border-border">
            <VenueMap lat={precise ? event.latitude : null} lng={precise ? event.longitude : null} query={place} city={event.city} letter={event.category?.[0] ?? 'E'} label={event.venueName || event.title} />
          </div>
          {/* H4 (Ruthless Audit v3): below the map, suburb + distance only
              — the full address lives once, in the details card. Distance
              is from the city centre (the cityDef anchor), and only shows
              when the venue has real coordinates. H3 (Ruthless Audit v4):
              the distance goes through the shared sanity gate in
              lib/place — a pin that contradicts the listing's own stated
              centre place renders no distance at all. */}
          {(() => {
            const suburb = displaySuburb(event.suburb, event.venueAddress, event.city, event.venueName)
            const city = cityDef(event.city)
            const km = precise ? cityCentreDistanceKm({ pin: { lat: event.latitude, lng: event.longitude }, centre: city, suburb, venueAddress: event.venueAddress, city: event.city, venueName: event.venueName }) : null
            const dist = km != null ? formatDistanceKm(km) : ''
            const line = [suburb || city.name, dist ? `${dist} from the ${city.name} city centre` : ''].filter(Boolean).join(' · ')
            return line ? <p className="text-sm text-muted-foreground mt-1.5">{line}</p> : null
          })()}
        </section>
      )}

      {showTravel && (
        <section>
          <h3 className="text-sm font-semibold mb-1 flex items-center gap-1.5"><Bus className="w-3.5 h-3.5 text-primary" />Getting there</h3>
          {travel && <p className="text-sm text-foreground mb-1.5">{travel}</p>}
          {/* Audit v3 H10: the transport links are 44px pill buttons in
              a row, not 16–20px text links. Map attribution stays legal
              text elsewhere; these are actions. */}
          <div className="flex flex-wrap gap-2">
            <a href={dir('transit')} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-border bg-card px-4 text-sm font-semibold text-foreground hover:bg-muted">Public transport</a>
            <a href={dir('walking')} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-border bg-card px-4 text-sm font-semibold text-foreground hover:bg-muted">Walking</a>
            <a href={dir('driving')} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-border bg-card px-4 text-sm font-semibold text-foreground hover:bg-muted">Driving</a>
            {transit && <a href={transit.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center rounded-full border border-border bg-card px-4 text-sm font-semibold text-foreground hover:bg-muted">{transit.name} trip planner</a>}
          </div>
        </section>
      )}

      {showOrganiser && (
        <p className="text-sm text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-3.5">
          <Building2 className="w-3.5 h-3.5 text-primary shrink-0" />
          {organiserName && <span className="text-foreground">Organised by {organiserName}</span>}
          {organiserUrl && (
            <a href={organiserUrl} target="_blank" rel="noopener noreferrer" onClick={() => { fetch('/api/landing/hit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'lead' }), keepalive: true }).catch(() => {}) }} className="vp-hit-link items-center gap-1 text-primary hover:underline">
              Original organiser listing <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
        </p>
      )}

      {(acc || age) && (
        <div className={cn('grid gap-3', notes > 1 && 'sm:grid-cols-2')}>
          {acc && (
            <Info icon={Accessibility} title="Accessibility">
              <p className="text-foreground">{acc}</p>
            </Info>
          )}
          {age && (
            <Info icon={Baby} title="Age">
              <p className="text-foreground">{age}</p>
            </Info>
          )}
        </div>
      )}
    </div>
  )
}
