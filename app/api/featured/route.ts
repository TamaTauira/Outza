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
import { FEATURED_PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE, hasStoredImage, isSchoolTreatmentRow, titleHeldBack, redactCommunityPublic } from '@/lib/community-shared'
import { dedupeById, featuredPool, featuredRowLive, LastGoodStore, loadSponsoredPools, serveFeatured, type FeaturedBody } from '@/lib/featured-pool'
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

// Unique id tiebreaker last (RED 802 L1): without it,
  // skip-pagination over tied crowd rows can duplicate or
  // omit a row between refill pages.
const crowdOrder = [
  { savedBy: { _count: 'desc' as const } },
  { attendees: { _count: 'desc' as const } },
  { views: 'desc' as const },
  { date: 'asc' as const },
  { id: 'asc' as const },
]

// Featured cold fill (RED 801 M2, claims corrected RED 802
// L1/L2; title prefilter RED 811 M1): the full status arm
// (131 letter-variant ILIKE arms + the exact-IN rescue
// list, ~53KB of where JSON) rode every one of this
// loader's queries, and a cold fill - first hit after
// deploy or cache expiry, per city - ran ~31-32s and
// 500ed, filling only on retry. The loader carries the
// cheap status prefilter (separator-bounded stem arms;
// never hides a JS-live row, stem-prefix forms included)
// and, since RED 811, the cheap held-back TITLE prefilter
// inside FEATURED_PUBLIC_EVENT_AND in place of the full
// 554-arm held-back list (~34KB of where JSON on each of
// the five cold queries; cold fill ~30s, blue 31s 500,
// staged 30.03s / production 28.66s 200). Both prefilters
// hide only JS-held rows; fetched rows are judged in JS
// (featuredRowLive: cancelled, SQL-hidden spellings,
// held-back titles) with a bounded refill on EVERY pool -
// promotions and boosts included (RED 802 L1). Composition
// is bounded equivalence with the full arms, not identity:
// exact within the refill bound stated in
// lib/featured-pool, short-and-logged past it, with
// JS-held/fail-open rows no longer consuming take slots.
// POSTPONED/SOLD_OUT copies still arrive to price against
// a showing in buildFeaturedRail (board parity), held-back
// titles are held again by titleHeldBack in presentCard,
// and school rows redact in presentCard as before - no
// held-back/fixture/school leak through the prefilter.
// Status judgement is the statusSqlHidden boolean (saturation
// leg A): cheaper than the cheap prefilter's 60 arms, same
// final visible set (JS judgement already held SQL-hidden rows).
const FEATURED_AND = [...FEATURED_PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE, { duplicateOfId: null }]

function listable(validCity: string, exclude: string[]) {
  return {
    duplicateOfId: null,
    ...(exclude.length ? { id: { notIn: exclude } } : {}),
    ...(validCity ? { city: validCity } : {}),
  }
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
    const [promos, boostCards] = await loadSponsoredPools(
      // Promotions refill under JS judgement to the 300 cap
      // (RED 802 L1): judged-out sponsored rows crowding the
      // head refill from later pages within the same bound
      // as the organic pools, instead of starving paid
      // placements past 60 dead rows in a fixed take-360.
      () => featuredPool((skip, take) => prisma.promotion.findMany({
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
      select: { id: true, tier: true, eventId: true, event: { select: evSelect } },
      // Deterministic before the cap: soonest event first,
      // promotion id tiebreaker, so refill pagination can
      // never duplicate/omit a tied paid placement.
      orderBy: [{ event: { date: 'asc' } }, { id: 'asc' }],
      skip,
      take,
      }), 300, (p) => featuredRowLive(p.event), 'promotions', {
        // Dedupe by EVENT id inside the refill (RED 803
        // L3), not promotion id: 400 promotions for one
        // event must not fill the 300 cap with 1 unique
        // event. Front-row add-ons partition from package
        // rows so both survive for one event; among
        // package rows the best tier wins, in the first
        // slot that event claimed (deterministic).
        keyOf: (p) => `${p.eventId}:${p.tier === 'FRONTROW' ? 'frontrow' : 'package'}`,
        better: (candidate, kept) => candidate.tier !== 'FRONTROW' && kept.tier !== 'FRONTROW'
          && TIER_RANK[candidate.tier as Tier] > TIER_RANK[kept.tier as Tier],
      }),
      () => featuredBoosts(validCity, today)
        .then((rows) => rows as Record<string, unknown>[]),
    )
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
      }), 60, featuredRowLive, 'today'),
      featuredPool((skip, take) => prisma.event.findMany({
        where: { ...open, date: { gte: tomorrow, lte: weekEnd }, AND: [...FEATURED_AND] },
        orderBy: crowdOrder,
        skip,
        take,
        select: crowdSelect,
      }), 40, featuredRowLive, 'week'),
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
        orderBy: [{ date: 'asc' }, { time: 'asc' }, { id: 'asc' }],
        skip,
        // Wider than the fill needs: whitespace/redacted-image rows
        // shape out in presentCard and must not starve the rail.
        take,
        select: crowdSelect,
      }), 120, featuredRowLive, 'image'),
    ])
    // Every pool dedupes by EVENT id inside its refill
    // (RED 802 L1 organic row id; RED 803 L3 sponsored
    // event-id keying — the earlier "all pools dedupe by
    // id" claim hid promotion/campaign-id dedupe). This
    // rail-boundary dedupe is only a backstop.
    const todayCards = crowdCards(dedupeById(todayRows))
    const upcomingCards = crowdCards(dedupeById(weekRows))
    const imageCards = crowdCards(dedupeById(imageRows.filter((row) => hasStoredImage(row.imageUrl))))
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

const cachedFeatured = unstable_cache(queryFeatured, ['featured-v33'], { revalidate: PUBLIC_REVALIDATE_SECONDS, tags: [PUBLIC_EVENT_TAG] })

// Last-good stale serve (RED 801 M2, bounded RED 802 L3):
// if a cold fill fails, an instance that served this
// city/day within the last 30 minutes serves that body
// with no-store headers (never edge-cached past recovery)
// and records its sponsored impressions toward campaign
// caps exactly as a fresh serve does. Older last-good is
// evicted, never served; a first-ever fill with no
// last-good still 500s honestly.
const lastGoodFeatured = new LastGoodStore<FeaturedBody>()

export async function GET(req: NextRequest) {
  try {
    const parsedQuery = parseSchema(cityQuery, { city: req.nextUrl.searchParams.get('city') })
    if (!parsedQuery.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const city = parsedQuery.data.city ?? ''
    const validCity = CITY_NAMES.includes(city) ? city : ''
    const day = sydneyToday().toISOString().slice(0, 10)
    const { body, stale } = await serveFeatured({
      load: () => cachedFeatured(validCity, day),
      store: lastGoodFeatured,
      key: `${validCity}|${day}`,
      recordImpressions: (campaignIds) => recordImpressions(campaignIds, 'FEATURED'),
    })
    return NextResponse.json(body, {
      headers: stale
        ? { 'cache-control': 'no-store' }
        : publicCacheHeaders(PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS),
    })
  } catch (e: any) {
    console.error('featured error', e?.message)
    return NextResponse.json({ items: [] }, { status: 500 })
  }
}

// Explicit OPTIONS 405: this GET records sponsored impressions,
// so it is not a declared public read; the framework default
// OPTIONS must not carry a public cache header for it.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
