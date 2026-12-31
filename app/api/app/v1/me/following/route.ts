import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import { publicPromoterPayload, resolvePublicPromoter } from '@/lib/app-follows'
import { PUBLIC_EVENT_AND } from '@/lib/community-shared'
import { sydneyToday } from '@/lib/event-store'
import { organiserNameClaimed } from '@/lib/event-overrides'
import { isPastEvent } from '@/lib/seo'
import { venueKey } from '@/lib/together'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function json(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, { status: init?.status, headers: NO_STORE })
}

const NEXT_EVENT_SELECT = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true,
  allDay: true, startsAt: true, endsAt: true, venueName: true, suburb: true,
  city: true, imageUrl: true, promoterId: true, venueId: true,
} as const

type NextEventRow = {
  id: string
  title: string
  date: Date
  endDate: Date | null
  time: string | null
  endTime: string | null
  allDay: boolean
  startsAt: Date | null
  endsAt: Date | null
  venueName: string
  suburb: string | null
  city: string
  imageUrl: string | null
  promoterId: string | null
  venueId: string | null
}

function nextEventSummary(event: NextEventRow | undefined) {
  if (!event) return null
  return {
    id: event.id,
    title: event.title,
    date: event.date.toISOString(),
    endDate: event.endDate?.toISOString() ?? null,
    time: event.time,
    endTime: event.endTime,
    venueName: event.venueName,
    suburb: event.suburb,
    city: event.city,
    imageUrl: event.imageUrl,
  }
}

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
 * when one is coming up. Reading your own follows is never
 * age-gated.
 */
export async function GET(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return json({ error: 'Please sign in to do that.', code: 'unauthorized' }, { status: 401 })

  const [promoterRows, venueRows] = await Promise.all([
    prisma.promoterFollow.findMany({
      where: { followerId: me.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { promoterId: true },
    }),
    prisma.venueFollow.findMany({
      where: { userId: me.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { venueKey: true, venueName: true, city: true },
    }),
  ])

  const promoters = (
    await Promise.all(promoterRows.map((row) => resolvePublicPromoter(prisma, row.promoterId)))
  ).filter((row): row is NonNullable<typeof row> => !!row)
  const promoterIds = promoters.map((p) => p.id)

  const venueRecords = venueRows.length
    ? await prisma.venue.findMany({
        where: {
          OR: [
            { key: { in: venueRows.map((row) => row.venueKey) } },
            { name: { in: [...new Set(venueRows.map((row) => row.venueName))] } },
          ],
        },
        select: { id: true, key: true, name: true, city: true, logoUrl: true, photos: true },
      })
    : []
  const venueByFollowKey = new Map<string, (typeof venueRecords)[number]>()
  for (const record of venueRecords) {
    venueByFollowKey.set(record.key, record)
    venueByFollowKey.set(venueKey(record.name, record.city), record)
  }
  const venues = venueRows.map((row) => {
    const record = venueByFollowKey.get(row.venueKey) ?? null
    return {
      id: record?.id ?? null,
      name: record?.name ?? row.venueName,
      city: record?.city ?? row.city,
      imageUrl: record?.logoUrl ?? record?.photos?.[0] ?? null,
      following: true as const,
      venueId: record?.id ?? null,
    }
  })
  const venueIds = [...new Set(venues.map((v) => v.venueId).filter(Boolean) as string[])]

  const upcoming =
    promoterIds.length || venueIds.length
      ? await prisma.event.findMany({
          where: {
            AND: [
              ...PUBLIC_EVENT_AND,
              { duplicateOfId: null, status: { not: 'CANCELLED' }, date: { gte: sydneyToday() } },
              {
                OR: [
                  ...(promoterIds.length ? [{ promoterId: { in: promoterIds } }] : []),
                  ...(venueIds.length ? [{ venueId: { in: venueIds } }] : []),
                ],
              },
            ],
          },
          orderBy: [{ date: 'asc' }, { time: 'asc' }],
          take: 300,
          select: NEXT_EVENT_SELECT,
        })
      : []
  const live = (upcoming as NextEventRow[]).filter((event) => !isPastEvent(event))
  const nextByPromoter = new Map<string, NextEventRow>()
  const nextByVenue = new Map<string, NextEventRow>()
  for (const event of live) {
    if (event.promoterId && !nextByPromoter.has(event.promoterId)) {
      nextByPromoter.set(event.promoterId, event)
    }
    if (event.venueId && !nextByVenue.has(event.venueId)) {
      nextByVenue.set(event.venueId, event)
    }
  }

  const [claimedFlags, followerCounts] = await Promise.all([
    Promise.all(promoters.map((p) => organiserNameClaimed(p.id))),
    promoterIds.length
      ? prisma.promoterFollow.groupBy({
          by: ['promoterId'],
          where: { promoterId: { in: promoterIds } },
          _count: { _all: true },
        })
      : Promise.resolve([]),
  ])
  const followersById = new Map(followerCounts.map((row) => [row.promoterId, row._count._all]))

  return json({
    promoters: promoters.map((promoter, index) => ({
      ...publicPromoterPayload(promoter, {
        claimed: claimedFlags[index],
        followers: followersById.get(promoter.id) ?? 0,
        following: true,
      }),
      nextEvent: nextEventSummary(nextByPromoter.get(promoter.id)),
    })),
    venues: venues.map(({ venueId, ...venue }) => ({
      ...venue,
      nextEvent: nextEventSummary(venueId ? nextByVenue.get(venueId) : undefined),
    })),
  })
}
