import { unstable_cache } from 'next/cache'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { sydneyToday } from '@/lib/event-store'
import { activePromoWhere } from '@/lib/promotions'
import { minutesNow } from '@/lib/listing-window'
import { featuredBoosts, recordImpressions } from '@/lib/sponsorship-store'
import { TIER_KEYS, TIER_RANK, type Tier } from '@/lib/tiers'
import { CITY_NAMES } from '@/lib/cities'
import { imageAssetSelect } from '@/lib/images/spec'
import { eventPictureSelect, sanitisePublicImage } from '@/lib/images/display-spec'
import { PUBLIC_EVENT_TAG, PUBLIC_REVALIDATE_SECONDS, PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS, publicCacheHeaders } from '@/lib/http-cache'
import { PUBLIC_EVENT_AND, CHEAP_NOT_CANCELLED_PREFILTER, hasStoredImage, isCancelledStatus, isSchoolTreatmentRow, titleHeldBack, redactCommunityPublic } from '@/lib/community-shared'
import { buildFeaturedRail, type CrowdCard } from '@/lib/featured-rail'
import { presentListing } from '@/lib/categories'
import { heatForEvents } from '@/lib/engagement-store'
import { fakePublicUrl, isRally } from '@/lib/listing-moderation'
import { cityQuery, parseSchema } from '@/lib/api-schemas'

export const revalidate = 600

const evSelect = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true, venueName: true, venueAddress: true, suburb: true, city: true, organiserName: true,
  description: true, organiserUrl: true, ticketUrl: true, source: true,
  category: true, subTags: true, isOnline: true, isFree: true, price: true, priceMin: true, priceMax: true, imageUrl: true, latitude: true, longitude: true,
  status: true, duplicateOfId: true, allDay: true, startsAt: true, endsAt: true, seriesKey: true,
  communityKey: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, communityFlags: true,
  ...eventPictureSelect,
  promoter: { select: { id: true, orgName: true } },
  imageAsset: { select: imageAssetSelect },
} as const

// Full unicode whitespace/zero-width class, singles and pairs
// (RED #789 Low); longer whitespace-only values shape out via
// hasStoredImage and the wider take absorbs them.
const WHITESPACE_CHARS = [' ', '\t', '\n', '\r', '\u000b', '\u000c', '\u00a0', '\u1680', '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200a', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\u200b', '\u200c', '\u200d', '\u2060', '\ufeff', '\u00ad']
const WHITESPACE_ONLY_IMAGE_URLS = ['', ...WHITESPACE_CHARS, ...WHITESPACE_CHARS.flatMap((a) => WHITESPACE_CHARS.map((b) => a + b))]
const DAY_MS = 86400000

const crowdSelect = {
  ...evSelect,
  views: true,
  _count: { select: { savedBy: true, attendees: true } },
} as const

const crowdOrder = [
  { savedBy: { _count: 'desc' as const } },
  { attendees: { _count: 'desc' as const } },
  { views: 'desc' as const },
  { date: 'asc' as const },
]

// Featured cold fill (RED 801 M2): the full status arm
// (131 letter-variant ILIKE arms + the exact-IN rescue list,
// ~53KB of where JSON) rode every one of this loader's
// queries, and a cold fill — first hit after deploy or
// cache expiry, per city — ran ~31-32s and 500ed, filling
// only on retry. The loader now carries the cheap status
// prefilter (3 startsWith arms; never hides a JS-live row)
// plus PUBLIC_EVENT_AND, and judges cancelled/held-back in
// JS on the fetched rows with a bounded refill, so pool
// composition is exactly what the full arm produced:
// only CANCELLED copies are excluded at load (board parity —
// POSTPONED/SOLD_OUT copies still arrive to price against a
// showing in buildFeaturedRail, whose selection drops them
// as cards), held-back titles are held by the SQL title
// arms and again by titleHeldBack in presentCard, and
// school rows redact in presentCard as before.
const FEATURED_AND = [...PUBLIC_EVENT_AND, CHEAP_NOT_CANCELLED_PREFILTER, { duplicateOfId: null }]

function listable(validCity: string, exclude: string[]) {
  return {
    duplicateOfId: null,
    ...(exclude.length ? { id: { notIn: exclude } } : {}),
    ...(validCity ? { city: validCity } : {}),
  }
}

type JudgedRow = { title?: string | null; status?: string | null }
const featuredRowLive = (row: JudgedRow) =>
  !isCancelledStatus(row.status) && !titleHeldBack(row.title ?? '')

/**
 * Fetch one pool to its exact take under JS judgement: the
 * first page carries a small margin so a handful of
 * cancelled/held-back rows crowding the top needs no second
 * query; further pages refill in the same order until the
 * take is filled or the set is exhausted. Bounded at 4
 * pages — past that (hundreds of held rows crowding one
 * pool) the pool serves short and logs, rather than
 * scanning unbounded on a cold fill.
 */
async function featuredPool<T extends JudgedRow>(
  fetchPage: (skip: number, take: number) => Promise<T[]>,
  take: number,
): Promise<T[]> {
  const kept: T[] = []
  let skip = 0
  for (let page = 0; page < 4 && kept.length < take; page++) {
    const want = take - kept.length + 16
    const rows = await fetchPage(skip, want)
    skip += rows.length
    for (const row of rows) if (featuredRowLive(row)) kept.push(row)
    if (rows.length < want) break
    if (page === 3 && kept.length < take) {
      console.error(`[featured] pool refill bound reached: kept ${kept.length}/${take} after ${skip} rows`)
    }
  }
  return kept.slice(0, take)
}

function crowdCards<T extends { id: string; views: number; _count: { savedBy: number; attendees: number } }>(rows: T[]) {
  return rows.map((row) => {
    const { _count, views, ...rest } = row
    return {
      ...rest,
      views,
      saves: _count.savedBy,
      attendees: _count.attendees,
      tier: 'HOT',
      frontRow: false,
      sponsored: false,
    }
  })
}

function presentCard(row: Record<string, unknown>) {
  // Paid placement buys position, never a redaction bypass: every
  // arm (promotions, boosts, organic) passes the community/school
  // redaction here, so a promoted community listing runs sponsored
  // only in its public shape — street address hidden, children
  // image (and its asset/blur) nulled, exactly as on the board.
  const schoolRow = isSchoolTreatmentRow(row as { title?: string | null; description?: string | null; venueName?: string | null; venueAddress?: string | null; organiserName?: string | null; communityKey?: string | null; communityFlags?: string[] | null })
  const rest = { ...redactCommunityPublic(row as { communityKey?: string | null; locationVisibility?: string | null; venueName?: string | null; venueAddress?: string | null; suburb?: string | null; latitude?: number | null; longitude?: number | null; description?: string | null; imageUrl?: string | null; childrenInImage?: boolean | null; imageKidSafe?: boolean | null; communityFlags?: string[] | null }) } as Record<string, unknown>
  delete rest.communityKey
  delete rest.locationVisibility
  delete rest.childrenInImage
  delete rest.imageKidSafe
  delete rest.communityFlags
  delete rest.organiserName
  delete rest.description
  // The crowd query already aggregates real saves per event (R-49):
  // publish that one count as saveCount so cards can show honest social
  // proof. The other ranking signals (attendees, views, heat) stay
  // server-side exactly as before.
  const saves = rest.saves
  delete rest.saves
  if (typeof saves === 'number') rest.saveCount = saves
  delete rest.attendees
  delete rest.views
  delete rest.heat
  delete rest._count
  const promoter = rest.promoter
  if (promoter && typeof promoter === 'object') {
    const org = promoter as { id?: string; orgName?: string; name?: string; email?: string }
    rest.promoter = schoolRow ? null : { id: org.id, orgName: org.orgName }
  }
  if (titleHeldBack(String(rest.title ?? ''))) return null
  if (fakePublicUrl(typeof rest.ticketUrl === 'string' ? rest.ticketUrl : null) || fakePublicUrl(typeof rest.imageUrl === 'string' ? rest.imageUrl : null)) return null
  if (isRally(String(rest.title ?? ''), typeof rest.description === 'string' ? rest.description : null)) return null
  // Board parity (ruthless audit v2, C8): the board feed runs every row
  // through presentListing, so a stored category the read-time rules
  // correct — and the suburb/venue reconciliation — reaches the board
  // but never reached this rail, which served the raw stored values.
  // The refinement runs here, in presentCard, after buildFeaturedRail
  // (whose grouping reads the raw venue), and only the refined display
  // fields are copied across. The helper fields that feed it
  // (subTags, venueAddress, isOnline) are deleted again, so the public
  // payload keeps exactly its previous shape; no description is
  // selected anywhere in this route, so the isRally check above stays
  // title-only, exactly as it is today.
  const listed = presentListing(rest as { title: string; category: string; subTags?: string[] | null; venueName?: string | null; venueAddress?: string | null; suburb?: string | null; city?: string | null; isOnline?: boolean | null }) as Record<string, unknown>
  rest.category = listed.category
  rest.suburb = listed.suburb
  rest.venueName = listed.venueName
  rest.latitude = listed.latitude
  rest.longitude = listed.longitude
  delete rest.subTags
  delete rest.venueAddress
  delete rest.isOnline
  // Manifest internals never leave, and a null/redacted image nulls
  // the asset, display manifest and blur/colour/dimensions with it:
  // variants of an absent picture are that picture.
  Object.assign(rest, sanitisePublicImage(rest as { imageUrl?: string | null }))
  if (!rest.sponsored) delete rest.tier
  return rest
}

/**
 * Hot right now.
 * Paid placements stay even when they are not on tonight. The now window only orders them.
 * Organic cards fill to about 8: on now or soon, then the rest of today by saves, attendees and views,
 * then the most-saved events in the next 7 days (and days 8-14 if that is still short), soonest first.
 * Below 4 organic cards, upcoming events with images fill the gap. Sponsored cards stay capped.
 */
async function queryFeatured(validCity: string, day: string) {
    const today = new Date(`${day}T00:00:00.000Z`)
    // Promotions and boosts are independent reads; run them
    // together instead of serially on the cold fill (M2).
    const [promoRows, boostCards] = await Promise.all([
      prisma.promotion.findMany({
      where: {
        ...activePromoWhere(),
        tier: { in: [...TIER_KEYS, 'FRONTROW'] },
        event: {
          // Paid ongoing multi-day runs stay eligible: a run that
          // started before today but is still inside its span (or
          // still running by endsAt) is not dropped for its start.
          OR: [
            { date: { gte: today } },
            { date: { lt: today }, endDate: { gte: today } },
            // Board span rule: a future endsAt alone never
            // resurrects an ancient row.
            { endsAt: { gt: new Date() }, OR: [{ endDate: { gte: today } }, { endDate: null, date: { gte: new Date(today.getTime() - DAY_MS) } }] },
          ],
          duplicateOfId: null,
          deletedAt: null,
          AND: [...FEATURED_AND],
          ...(validCity ? { city: validCity } : {}),
        },
      },
      select: { tier: true, eventId: true, event: { select: evSelect } },
      // Deterministic before the cap: soonest event first, so the
      // take can never starve a paid placement by row order.
      orderBy: [{ event: { date: 'asc' } }, { id: 'asc' }],
      // Wider than the cap: JS judgement below drops
      // cancelled/held-back sponsored rows the cheap
      // prefilter passed, and they must not starve the cap.
      take: 360,
      }),
      featuredBoosts(validCity, today)
        .then((rows) => rows as Record<string, unknown>[])
        .catch((error) => { console.error('short boosts', error); return [] as Record<string, unknown>[] }),
    ])
    // Sponsored judgement in JS (M2): a paid placement buys
    // position, never a cancelled/held-back bypass.
    const promos = promoRows.filter((p) => featuredRowLive(p.event)).slice(0, 300)
    const frontRow = new Set(promos.filter((p) => p.tier === 'FRONTROW').map((p) => p.eventId))
    const best = new Map<string, { tier: Tier; event: (typeof promos)[number]['event'] }>()
    for (const p of promos) {
      if (p.tier === 'FRONTROW') continue
      const t = p.tier as Tier
      const cur = best.get(p.event.id)
      if (!cur || TIER_RANK[t] > TIER_RANK[cur.tier]) best.set(p.event.id, { tier: t, event: p.event })
    }
    // A front-row add-on shows with the event when that event has no other package
    for (const p of promos) if (p.tier === 'FRONTROW' && !best.has(p.eventId)) best.set(p.eventId, { tier: 'SILVER', event: p.event })

    const promoted = [...best.values()].sort((a, b) =>
      Number(frontRow.has(b.event.id)) - Number(frontRow.has(a.event.id)) ||
      TIER_RANK[b.tier] - TIER_RANK[a.tier] ||
      Number(b.event.city === validCity) - Number(a.event.city === validCity) ||
      a.event.date.getTime() - b.event.date.getTime(),
    )
    const packageCards: Record<string, unknown>[] = promoted.map((i) => ({ ...i.event, tier: i.tier, frontRow: frontRow.has(i.event.id), sponsored: true }))
    const seen = new Set<string>()
    const sponsored: Record<string, unknown>[] = []
    for (const card of [...packageCards, ...boostCards]) {
      const id = String(card.id)
      if (seen.has(id)) continue
      seen.add(id)
      sponsored.push(card)
    }
    const now = new Date()
    const tomorrow = new Date(today.getTime() + DAY_MS)
    const weekEnd = new Date(today.getTime() + 7 * DAY_MS)
    const exclude = [...seen]
    const open = listable(validCity, exclude)
    const coverToday = {
      OR: [
        { date: { gte: today, lt: tomorrow } },
        { AND: [{ date: { lt: today } }, { endDate: { gte: today } }] },
        { endsAt: { gt: now }, OR: [{ endDate: { gte: today } }, { endDate: null, date: { gte: new Date(today.getTime() - DAY_MS) } }] },
      ],
    }
    // Three organic pools (RED 801 M2): the previous loader
    // also ran an on-now query (take 200) and a days-8-14
    // query (take 40) whose rows were never read — dead
    // queries on every cold fill, removed with output
    // unchanged. Each pool refills under JS judgement to
    // its exact take (featuredPool).
    const [todayRows, weekRows, imageRows] = await Promise.all([
      featuredPool((skip, take) => prisma.event.findMany({
        where: { ...open, AND: [...FEATURED_AND, coverToday] },
        orderBy: crowdOrder,
        skip,
        take,
        select: crowdSelect,
      }), 60),
      featuredPool((skip, take) => prisma.event.findMany({
        where: { ...open, date: { gte: tomorrow, lte: weekEnd }, AND: [...FEATURED_AND] },
        orderBy: crowdOrder,
        skip,
        take,
        select: crowdSelect,
      }), 40),
      featuredPool((skip, take) => prisma.event.findMany({
        where: {
          ...open,
          AND: [
            ...FEATURED_AND,
            coverToday,
            // Imaged means a stored imageUrl: asset-only rows are
            // imageless and must not consume the fill window.
            { imageUrl: { not: null } },
            { NOT: { imageUrl: { in: WHITESPACE_ONLY_IMAGE_URLS } } },
          ],
        },
        orderBy: [{ date: 'asc' }, { time: 'asc' }],
        skip,
        // Wider than the fill needs: whitespace/redacted-image rows
        // shape out in presentCard and must not starve the rail.
        take,
        select: crowdSelect,
      }), 120),
    ])
    const todayPool = new Map<string, (typeof todayRows)[number]>()
    for (const row of todayRows) todayPool.set(row.id, row)
    const todayCards = crowdCards([...todayPool.values()])
    const upcomingCards = crowdCards(weekRows)
    const imageCards = crowdCards(imageRows.filter((row) => hasStoredImage(row.imageUrl)))
    const heat = await heatForEvents([...todayCards, ...upcomingCards, ...imageCards].map((row) => row.id))
    const withHeat = <T extends { id: string }>(rows: T[]) => rows.map((row) => ({ ...row, heat: heat.get(row.id) ?? 0 }))
    const items = buildFeaturedRail({
      today: withHeat(todayCards) as CrowdCard[],
      upcoming: withHeat(upcomingCards) as CrowdCard[],
      imaged: withHeat(imageCards) as CrowdCard[],
      sponsored: sponsored as CrowdCard[],
      day,
      city: validCity || 'Sydney',
      placeCity: validCity,
      nowMinutes: minutesNow(validCity || 'Sydney', now),
    }).map((row) => presentCard(row as Record<string, unknown>)).filter((row): row is Record<string, unknown> => !!row)
    return JSON.parse(JSON.stringify({ items })) as { items: Record<string, unknown>[] }
}

const cachedFeatured = unstable_cache(queryFeatured, ['featured-v26'], { revalidate: PUBLIC_REVALIDATE_SECONDS, tags: [PUBLIC_EVENT_TAG] })

// Last-good stale serve (RED 801 M2): if a cold fill fails
// (the recurring ~31s 500), an instance that has served
// this city/day before serves its last good body instead
// of an empty 500, and logs the degradation. A first-ever
// fill with no last good still 500s honestly.
const lastGoodFeatured = new Map<string, { items: Record<string, unknown>[] }>()

export async function GET(req: NextRequest) {
  try {
    const parsedQuery = parseSchema(cityQuery, { city: req.nextUrl.searchParams.get('city') })
    if (!parsedQuery.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const city = parsedQuery.data.city ?? ''
    const validCity = CITY_NAMES.includes(city) ? city : ''
    const day = sydneyToday().toISOString().slice(0, 10)
    const body = await cachedFeatured(validCity, day)
    lastGoodFeatured.set(`${validCity}|${day}`, body)
    const campaignIds = body.items.map((item) => item.campaignId).filter((id): id is string => typeof id === 'string')
    if (campaignIds.length) await recordImpressions(campaignIds, 'FEATURED')
    return NextResponse.json(body, { headers: publicCacheHeaders(PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS) })
  } catch (e: any) {
    console.error('featured error', e?.message)
    try {
      const parsedQuery = parseSchema(cityQuery, { city: req.nextUrl.searchParams.get('city') })
      const city = parsedQuery.ok ? (parsedQuery.data.city ?? '') : ''
      const validCity = CITY_NAMES.includes(city) ? city : ''
      const stale = lastGoodFeatured.get(`${validCity}|${sydneyToday().toISOString().slice(0, 10)}`)
      if (stale) {
        console.error('[featured] serving last-good body after fill failure', validCity || 'all')
        return NextResponse.json(stale, { headers: publicCacheHeaders(PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS) })
      }
    } catch { /* fall through to the honest 500 */ }
    return NextResponse.json({ items: [] }, { status: 500 })
  }
}

// Explicit OPTIONS 405: this GET records sponsored impressions,
// so it is not a declared public read; the framework default
// OPTIONS must not carry a public cache header for it.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
