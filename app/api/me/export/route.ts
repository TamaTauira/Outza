import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { buildConsumerExport, secretKeyPaths } from '@/lib/account-data'

export const dynamic = 'force-dynamic'

const EVENT_SELECT = {
  id: true, title: true, date: true, time: true, venueName: true, suburb: true,
  city: true, category: true, isFree: true, price: true, ticketUrl: true, sourceUrl: true,
} as const

/** Downloads the signed-in account's own data as JSON: profile, saves, attendances, collections, itinerary, own listings, Together plans and follows. */
export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()

  const [user, saved, attending, collections, itinerary, localListings, communityListings, plans, venueFollows, promoterFollows] =
    await Promise.all([
      prisma.user.findUnique({
        where: { id: me.id },
        select: {
          id: true, name: true, email: true, emailVerified: true, role: true, orgName: true,
          bio: true, website: true, homeCity: true, homePostcode: true, birthYear: true,
          preferredCategories: true, preferredCities: true, emailOptIn: true, emailFrequency: true,
          reminderOptIn: true, createdAt: true, updatedAt: true,
        },
      }),
      prisma.savedEvent.findMany({ where: { userId: me.id }, orderBy: { createdAt: 'desc' }, include: { event: { select: EVENT_SELECT } } }),
      prisma.attendance.findMany({ where: { userId: me.id }, orderBy: { createdAt: 'desc' }, include: { event: { select: EVENT_SELECT } } }),
      prisma.userCollection.findMany({ where: { userId: me.id }, orderBy: { createdAt: 'asc' } }),
      prisma.userItinerary.findUnique({ where: { userId: me.id } }),
      prisma.localListing.findMany({ where: { userId: me.id }, orderBy: { createdAt: 'desc' } }),
      prisma.event.findMany({
        where: {
          communityKey: { not: null },
          OR: [{ promoterId: me.id }, { contactEmail: me.email.toLowerCase() }],
        },
        orderBy: { createdAt: 'desc' },
      }),
      prisma.togetherPlan.findMany({
        where: { OR: [{ creatorId: me.id }, { members: { some: { userId: me.id } } }] },
        orderBy: { createdAt: 'desc' },
        include: { items: true, members: true },
      }),
      prisma.venueFollow.findMany({ where: { userId: me.id }, orderBy: { createdAt: 'desc' } }),
      prisma.promoterFollow.findMany({ where: { followerId: me.id }, orderBy: { createdAt: 'desc' } }),
    ])
  if (!user) return unauthorized()

  const body = buildConsumerExport({
    exportedAt: new Date(),
    user,
    savedEvents: saved,
    attendances: attending,
    collections,
    itinerary,
    localListings: localListings as unknown as Record<string, unknown>[],
    communityListings: communityListings as unknown as Record<string, unknown>[],
    togetherPlans: plans as unknown as Record<string, unknown>[],
    venueFollows,
    promoterFollows,
  })

  // Belt and braces: the builder picks fields explicitly, but if a secret
  // field ever slips into the payload the export fails closed with no data.
  if (secretKeyPaths(body).length > 0) {
    console.error('[export] secret field guard tripped; export withheld')
    return NextResponse.json({ error: 'Could not build your export' }, { status: 500 })
  }

  return new NextResponse(JSON.stringify(body, null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': 'attachment; filename="vibepeep-data-export.json"',
      'cache-control': 'no-store',
    },
  })
}
