import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import { compareNextEventCandidates, nextEventEligibility, nextEventPayload, publicPromoterPayload, safeHttpUrl, type NextEventRow } from '@/lib/app-follows'
import { isPublicPromoterProfile, publicFollowerFilter, publicListingFilter } from '@/lib/public-promoter'
import { PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE } from '@/lib/community-shared'
import { sydneyToday } from '@/lib/event-store'
import { cityDef } from '@/lib/cities'
import { cityToday } from '@/lib/seo'
import { organiserNamesClaimed } from '@/lib/event-overrides'
import { venueKey } from '@/lib/together'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }
const LIST_CAP = 100

function json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  return NextResponse.json(body, { status: init?.status, headers: { ...NO_STORE, ...init?.headers } })
}

const NEXT_EVENT_SELECT = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true,
  allDay: true, startsAt: true, endsAt: true, venueName: true, venueAddress: true, description: true, organiserName: true,
  suburb: true, city: true, imageUrl: true, promoterId: true, venueId: true,
  // Community redaction fields: a community listing's promoterId is
  // its submitter, so its next event is shaped by
  // redactCommunityPublic (nextEventPayload) before it can surface.
  communityKey: true, locationVisibility: true, childrenInImage: true,
  imageKidSafe: true, communityFlags: true,
} as const

/**
 * The signed-in person's followed promoters and venues for the
 * native app — the two web follow tables read back together.
 * Promoters appear only while their profile is public (the same
 * judgement as the public page; a promoter who left the directory
 * drops out here rather than leaking a personal name). Venue
 * follows are name/city-keyed rows on the web, so a followed venue
 * with no venue record still lists by its stored name with a null
 * id — honest, and unfollowable from the venue page only when a
 * record exists. Each entry carries its next public event summary
 * when one is coming up, shaped by the board's public rules
 * (private-gathering holdback, community redaction). Reading your
 * own follows is never age-gated. Lists cap at 100 with honest
 * totals/truncation flags alongside.
 */
export async function GET(req: Request) {
  try {
    return await get(req)
  } catch (err) {
    console.error('[app following] failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.', code: 'internal_error' }, { status: 500 })
  }
}

export async function POST() {
  return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 })
}

async function get(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return json({ error: 'Please sign in to do that.', code: 'unauthorized' }, { status: 401 })

  const [promoterRows, venueRows, promoterTotal, venueTotal] = await Promise.all([
    prisma.promoterFollow.findMany({
      where: { followerId: me.id },
      orderBy: [{ createdAt: 'desc' }, { promoterId: 'asc' }],
      take: LIST_CAP + 1,
      select: { promoterId: true },
    }),
    prisma.venueFollow.findMany({
      where: { userId: me.id },
      orderBy: [{ createdAt: 'desc' }, { venueKey: 'asc' }],
      take: LIST_CAP + 1,
      select: { venueKey: true, venueName: true, city: true },
    }),
    prisma.promoterFollow.count({ where: { followerId: me.id } }),
    prisma.venueFollow.count({ where: { userId: me.id } }),
  ])
  const promotersTruncated = promoterRows.length > LIST_CAP
  const venuesTruncated = venueRows.length > LIST_CAP
  const promoterPage = promoterRows.slice(0, LIST_CAP)
  const venuePage = venueRows.slice(0, LIST_CAP)

  // The public judgement, batched: same predicate as the organiser
  // page (lib/public-promoter), two queries however long the list is.
  const followedIds = promoterPage.map((row) => row.promoterId)
  const [promoterUsers, publishedCounts] = followedIds.length
    ? await Promise.all([
        prisma.user.findMany({
          where: { id: { in: followedIds }, role: 'PROMOTER' },
          select: {
            id: true, name: true, orgName: true, email: true, bio: true,
            website: true, image: true, homeCity: true,
          },
        }),
        prisma.event.groupBy({
          by: ['promoterId'],
          where: { promoterId: { in: followedIds }, ...publicListingFilter() },
          _count: { _all: true },
        }),
      ])
    : [[], []]
  const publishedById = new Map(
    publishedCounts.map((row) => [row.promoterId, row._count._all]),
  )
  const promoterById = new Map(promoterUsers.map((user) => [user.id, user]))
  const promoters = followedIds.flatMap((id) => {
    const user = promoterById.get(id)
    if (!user) return []
    if (!isPublicPromoterProfile({
      orgName: user.orgName, name: user.name, email: user.email,
      publishedListings: publishedById.get(id) ?? 0,
    })) return []
    return [{
      id: user.id, orgName: user.orgName, bio: user.bio,
      website: user.website, image: user.image, homeCity: user.homeCity,
    }]
  })
  const promoterIds = promoters.map((p) => p.id)

  const venueRecords = venuePage.length
    ? await prisma.venue.findMany({
        where: {
          OR: [
            { key: { in: venuePage.map((row) => row.venueKey) } },
            { name: { in: [...new Set(venuePage.map((row) => row.venueName))] } },
          ],
        },
        // Deterministic: on a key/name collision the first record by
        // id wins, every time, rather than whichever row the
        // database happened to return first.
        orderBy: { id: 'asc' },
        select: { id: true, key: true, name: true, city: true, logoUrl: true, photos: true },
      })
    : []
  const venueByFollowKey = new Map<string, (typeof venueRecords)[number]>()
  for (const record of venueRecords) {
    if (!venueByFollowKey.has(record.key)) venueByFollowKey.set(record.key, record)
    const nameKey = venueKey(record.name, record.city)
    if (!venueByFollowKey.has(nameKey)) venueByFollowKey.set(nameKey, record)
  }
  // Name-only fallback must agree on city when the follow carries
  // one, so a same-named venue in another city never binds. A
  // renamed venue's old row matches neither key nor name: it lists
  // by its stored name with id null (unfollowable by name/key),
  // rather than silently attaching to a different venue.
  const seenVenue = new Set<string>()
  const venues = venuePage.flatMap((row) => {
    let record = venueByFollowKey.get(row.venueKey) ?? null
    if (record && row.city && record.city.toLowerCase() !== row.city.toLowerCase()
      && record.key !== row.venueKey) {
      record = null
    }
    const dedupeKey = record ? `id:${record.id}` : `key:${row.venueKey}`
    if (seenVenue.has(dedupeKey)) return []
    seenVenue.add(dedupeKey)
    return [{
      id: record?.id ?? null,
      name: record?.name ?? row.venueName,
      city: record?.city ?? row.city,
      imageUrl: safeHttpUrl(record?.logoUrl ?? record?.photos?.[0] ?? null),
      following: true as const,
      venueId: record?.id ?? null,
    }]
  })
  const venueIds = [...new Set(venues.map((v) => v.venueId).filter(Boolean) as string[])]

  // Next-event candidates: the board's date eligibility, not a bare
  // date floor — past rows cannot consume the window, a multi-day
  // event still inside its span qualifies, and the floor reaches a
  // day behind Sydney so a Perth/Darwin event still on its local
  // today is not cut (shaping then judges each row exactly).
  const today = sydneyToday()
  const floor = new Date(today.getTime() - 86_400_000)
  // Upcoming and ongoing candidates are gathered in separate
  // windows per kind, so a long tail of already-ongoing rows can
  // never consume the cap before the sort and starve the upcoming
  // next event (the declared ordering puts upcoming first).
  // Declared bound: within a kind and window, the soonest 1000
  // candidates are judged.
  const candidateWhere = (target: object, window: 'upcoming' | 'ongoing') => ({
    AND: [
      ...PUBLIC_EVENT_AND,
      { duplicateOfId: null, AND: [NOT_CANCELLED_STATUS_WHERE] },
      nextEventEligibility(floor),
      window === 'upcoming' ? { date: { gte: floor } } : { date: { lt: floor } },
      target,
    ],
  })
  // No lexical time in the capped order: '9:00' sorts after
  // '10:00' as text and the take would starve it. Date, then the
  // true start instant, then id; shaping re-sorts by minutes.
  const candidateOrder = [{ date: 'asc' as const }, { startsAt: { sort: 'asc' as const, nulls: 'last' as const } }, { id: 'asc' as const }]
  const gather = (target: object | null) => target
    ? Promise.all((['upcoming', 'ongoing'] as const).map((window) => prisma.event.findMany({
        where: candidateWhere(target, window),
        orderBy: candidateOrder,
        take: 1000,
        select: NEXT_EVENT_SELECT,
      }))).then(([upcomingRows, ongoingRows]) => [...upcomingRows, ...ongoingRows])
    : Promise.resolve([])
  const [promoterCandidates, venueCandidates] = await Promise.all([
    gather(promoterIds.length ? { promoterId: { in: promoterIds } } : null),
    gather(venueIds.length ? { venueId: { in: venueIds } } : null),
  ])
  // Declared ordering: upcoming (date reaches the event's own city
  // today) before already ongoing from an earlier date; ongoing is
  // the fallback.
  // City today is judged once per city for the whole sort: a
  // midnight rollover mid-comparison must not flip buckets
  // between comparisons and break the ordering's transitivity.
  const cityTodayCache = new Map<string, Date>()
  const cityTodayDate = (city: string | null | undefined) => {
    const key = city || 'Sydney'
    let hit = cityTodayCache.get(key)
    if (!hit) {
      hit = new Date(`${cityToday(cityDef(key))}T00:00:00.000Z`)
      cityTodayCache.set(key, hit)
    }
    return hit
  }
  const upcoming = [...promoterCandidates, ...venueCandidates].sort((a, b) => compareNextEventCandidates(a, b, cityTodayDate))
  // First candidate per target that survives public shaping; a
  // held-back or hidden row never blocks the real next event.
  const nextByPromoter = new Map<string, ReturnType<typeof nextEventPayload>>()
  const nextByVenue = new Map<string, ReturnType<typeof nextEventPayload>>()
  for (const event of upcoming as NextEventRow[]) {
    const promoterDone = !event.promoterId || nextByPromoter.has(event.promoterId)
    const venueDone = !event.venueId || nextByVenue.has(event.venueId)
    if (promoterDone && venueDone) continue
    const shaped = nextEventPayload(event)
    if (!shaped) continue
    if (event.promoterId && !nextByPromoter.has(event.promoterId)) {
      nextByPromoter.set(event.promoterId, shaped)
    }
    if (event.venueId && !nextByVenue.has(event.venueId)) {
      nextByVenue.set(event.venueId, shaped)
    }
  }

  const [claimed, followerCounts] = await Promise.all([
    organiserNamesClaimed(promoterIds),
    promoterIds.length
      ? prisma.promoterFollow.groupBy({
          by: ['promoterId'],
          where: { promoterId: { in: promoterIds }, ...publicFollowerFilter() },
          _count: { _all: true },
        })
      : Promise.resolve([]),
  ])
  const followersById = new Map(followerCounts.map((row) => [row.promoterId, row._count._all]))

  return json({
    promoters: promoters.map((promoter) => ({
      ...publicPromoterPayload(promoter, {
        claimed: claimed.has(promoter.id),
        followers: followersById.get(promoter.id) ?? 0,
        following: true,
      }),
      nextEvent: nextByPromoter.get(promoter.id) ?? null,
    })),
    venues: venues.map(({ venueId, ...venue }) => ({
      ...venue,
      nextEvent: venueId ? nextByVenue.get(venueId) ?? null : null,
    })),
    totals: { promoters: promoterTotal, venues: venueTotal },
    truncated: { promoters: promotersTruncated, venues: venuesTruncated },
  })
}

// Explicit 405s: the framework default carries a public cache header.
export async function PUT() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function PATCH() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function DELETE() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function OPTIONS() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD' } }) }
