'use client'

import { Eye, MapPin } from 'lucide-react'
import { ADDONS, TIERS, type Addon, type Tier } from '@/lib/tiers'
import { CATEGORIES } from '@/lib/categories'
import { categoryPinHtml, PIN_FALLBACK_COLOR } from '@/lib/map-style'
import { SPONSORED_BADGE, SPONSORED_NOTE, SPONSORED_SECTION_HEADING, SPONSORED_SLOT_LIMIT } from '@/lib/newsletter/sponsored'
import { EventImage, eventImageSizes } from '@/components/event-image'

type Ev = { title: string; date: string; city?: string; venueName: string; imageUrl?: string | null; category?: string | null; subTags?: string[] | null }

const fmt = (d: string) => new Date(d).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

/** A mock of the sponsored card in the Featured band, using the organiser's own title and artwork. */
export function PlacementPreview({ event, tier, addons }: { event?: Ev; tier: Tier; addons: Addon[] }) {
  const t = TIERS.find((x) => x.key === tier)!
  if (!event) return null
  const extras = ADDONS.filter((a) => addons.includes(a.key))
  // The pin pair is rendered by the same helper the board map uses
  // (lib/map-style categoryPinHtml, fed the tier colour from lib/tiers
  // exactly as components/map-view's markerIcon feeds it), so what the
  // buyer inspects here is the treatment the map actually draws: every
  // pin is the same size, and a promoted pin adds a ring in the tier
  // colour — Headliner additionally carries the gold halo.
  const pinColor = CATEGORIES.find((c) => c.name === event.category)?.color ?? PIN_FALLBACK_COLOR
  const plainPin = categoryPinHtml(event.category, pinColor)
  const tierPin = categoryPinHtml(event.category, pinColor, { color: t.color, halo: tier === 'GOLD' })
  return (
    <div className="rounded-xl border border-border bg-background p-5">
      <div className="flex items-center gap-2 mb-3"><Eye className="w-4 h-4 text-primary" /><h3 className="font-semibold text-sm">Placement preview</h3></div>
      <div className="grid sm:grid-cols-[220px_1fr] gap-5 items-start">
        <div className="rounded-xl overflow-hidden bg-card shadow-md border border-border">
          <div className="relative aspect-[4/3] bg-muted">
            <EventImage src={event.imageUrl} kind="card" slot="card" alt={`Artwork for ${event.title}`} sizes={eventImageSizes('rail')} category={event.category} subTags={event.subTags} />
            <span className="absolute z-10 top-2 left-2 rounded px-1.5 py-0.5 text-xs font-bold text-black" style={{ backgroundColor: t.color }}>{t.name.toUpperCase()}</span>
            <span className="absolute z-10 top-2 right-2 rounded bg-black/70 px-1.5 py-0.5 text-xs font-medium text-white">Sponsored</span>
          </div>
          <div className="p-3">
            <p className="font-mono text-xs uppercase tracking-wider text-primary">{fmt(event.date)}</p>
            <p className="font-semibold text-sm leading-snug line-clamp-2 mt-0.5">{event.title}</p>
            <p className="text-xs text-muted-foreground mt-1 flex items-center gap-1 truncate"><MapPin className="w-3 h-3 shrink-0" />{event.venueName}{event.city ? `, ${event.city}` : ''}</p>
          </div>
        </div>
        <div className="text-sm">
          <p className="font-medium">Where your {t.name} campaign can appear</p>
          <ul className="mt-2 space-y-1.5">
            {t.perks.map((p) => <li key={p} className="flex gap-2 text-xs text-muted-foreground"><span className="mt-1.5 w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: t.color }} />{p}</li>)}
            {extras.map((a) => <li key={a.key} className="flex gap-2 text-xs text-muted-foreground"><span className="mt-1.5 w-1.5 h-1.5 rounded-full shrink-0 bg-primary" /><span><strong className="text-foreground">{a.name}:</strong> {a.desc}</span></li>)}
          </ul>
          <div className="mt-4">
            <p className="font-medium">On your city&apos;s map</p>
            <div className="mt-2 flex items-start gap-6">
              <div className="flex flex-col items-center gap-1.5">
                <span dangerouslySetInnerHTML={{ __html: plainPin }} />
                <span className="text-xs text-muted-foreground">Standard pin</span>
              </div>
              <div className="flex flex-col items-center gap-1.5">
                <span dangerouslySetInnerHTML={{ __html: tierPin }} />
                <span className="text-xs text-muted-foreground">Your {t.name} pin</span>
              </div>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Every pin is the same size. A promoted pin adds a ring in your package colour{tier === 'GOLD' ? ', and Headliner adds the gold halo around it' : ''}.</p>
          </div>
          {(addons.includes('SPOTLIGHT') || tier === 'GOLD') && (
            <div className="mt-4">
              <p className="font-medium">In the subscriber digest email</p>
              <div className="mt-2 rounded-xl border border-border bg-card p-4">
                <p className="text-sm font-semibold">{SPONSORED_SECTION_HEADING}</p>
                <p className="mt-2 flex items-center gap-2">
                  <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-bold">{SPONSORED_BADGE}</span>
                  <span className="text-xs text-muted-foreground">{SPONSORED_NOTE}</span>
                </p>
                <p className="mt-3 text-sm font-semibold leading-snug">{event.title}</p>
                <p className="text-xs text-muted-foreground">{fmt(event.date)} · {event.venueName}{event.city ? `, ${event.city}` : ''}</p>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">Sample — a simplified preview of your event in the digest&apos;s paid section, using the same heading and Sponsored labelling as the digest&apos;s paid section; the email itself renders the event as a full card. The section runs in the middle or at the end of the email (it varies by issue), with up to {SPONSORED_SLOT_LIMIT} paid slots in each subscriber&apos;s digest: Newsletter boosts are placed before Headliner events. If your boost isn&apos;t shown in one issue, it ranks ahead of boosts that were shown last time in the next one — soonest event first — but no slot is guaranteed. Each subscriber&apos;s digest is built for them individually: your event can appear only for a subscriber in your event&apos;s city who saved your event, follows its venue or promoter, or chose its category.{tier === 'GOLD' && <> Headliner events are eligible only when the event date falls inside the issue&apos;s window.</>}</p>
            </div>
          )}
          <p className="mt-3 text-xs text-muted-foreground">Illustrative preview. Placements are labelled sponsored, and their position depends on available inventory. We don&apos;t guarantee a number of impressions or clicks.</p>
        </div>
      </div>
    </div>
  )
}
