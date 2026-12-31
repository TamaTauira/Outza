import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { coordsFitCity } from '@/lib/travel'
import { geocode, geocodeCached, simplifyQuery, type Geo } from '@/lib/geocode'
import { itineraryLocateBody, parseSchema } from '@/lib/api-schemas'
import { COMMUNITY_REDACTION_SELECT, HELD_BACK_TITLE_NOT, titleHeldBack, PUBLIC_DISCOVERY_AND, filterPublicEventRows, redactCommunityPublic } from '@/lib/community-shared'
import { chooseFeedPin, localSchoolTreatment, refineStoredSection, sectionForLocal } from '@/lib/local-feed'
import { LOCATE_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS, publicRateLimitResponse, takePublicIpLimit } from '@/lib/public-rate-limit'
import { placeFromText } from '@/lib/venue-place'

export const dynamic = 'force-dynamic'

type Stop = { id: string; query?: string | null; city?: string | null }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

const ok = (lat: number | null | undefined, lng: number | null | undefined): Geo => (lat != null && lng != null ? { lat, lng } : null)

/** Resolves coordinates for itinerary stops: VibePeep events and Local listings from the database, custom stops by address. */
export async function POST(req: Request) {
  const limit = await takePublicIpLimit(req, 'itinerary-locate', [{ limit: LOCATE_LIMIT_PER_MINUTE, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' }])
  if (!limit.allowed) return publicRateLimitResponse('Too many location lookups. Give it a moment, then try again.', limit.retryAfterSec)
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
      eventIds.length ? prisma.event.findMany({ where: { id: { in: eventIds }, AND: [...PUBLIC_DISCOVERY_AND] }, select: { id: true, title: true, venueName: true, venueAddress: true, suburb: true, description: true, organiserName: true, imageUrl: true, latitude: true, longitude: true, status: true, duplicateOfId: true, ...COMMUNITY_REDACTION_SELECT } }) : [],
      // The Local arm carries the feed's own gate, whole (RED #787
      // H1): APPROVED, unexpired, not a duplicate, title not held
      // back — an unmoderated or pulled listing's precise pin is
      // not this door's to give, however the stop id was learned.
      localIds.length ? prisma.localListing.findMany({ where: { id: { in: localIds } }, select: { id: true, title: true, description: true, category: true, suburb: true, city: true, lat: true, lng: true, status: true, duplicateOfId: true, expiresAt: true, address: true, organiserName: true } }) : [],
    ])
    // Canonical local resolution (RED #788 M4): a duplicate stop
    // resolves to its kept listing, judged by the same gate —
    // a held-back/expired/unapproved canonical gives no pin.
    const canonicalIds = [...new Set(locals.map((l) => l.duplicateOfId).filter((id): id is string => !!id))]
    const canonicals = canonicalIds.length
      ? await prisma.localListing.findMany({ where: { id: { in: canonicalIds } }, select: { id: true, title: true, description: true, category: true, suburb: true, city: true, lat: true, lng: true, status: true, duplicateOfId: true, expiresAt: true, address: true, organiserName: true } }).catch(() => [])
      : []
    const canonicalById = new Map(canonicals.map((l) => [l.id, l]))
    const judgedLocals = locals.map((l) => (l.duplicateOfId ? canonicalById.get(l.duplicateOfId) : l))
      .filter((l): l is NonNullable<typeof l> => !!l && l.status === 'APPROVED' && !l.duplicateOfId && l.expiresAt >= new Date() && !titleHeldBack(l.title))
    const localPinByStopId = new Map<string, { lat: number; lng: number } | null>()
    locals.forEach((l, i) => {
      const judged = l.duplicateOfId ? canonicalById.get(l.duplicateOfId) : l
      if (!judged || !judgedLocals.includes(judged)) { localPinByStopId.set(l.id, null); return }
      const section = refineStoredSection(sectionForLocal(judged), judged.title, judged.description, judged.organiserName, judged.address)
      const school = localSchoolTreatment({ section, title: judged.title, description: judged.description, venueName: judged.organiserName, address: judged.address })
      const place = placeFromText({ city: judged.city, suburb: judged.suburb })
      const pin = chooseFeedPin(school ? 'school-fundraisers' : section, { lat: judged.lat, lng: judged.lng }, { lat: place.lat, lng: place.lng }, judged.title)
      localPinByStopId.set(l.id, ok(pin?.lat, pin?.lng))
    })
    const evMap = new Map(filterPublicEventRows(events).map((e) => { const opened = redactCommunityPublic(e); return [e.id, ok(opened.latitude, opened.longitude)] as const }))
    const loMap = localPinByStopId

    let lookups = 0
    for (const s of stops) {
      let geo: Geo = s.id.startsWith('local-') ? loMap.get(s.id.split('-')[1]) ?? null : evMap.get(s.id) ?? null
      if (geo && !coordsFitCity(geo.lat, geo.lng, s.city)) geo = null
      const q = typeof s.query === 'string' ? s.query.trim().slice(0, 200) : ''
      // Geocode fallback is for custom stops only (RED #788 M4):
      // an event/local id that failed the public gate gets no
      // geocode — the query text must not become a way to pin a
      // gated/held listing, and the answer stays null either way.
      if (!geo && q && s.id.startsWith('custom-') && lookups < 8) {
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
