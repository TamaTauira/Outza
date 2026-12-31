import { NextResponse } from 'next/server'
import crypto from 'crypto'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized, forbidden, isPromoter } from '@/lib/session'
import { makeSeriesKey } from '@/lib/event-store'
import { NOT_CANCELLED_STATUS_WHERE } from '@/lib/community-shared'
import { isSameEvent } from '@/lib/quality'
import { queueEventImage } from '@/lib/images/runner'
import { firstListingHoldApplies, listingHiddenOnCreate, parsePromoterListing, priorLiveListingWhere } from '@/lib/promoter-listing'
import { queueHeldEventItem } from '@/lib/ops/queue'
import { resolveListingPlace } from '@/lib/venue-place'
import { unverifiedGate, ageDeclarationGate } from '@/lib/account-flow'
import { listingWriteNeedsVerification } from '@/lib/account-trust'
import { gatePromoterEventCounters } from '@/lib/promoter-events-payload'

export const dynamic = 'force-dynamic'

const eventSelect = {
  id: true, title: true, date: true, endDate: true, time: true, endTime: true, venueName: true, venueAddress: true,
  suburb: true, city: true, price: true, isFree: true, category: true, subTags: true, isLGBTI: true, source: true,
  views: true, ticketClicks: true, ticketUrl: true, imageUrl: true, description: true, organiserName: true, organiserUrl: true,
        accessibilityInfo: true, ageRestriction: true, transportInfo: true, capacity: true, organiserEditedAt: true, status: true, hidden: true, moderationStatus: true,
  referrals: { select: { source: true, count: true } },
  promotions: { orderBy: { createdAt: 'desc' as const }, select: { id: true, tier: true, days: true, orderId: true, status: true, amountCents: true, paymentMode: true, startsAt: true, endsAt: true, createdAt: true } },
  _count: { select: { savedBy: true, attendees: true } },
}

/** The promoter's events, pending claims (event claims, plus a count of pending venue claims), Pro status and billing (campaigns, Pro and local ads). */
export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) return forbidden()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const [events, user, passes, ads, claims, pendingEventClaims, pendingVenueClaims] = await Promise.all([
    prisma.event.findMany({
      where: { promoterId: me.id },
      orderBy: { date: 'asc' },
      select: eventSelect,
    }),
    prisma.user.findUnique({ where: { id: me.id }, select: { proUntil: true, orgName: true, name: true, homeCity: true, weeklyReport: true, lastReportAt: true, bio: true, website: true, image: true } }),
    prisma.proPass.findMany({ where: { userId: me.id, status: { not: 'PENDING' } }, orderBy: { createdAt: 'desc' }, take: 24, select: { id: true, status: true, amountCents: true, paymentMode: true, endsAt: true, createdAt: true } }),
    prisma.localAd.findMany({
      where: { promoterId: me.id, status: { not: 'PENDING' } },
      orderBy: { createdAt: 'desc' },
      take: 24,
      select: { id: true, status: true, amountCents: true, paymentMode: true, endsAt: true, createdAt: true, businessName: true, event: { select: { title: true } } },
    }),
    prisma.eventClaim.findMany({
      where: { userId: me.id, status: { in: ['PENDING', 'REJECTED'] } },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, status: true, createdAt: true, reviewNote: true, event: { select: { id: true, title: true, date: true, city: true, venueName: true } } },
    }),
    // Every pending event claim, not just the recent-20 window above: the
    // dashboard's Intelligence empty state keys off this list, and a
    // pending claim older than twenty decided ones must still count.
    prisma.eventClaim.findMany({
      where: { userId: me.id, status: 'PENDING' },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: { id: true, status: true, createdAt: true, reviewNote: true, event: { select: { id: true, title: true, date: true, city: true, venueName: true } } },
    }),
    // A count only, and guarded: this cosmetic signal must never take the
    // whole dashboard down with it. DISPUTE counts as still in review —
    // the claim is undecided, so its owner is still waiting.
    prisma.venueClaimRequest.count({ where: { claimantUserId: me.id, status: { in: ['PENDING', 'DISPUTE'] } } })
      .catch((err) => { console.error('pending venue claims failed', (err as Error)?.message); return 0 }),
  ])
  // H5 (audit v4, fix round 2): the payload itself is gated, not just the
  // dashboard's display. Views/ticket clicks leave the server only for
  // events unlocked under the reach loader's rule (lib/promoter-events-
  // payload.ts): Promoter Pro on (or an admin), or a Campaign in
  // ACTIVE/EXPIRED/PAUSED, or a Promotion in ACTIVE/EXPIRED on the event.
  // The campaign lookup is guarded the way the reach loader guards it —
  // if the Campaign table cannot be read, promotions and Pro still gate
  // correctly and the dashboard still loads.
  const campaignRows = await prisma.campaign.findMany({
    where: { promoterId: me.id, status: { in: ['ACTIVE', 'EXPIRED', 'PAUSED'] } },
    select: { eventId: true },
  }).catch((err) => {
    console.error('promoter campaign unlock lookup failed', (err as Error)?.message)
    return [] as { eventId: string }[]
  })
  const gatedEvents = gatePromoterEventCounters(events, {
    pro: me.role === 'ADMIN' || (!!user?.proUntil && user.proUntil > new Date()),
    campaignEventIds: new Set(campaignRows.map((row) => row.eventId)),
  })
  const ids = events.map((event) => event.id)
  const reactionCounts = new Map<string, number>()
  if (ids.length) {
    try {
      const grouped = await prisma.eventReaction.groupBy({
        by: ['eventId'],
        where: { eventId: { in: ids }, kind: { not: 'GOING' } },
        _count: { _all: true },
      })
      for (const row of grouped) reactionCounts.set(row.eventId, row._count._all)
    } catch (err) {
      const code = (err as { code?: string })?.code
      if (code !== 'P2021' && code !== 'P2022') console.error('promoter reactions failed', (err as Error)?.message)
    }
  }
  return NextResponse.json({
    events: gatedEvents.map((event) => ({ ...event, reactionCount: reactionCounts.get(event.id) ?? 0 })),
    claims,
    pendingEventClaims,
    pendingVenueClaims,
    ads,
    account: {
      proUntil: user?.proUntil ?? null,
      pro: !!user?.proUntil && user.proUntil > new Date(),
      displayName: user?.orgName || user?.name || '',
      homeCity: user?.homeCity ?? 'Sydney',
      weeklyReport: !!user?.weeklyReport,
      lastReportAt: user?.lastReportAt ?? null,
      bio: user?.bio ?? '',
      website: user?.website ?? '',
      image: user?.image ?? '',
    },
    passes,
  })
}

/** Create a new event owned by the promoter */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) return forbidden()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const b = await req.json().catch(() => ({}))
  // The verification gate bites on publishing, not on saving a draft: a
  // create without publish is stored hidden, off the public board.
  if (listingWriteNeedsVerification({ publish: b.publish })) {
    const gate = await unverifiedGate(me.id)
    if (gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
  }
  const parsed = parsePromoterListing(b)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const listing = parsed.listing
  const day = new Date(`${listing.date}T00:00:00.000Z`)
  const sameDay = await prisma.event.findMany({
    where: { promoterId: me.id, city: listing.city, date: day, duplicateOfId: null, ...NOT_CANCELLED_STATUS_WHERE },
    select: { id: true, title: true, venueName: true, time: true, source: true },
    take: 30,
  })
  const dup = sameDay.find((e) => isSameEvent({ title: listing.title, venueName: listing.venueName, time: listing.time, source: 'promoter' }, e))
  if (dup) return NextResponse.json({ error: `This looks like “${dup.title}”, already on your dashboard for that day. Edit that listing instead of creating another.`, existingId: dup.id }, { status: 409 })

  const place = await resolveListingPlace({ venueAddress: listing.venueAddress, venueName: listing.venueName, city: listing.city })
  // First-listing hold (RT-C39): a promoter publishing with no
  // previously-live listing does not go public — the listing is held
  // for review and queued for the ops resolver at hold time. Drafts
  // skip the count entirely; they are already off the board.
  const priorLive = b.publish === true ? await prisma.event.count({ where: priorLiveListingWhere(me.id) }) : 0
  const holdFirst = firstListingHoldApplies(b.publish, priorLive)
  const event = await prisma.event.create({
    data: {
      title: listing.title,
      date: day,
      endDate: listing.endDate ? new Date(`${listing.endDate}T00:00:00.000Z`) : null,
      time: listing.time,
      endTime: listing.endTime,
      venueName: listing.venueName,
      venueAddress: listing.venueAddress,
      city: listing.city,
      category: listing.category,
      subTags: listing.subTags,
      isLGBTI: listing.isLGBTI,
      description: listing.description,
      price: listing.price,
      isFree: listing.isFree,
      priceMin: listing.priceMin,
      priceMax: listing.priceMax,
      ticketUrl: listing.ticketUrl,
      sourceUrl: listing.organiserUrl || listing.ticketUrl,
      imageUrl: listing.imageUrl,
      galleryUrls: listing.galleryUrls,
      organiserName: listing.organiserName,
      organiserUrl: listing.organiserUrl,
      accessibilityInfo: listing.accessibilityInfo,
      ageRestriction: listing.ageRestriction,
      transportInfo: listing.transportInfo,
      capacity: listing.capacity,
      suburb: place.suburb,
      latitude: place.lat,
      longitude: place.lng,
      source: 'promoter',
      sources: ['promoter'],
      hidden: holdFirst ? true : listingHiddenOnCreate(b.publish),
      ...(holdFirst ? { moderationStatus: 'review' } : {}),
      promoterId: me.id,
      lastVerifiedAt: new Date(),
      seriesKey: makeSeriesKey(listing.title, listing.venueName, listing.city),
      dedupeHash: `promoter-${crypto.randomUUID()}`,
    },
    select: { id: true, imageUrl: true },
  })
  if (event.imageUrl) queueEventImage(event.id)
  if (holdFirst) {
    await queueHeldEventItem({
      eventId: event.id,
      summary: `First listing held for review: ${listing.title.slice(0, 80)} (${listing.venueName}, ${listing.city})`,
    })
  }
  return NextResponse.json({ ok: true, id: event.id, ...(holdFirst ? { held: true } : {}) })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
