import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { isCancelledStatus } from '@/lib/community-shared'
import { notFound, permanentRedirect } from 'next/navigation'
import { getPublicEvent, personalizeEvent } from '@/lib/event-detail'
import { boardClockLine } from '@/lib/listing-window'
import { eventPath } from '@/lib/seo'
import { resolveEventEnded } from '@/lib/event-ended'
import { eventImageUrl, eventJsonLd, eventPhotoUrl, jsonLdString } from '@/lib/seo-server'
import { siteUrl } from '@/lib/site-url'
import { openGraphImage, OG_IMAGE_HEIGHT, OG_IMAGE_WIDTH, type OgImage } from '@/lib/share-image'
import { displayTitle } from '@/lib/display-public'
import { suburbIsVenueName } from '@/lib/cities'
import { LandingDetailBeacon } from '@/components/landing-beacon'
import { EventDetailClient } from './_components/event-detail-client'
import { classifyReferral } from '@/lib/referrals'

type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id: param } = await params
  const data = await getPublicEvent(param)
  const ev = data?.event
  if (!ev) return { title: 'Event not found', robots: { index: false }, openGraph: { title: 'Event not found · VibePeep' } }
  const ended = resolveEventEnded(ev, ev.occurrences)
  const canonicalTarget = data.duplicateTarget
  // Duplicate metadata (RED 791 M6): the copy's title/description/
  // venue never ride metadata or OG; the canonical target's
  // redacted title (or a generic word) is all that leaves.
  if (canonicalTarget) {
    const targetName = displayTitle(canonicalTarget.title)
    return {
      title: `${targetName} · VibePeep`,
      description: `${targetName} on VibePeep.`,
      alternates: { canonical: eventPath(canonicalTarget) },
      robots: { index: false, follow: true },
      openGraph: { title: `${targetName} · VibePeep`, description: `${targetName} on VibePeep.`, type: 'website', url: eventPath(canonicalTarget) },
      twitter: { card: 'summary', title: `${targetName} · VibePeep`, description: `${targetName} on VibePeep.` },
    }
  }
  const dateLabel = new Date(ev.date).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  const where = [ev.venueName, ev.suburb && ev.suburb !== ev.city && !suburbIsVenueName(ev.suburb, ev.venueName) ? ev.suburb : null, ev.city].filter(Boolean).join(', ')
  const status = isCancelledStatus(ev.status) ? 'Cancelled: ' : ev.status === 'POSTPONED' ? 'Postponed: ' : ''
  const clock = boardClockLine(ev)
  const name = displayTitle(ev.title)
  const desc = `${status}${name} on ${dateLabel}${clock ? ` at ${clock}` : ''}, ${where}.${ev.description ? ` ${ev.description.replace(/\s+/g, ' ').slice(0, 110)}…` : ''}`
  const origin = siteUrl()
  // An event with its own photo is shared through the image pipeline at the
  // OG spec size (1200×630, poster whole with the approved edge melt, never
  // cropped). Events without a photo keep the designed holding art. The
  // pipeline only renders https sources (assertPublicImageUrl), so an
  // http-only photo keeps the previous direct share rather than degrading
  // to the pipeline's fallback block.
  const photo = eventPhotoUrl(ev, origin)
  const image: OgImage = photo && photo.startsWith('https://') && /^[\w-]{8,40}$/.test(ev.id)
    ? { url: `${origin}/api/nl/img?e=${ev.id}&k=og`, width: OG_IMAGE_WIDTH, height: OG_IMAGE_HEIGHT, alt: name }
    : openGraphImage(eventImageUrl(ev, origin), name)
  return {
    title: ended ? `${name} has ended · ${ev.city}` : `${status}${name} · ${dateLabel} · ${ev.city}`,
    description: desc.slice(0, 300),
    alternates: { canonical: ev.communityKey === 'school-fundraisers' ? `/events/listing-${ev.id}` : eventPath(ev) },
    robots: ended || ev.isDuplicate ? { index: false, follow: true } : undefined,
    openGraph: { title: ended ? `${name} has ended · ${ev.city} · VibePeep` : `${status}${name} · ${dateLabel} · ${ev.city} · VibePeep`, description: desc.slice(0, 200), type: 'website', url: ev.communityKey === 'school-fundraisers' ? `/events/listing-${ev.id}` : eventPath(ev), images: [image] },
    twitter: {
      card: 'summary_large_image',
      title: ended ? `${name} has ended · ${ev.city} · VibePeep` : `${status}${name} · ${dateLabel} · ${ev.city} · VibePeep`,
      description: desc.slice(0, 200),
      images: [image],
    },
  }
}

export default async function EventPage({ params, searchParams }: Props) {
  const { id: param } = await params
  const core = await getPublicEvent(param)
  if (!core) notFound()

  const h = await headers()
  const ua = h.get('user-agent') ?? ''
  const isHuman = !/bot|crawl|spider|slurp|preview|facebookexternalhit|embedly/i.test(ua)
  const prefetch = /prefetch/i.test(h.get('purpose') ?? '') || /prefetch/i.test(h.get('sec-purpose') ?? '') || h.get('next-router-prefetch') === '1'
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)
  const sp = await searchParams

  // Duplicate main canonicalises to its public target (RED 790 M6); the copy's full payload never renders as its own page.
  if (core.duplicateTarget) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(sp)) { if (!/^(utm_|ad$|ref$)/.test(k)) continue; for (const x of [v].flat()) if (x != null) qs.append(k, x) }
    const target = eventPath(core.duplicateTarget)
    permanentRedirect(qs.size ? `${target}?${qs}` : target)
  }
  // Legacy ids redirect before the signed-in lookups. Checkout returns on ?ad=paid stay on the query string.
  const canonical = eventPath(core.event)
  if (`/events/${decodeURIComponent(param)}` !== canonical) {
    const qs = new URLSearchParams()
    for (const [k, v] of Object.entries(sp)) { if (!/^(utm_|ad$|ref$|collection$)/.test(k)) continue; for (const x of [v].flat()) if (x != null) qs.append(k, x) }
    permanentRedirect(qs.size ? `${canonical}?${qs}` : canonical)
  }

  const referral = isHuman
    ? classifyReferral(h.get('referer'), h.get('x-forwarded-host') ?? h.get('host'), { source: one(sp.utm_source), medium: one(sp.utm_medium) })
    : null
  const data = await personalizeEvent(core, {
    countView: isHuman,
    prefetch,
    referral,
    viewerCity: h.get('x-vercel-ip-city'),
    viewerCountry: h.get('x-vercel-ip-country'),
  })

  const origin = siteUrl()
  const ev = data.event
  const ended = resolveEventEnded(ev, ev.occurrences)
  const ld = !ev.isDuplicate && !ended ? eventJsonLd(ev, origin) : null
  const initial = JSON.parse(JSON.stringify(data))

  return (
    <>
      {ld && <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLdString(ld) }} />}
      <LandingDetailBeacon />
      <EventDetailClient key={ev.id} eventId={ev.id} initial={initial} />
    </>
  )
}
