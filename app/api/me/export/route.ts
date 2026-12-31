import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { buildConsumerExport, NEWSLETTER_CLICKS_PER_SEND_CAP, secretKeyPaths } from '@/lib/account-data'
import { COMMUNITY_REDACTION_SELECT, redactCommunityPublic, savedRowTombstoned } from '@/lib/community-shared'

export const dynamic = 'force-dynamic'

const EVENT_SELECT = {
  id: true, title: true, date: true, time: true, venueName: true, venueAddress: true, suburb: true,
  description: true, imageUrl: true, latitude: true, longitude: true,
  city: true, category: true, isFree: true, price: true, ticketUrl: true, sourceUrl: true,
  deletedAt: true, approvalState: true, hidden: true, moderationStatus: true, status: true, duplicateOfId: true,
  ...COMMUNITY_REDACTION_SELECT,
} as const

type ExportEvent = {
  id: string; title: string; date: Date; time: string | null; venueName: string; venueAddress: string | null
  suburb: string | null; description: string | null; imageUrl: string | null; latitude: number | null; longitude: number | null
  city: string; category: string; isFree: boolean; price: string | null; ticketUrl: string | null; sourceUrl: string | null
  deletedAt: Date | null; approvalState: string | null; hidden: boolean; moderationStatus: string | null
  status: string | null; duplicateOfId: string | null
  communityKey: string | null; locationVisibility: string | null; childrenInImage: boolean; imageKidSafe: boolean; communityFlags: string[]
}

/** Export shape: tombstoned rows collapse, community rows redact (H3). */
function exportEvent(ev: ExportEvent) {
  if (savedRowTombstoned(ev)) {
    return {
      id: ev.id, title: 'Listing no longer available', date: ev.date, time: ev.time,
      venueName: '', suburb: null, city: null, category: '', isFree: false, price: null,
      ticketUrl: null, sourceUrl: null,
    }
  }
  const opened = redactCommunityPublic(ev)
  return {
    id: opened.id, title: opened.title, date: opened.date, time: opened.time,
    venueName: opened.venueName, suburb: opened.suburb, city: opened.city,
    category: opened.category, isFree: opened.isFree, price: opened.price,
    ticketUrl: opened.ticketUrl, sourceUrl: opened.sourceUrl,
  }
}

/**
 * Caps for the unbounded history lists. Each capped section also
 * carries its full row count, so a truncated export says so plainly
 * instead of silently dropping history.
 */
const CAPS = {
  eventSignals: 1000,
  newsletterSends: 200,
  termsAcceptances: 500,
  reports: 200,
  suggestions: 200,
} as const

/** Downloads the signed-in account's own data as JSON: profile (including the vibe profile), saves, attendances, collections, itinerary, own listings, Together plans, follows, event-signal activity, newsletter send/click history, terms acceptances, and reports and suggestions filed. */
export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()

  const [
    user, saved, attending, collections, itinerary, localListings, communityListings, plans, venueFollows, promoterFollows,
    eventSignals, eventSignalsTotal,
    newsletterSends, newsletterSendsTotal, newsletterClicksTotal,
    termsAcceptances, termsAcceptancesTotal,
    eventReports, eventReportsTotal,
    localListingReports, localListingReportsTotal,
    venueEventReports, venueEventReportsTotal,
    suggestions, suggestionsTotal,
  ] = await Promise.all([
    prisma.user.findUnique({
      where: { id: me.id },
      select: {
        id: true, name: true, email: true, emailVerified: true, role: true, orgName: true,
        bio: true, website: true, homeCity: true, homePostcode: true, birthYear: true,
        preferredCategories: true, preferredCities: true, vibeProfile: true,
        emailOptIn: true, emailFrequency: true,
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
    // Activity/history completion. Every query is scoped to this
    // account's id — reports and suggestions filed as a guest under a
    // typed email are NOT matched by email here, because that address
    // was never verified as this account's.
    prisma.eventSignal.findMany({
      where: { userId: me.id },
      orderBy: { createdAt: 'desc' },
      take: CAPS.eventSignals,
      select: { kind: true, eventId: true, createdAt: true, event: { select: { title: true } } },
    }),
    prisma.eventSignal.count({ where: { userId: me.id } }),
    prisma.newsletterSend.findMany({
      where: { userId: me.id },
      orderBy: { sentAt: 'desc' },
      take: CAPS.newsletterSends,
      select: {
        id: true, city: true, edition: true, subject: true, status: true,
        sentAt: true, openedAt: true, eventIds: true,
        clicks: {
          orderBy: { createdAt: 'asc' },
          take: NEWSLETTER_CLICKS_PER_SEND_CAP,
          select: { eventId: true, placement: true, target: true, category: true, createdAt: true },
        },
        _count: { select: { clicks: true } },
      },
    }),
    prisma.newsletterSend.count({ where: { userId: me.id } }),
    prisma.newsletterClick.count({ where: { send: { userId: me.id } } }),
    prisma.termsAcceptance.findMany({
      where: { userId: me.id },
      orderBy: { createdAt: 'desc' },
      take: CAPS.termsAcceptances,
      select: { doc: true, version: true, context: true, createdAt: true },
    }),
    prisma.termsAcceptance.count({ where: { userId: me.id } }),
    prisma.eventReport.findMany({
      where: { userId: me.id },
      orderBy: { createdAt: 'desc' },
      take: CAPS.reports,
      select: {
        id: true, eventId: true, reason: true, details: true, status: true,
        createdAt: true, resolvedAt: true, event: { select: { title: true } },
      },
    }),
    prisma.eventReport.count({ where: { userId: me.id } }),
    prisma.localListingReport.findMany({
      where: { userId: me.id },
      orderBy: { createdAt: 'desc' },
      take: CAPS.reports,
      select: {
        id: true, listingId: true, reason: true, details: true, status: true,
        createdAt: true, resolvedAt: true, listing: { select: { title: true } },
      },
    }),
    prisma.localListingReport.count({ where: { userId: me.id } }),
    prisma.venueEventReport.findMany({
      where: { reporterUserId: me.id },
      orderBy: { createdAt: 'desc' },
      take: CAPS.reports,
      select: {
        id: true, venueId: true, eventId: true, reason: true, details: true,
        status: true, createdAt: true, reviewedAt: true,
      },
    }),
    prisma.venueEventReport.count({ where: { reporterUserId: me.id } }),
    prisma.suggestion.findMany({
      where: { userId: me.id },
      orderBy: { createdAt: 'desc' },
      take: CAPS.suggestions,
      select: { id: true, message: true, role: true, createdAt: true },
    }),
    prisma.suggestion.count({ where: { userId: me.id } }),
  ])
  if (!user) return unauthorized()

  const body = buildConsumerExport({
    exportedAt: new Date(),
    user,
    savedEvents: saved.map((row) => ({ ...row, event: exportEvent(row.event as ExportEvent) })),
    attendances: attending.map((row) => ({ ...row, event: exportEvent(row.event as ExportEvent) })),
    collections,
    itinerary,
    localListings: localListings as unknown as Record<string, unknown>[],
    communityListings: communityListings as unknown as Record<string, unknown>[],
    togetherPlans: plans as unknown as Record<string, unknown>[],
    venueFollows,
    promoterFollows,
    eventSignals: eventSignals.map((s) => ({ kind: s.kind, eventId: s.eventId, eventTitle: s.event.title, createdAt: s.createdAt })),
    eventSignalsTotal,
    newsletterSends: newsletterSends.map((s) => ({ ...s, clicksTotal: s._count.clicks })),
    newsletterSendsTotal,
    newsletterClicksTotal,
    termsAcceptances,
    termsAcceptancesTotal,
    eventReports: eventReports.map((r) => ({
      id: r.id, eventId: r.eventId, eventTitle: r.event.title, reason: r.reason,
      details: r.details, status: r.status, createdAt: r.createdAt, resolvedAt: r.resolvedAt,
    })),
    eventReportsTotal,
    localListingReports: localListingReports.map((r) => ({
      id: r.id, listingId: r.listingId, listingTitle: r.listing.title, reason: r.reason,
      details: r.details, status: r.status, createdAt: r.createdAt, resolvedAt: r.resolvedAt,
    })),
    localListingReportsTotal,
    venueEventReports,
    venueEventReportsTotal,
    suggestions,
    suggestionsTotal,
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

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
