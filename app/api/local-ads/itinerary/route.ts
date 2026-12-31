import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { analyticsAllowed } from '@/lib/audience-track'
import { LOCAL_ADS_ITINERARY_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS, publicRateLimitResponse, takePublicIpLimit } from '@/lib/public-rate-limit'
import { localAdsIdsQuery, localAdsItineraryBody, parseSchema } from '@/lib/api-schemas'
import { COMMUNITY_REDACTION_SELECT, isSchoolTreatmentRow, PUBLIC_JUDGEMENT_SELECT, redactCommunityPublic, redactSchoolNames, savedRowTombstoned, stripStreetAddresses, titleHeldBack } from '@/lib/community-shared'

export const dynamic = 'force-dynamic'

const idsFrom = (raw: unknown) =>
  [...new Set((Array.isArray(raw) ? raw : String(raw ?? '').split(',')).map((s) => String(s).trim()).filter(Boolean))].slice(0, 40)
const idsTruncated = (raw: unknown) =>
  new Set((Array.isArray(raw) ? raw : String(raw ?? '').split(',')).map((s) => String(s).trim()).filter(Boolean)).size > 40

const live = () => ({ status: 'ACTIVE', endsAt: { gt: new Date() } })

/** GET ?ids=eventA,eventB -> live paid local recommendations attached to those itinerary events, grouped by event.
 *  Doesn't count impressions: the itinerary keeps them collapsed until the visitor opens them (see POST). */
export async function GET(req: Request) {
  const limit = await takePublicIpLimit(req, 'local-ads-itinerary-get', [{ limit: 60, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' }])
  if (!limit.allowed) return publicRateLimitResponse('Too many requests', limit.retryAfterSec)
  const parsedQuery = parseSchema(localAdsIdsQuery, { ids: new URL(req.url).searchParams.get('ids') })
  if (!parsedQuery.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const ids = idsFrom(parsedQuery.data.ids)
  if (!ids.length) return NextResponse.json({ picks: {}, truncated: false })
  const ads = await prisma.localAd.findMany({
    where: { eventId: { in: ids }, ...live() }, orderBy: [{ startsAt: 'asc' }, { id: 'asc' }], take: 201,
    select: { id: true, eventId: true, kind: true, businessName: true, blurb: true, address: true, url: true, event: { select: { venueName: true, venueAddress: true, suburb: true, description: true, organiserName: true, ...PUBLIC_JUDGEMENT_SELECT, ...COMMUNITY_REDACTION_SELECT } } },
  })
  const picks: Record<string, unknown[]> = {}
  for (const { url, event, ...a } of ads.slice(0, 200)) {
    let host = ''
    try { host = new URL(url).hostname.replace(/^www\./, '') } catch {}
    // Venue judged/redacted like every public surface: a pulled
    // or school event's stored venue name does not ride an ad.
    const tombstoned = !event || savedRowTombstoned(event)
    const school = !!event && isSchoolTreatmentRow(event)
    const venue = event && !tombstoned ? redactCommunityPublic(event).venueName : null
    const clean = (v: string | null) => v == null ? v : tombstoned || titleHeldBack(v) ? null : school ? redactSchoolNames(stripStreetAddresses(v)) : v
    // Metadata minimised (RED 791 Low): id + copy + host/venue
    // only; kind/eventId do not ride inside each pick.
    const businessName = clean(a.businessName)
    const blurb = clean(a.blurb)
    if (!businessName || !blurb) continue
    ;(picks[a.eventId] ??= []).push({ id: a.id, businessName, blurb, address: school || tombstoned ? null : a.address, host: school || tombstoned ? '' : host, venue })
  }
  return NextResponse.json({ picks, truncated: idsTruncated(parsedQuery.data.ids) || ads.length > 200 })
}

/** POST { ids: adIds } -> counts one impression when a visitor opens the suggestions between their stops. */
export async function POST(req: Request) {
  // Sibling-beacon controls (Phase 2 Job 4): the shared analytics gate the
  // analytics beacons use — bot/prefetch user agents and cross-site calls
  // never reach the counter — plus its own lower per-IP limit
  // (lib/public-rate-limit): each call increments up to 40 ad ids, so it
  // does not share the 120/minute beacon limit.
  if (!analyticsAllowed(req)) return new NextResponse(null, { status: 204 })
  const limit = await takePublicIpLimit(req, 'local-ads-itinerary', [{ limit: LOCAL_ADS_ITINERARY_LIMIT_PER_MINUTE, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' }])
  if (!limit.allowed) return publicRateLimitResponse('Too many requests', limit.retryAfterSec)
  const rawBody = await req.json().catch(() => ({}))
  const parsedBody = parseSchema(localAdsItineraryBody, rawBody)
  if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const ids = idsFrom(parsedBody.data.ids)
  if (ids.length) await prisma.localAd.updateMany({ where: { id: { in: ids }, ...live() }, data: { views: { increment: 1 } } }).catch((e) => console.error('itinerary local-ad views', e))
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
