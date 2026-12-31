import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { coordsFitCity } from '@/lib/travel'
import { geocode, geocodeCached, simplifyQuery, type Geo } from '@/lib/geocode'
import { itineraryLocateBody, parseSchema } from '@/lib/api-schemas'
import { COMMUNITY_REDACTION_SELECT, HELD_BACK_TITLE_NOT, PUBLIC_DISCOVERY_AND, filterPublicEventRows, redactCommunityPublic } from '@/lib/community-shared'
import { chooseFeedPin, refineStoredSection, sectionForLocal } from '@/lib/local-feed'
import { placeFromText } from '@/lib/venue-place'

export const dynamic = 'force-dynamic'

type Stop = { id: string; query?: string | null; city?: string | null }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const ok = (lat: number | null | undefined, lng: number | null | undefined): Geo => (lat != null && lng != null ? { lat, lng } : null)

/** Resolves coordinates for itinerary stops: VibePeep events and Local listings from the database, custom stops by address. */
export async function POST(req: Request) {
  try {
    const rawBody = await req.json().catch(() => ({}))
    const parsedBody = parseSchema(itineraryLocateBody, rawBody)
    if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const body = parsedBody.data
    const stops: Stop[] = (Array.isArray(body?.stops) ? body.stops : []).filter((s: Stop) => typeof s?.id === 'string').slice(0, 20)
    const out: Record<string, Geo> = {}

    const eventIds = stops.filter((s) => !s.id.startsWith('custom-') && !s.id.startsWith('local-')).map((s) => s.id)
    const localIds = stops.filter((s) => s.id.startsWith('local-')).map((s) => s.id.split('-')[1])
    const [events, locals] = await Promise.all([
      eventIds.length ? prisma.event.findMany({ where: { id: { in: eventIds }, AND: [...PUBLIC_DISCOVERY_AND] }, select: { id: true, title: true, venueName: true, venueAddress: true, suburb: true, description: true, imageUrl: true, latitude: true, longitude: true, status: true, duplicateOfId: true, ...COMMUNITY_REDACTION_SELECT } }) : [],
      // The Local arm carries the feed's own gate, whole (RED #787
      // H1): APPROVED, unexpired, not a duplicate, title not held
      // back — an unmoderated or pulled listing's precise pin is
      // not this door's to give, however the stop id was learned.
      localIds.length ? prisma.localListing.findMany({ where: { id: { in: localIds }, status: 'APPROVED', duplicateOfId: null, expiresAt: { gte: new Date() }, ...HELD_BACK_TITLE_NOT }, select: { id: true, title: true, description: true, category: true, suburb: true, city: true, lat: true, lng: true } }) : [],
    ])
    const evMap = new Map(filterPublicEventRows(events).map((e) => { const opened = redactCommunityPublic(e); return [e.id, ok(opened.latitude, opened.longitude)] as const }))
    // Exactly the feed's pin rule (app/api/local feedPin): the
    // refined section judges, a school section (or a kids-family
    // listing sited at a named school) gets the suburb centroid,
    // never the stored precise pin.
    const loMap = new Map(filterPublicEventRows(locals).map((l) => {
      const section = refineStoredSection(sectionForLocal(l), l.title, l.description)
      const place = placeFromText({ city: l.city, suburb: l.suburb })
      const pin = chooseFeedPin(section, { lat: l.lat, lng: l.lng }, { lat: place.lat, lng: place.lng }, l.title)
      return [l.id, ok(pin?.lat, pin?.lng)] as const
    }))

    let lookups = 0
    for (const s of stops) {
      let geo: Geo = s.id.startsWith('local-') ? loMap.get(s.id.split('-')[1]) ?? null : evMap.get(s.id) ?? null
      if (geo && !coordsFitCity(geo.lat, geo.lng, s.city)) geo = null
      const q = typeof s.query === 'string' ? s.query.trim().slice(0, 200) : ''
      if (!geo && q && lookups < 8) {
        const full = s.city && !q.toLowerCase().includes(s.city.toLowerCase()) ? `${q}, ${s.city}` : q
        if (!geocodeCached(full)) { if (lookups) await sleep(1100); lookups++ }
        geo = await geocode(full)
        const short = simplifyQuery(full)
        if (!geo && short && lookups < 8) { lookups++; geo = await geocode(short) }
      }
      out[s.id] = geo
    }
    return NextResponse.json({ locations: out })
  } catch (err) {
    console.error('Itinerary locate error:', err)
    return NextResponse.json({ error: 'Could not locate stops' }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
