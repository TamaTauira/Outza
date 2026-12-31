import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { buildConsumerExport, NEWSLETTER_CLICKS_PER_SEND_CAP, secretKeyPaths } from '@/lib/account-data'
import { COMMUNITY_REDACTION_SELECT, isSchoolTreatmentRow, redactCommunityPublic, redactSchoolNames, savedRowTombstoned, stripStreetAddresses, titleHeldBack } from '@/lib/community-shared'
import { isDateStr, isTimeStr } from '@/lib/local-shared'
import { makeSnapshotJudge, SNAPSHOT_EVENT_SELECT, SNAPSHOT_LOCAL_SELECT, type CollectionSnapshot } from '@/lib/snapshot-judge'
import { cleanItineraryItems } from '@/lib/itinerary-sync'

export const dynamic = 'force-dynamic'

const EVENT_SELECT = {
  id: true, title: true, date: true, time: true, venueName: true, venueAddress: true, suburb: true,
  description: true, organiserName: true, organiserUrl: true, imageUrl: true, latitude: true, longitude: true,
  city: true, category: true, isFree: true, price: true, ticketUrl: true, sourceUrl: true,
  deletedAt: true, approvalState: true, hidden: true, moderationStatus: true, status: true, duplicateOfId: true,
  ...COMMUNITY_REDACTION_SELECT,
} as const

type ExportEvent = {
  id: string; title: string; date: Date; time: string | null; venueName: string; venueAddress: string | null
  suburb: string | null; description: string | null; organiserName: string | null; organiserUrl: string | null; imageUrl: string | null; latitude: number | null; longitude: number | null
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
  saved: 1000,
  attending: 1000,
  collections: 100,
  localListings: 500,
  communityListings: 500,
  plans: 200,
  follows: 1000,
  eventSignals: 1000,
  newsletterSends: 200,
  termsAcceptances: 500,
  reports: 200,
  suggestions: 200,
} as const

/** Downloads the signed-in account's own data as JSON: profile (including the vibe profile), saves, attendances, collections, itinerary, own listings, Together plans, follows, event-signal activity, newsletter send/click history, terms acceptances, and reports and suggestions filed. */
export async function GET() {
  return handleExportGet({ getSessionUser, prisma })
}

type ExportDeps = { getSessionUser: typeof getSessionUser; prisma: typeof prisma }
const defaultExportDeps: ExportDeps = { getSessionUser, prisma }

export async function handleExportGet(deps: ExportDeps = defaultExportDeps) {
  try {
    return await buildExport(deps)
  } catch (err) {
    console.error('Export failed:', err instanceof Error ? err.name : 'unknown') // name only: messages can carry PII (RED 795 M5)
    return NextResponse.json({ error: 'Could not build your export' }, { status: 500, headers: { 'cache-control': 'no-store' } })
  }
}

async function buildExport(deps: ExportDeps = defaultExportDeps) {
  const { prisma } = deps
  // No session is 401; an auth-store outage is 503, never a
  // signed-out answer that hides the outage (RED 795 M5).
  const { getSessionUser } = deps
  let me
  try { me = await getSessionUser() } catch {
    return NextResponse.json({ error: 'Sign-in is temporarily unavailable' }, { status: 503, headers: { 'cache-control': 'no-store' } })
  }
  if (!me) return unauthorized()

  const [
    user, saved, savedTotal, attending, attendingTotal, collections, collectionsTotal, itinerary, localListings, localListingsTotal, communityListings, communityListingsTotal, plans, plansTotal, venueFollows, venueFollowsTotal, promoterFollows, promoterFollowsTotal,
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
    prisma.savedEvent.findMany({ where: { userId: me.id }, orderBy: [{ createdAt: 'desc' }, { eventId: 'asc' }], take: CAPS.saved, include: { event: { select: EVENT_SELECT } } }),
    prisma.savedEvent.count({ where: { userId: me.id } }),
    prisma.attendance.findMany({ where: { userId: me.id }, orderBy: [{ createdAt: 'desc' }, { eventId: 'asc' }], take: CAPS.attending, include: { event: { select: EVENT_SELECT } } }),
    prisma.attendance.count({ where: { userId: me.id } }),
    prisma.userCollection.findMany({ where: { userId: me.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: CAPS.collections }),
    prisma.userCollection.count({ where: { userId: me.id } }),
    prisma.userItinerary.findUnique({ where: { userId: me.id } }),
    prisma.localListing.findMany({ where: { userId: me.id }, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }], take: CAPS.localListings }),
    prisma.localListing.count({ where: { userId: me.id } }),
    prisma.event.findMany({
      where: {
        communityKey: { not: null },
        OR: [{ promoterId: me.id }, { contactEmail: me.email.toLowerCase() }],
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: CAPS.communityListings,
    }),
    prisma.event.count({ where: { communityKey: { not: null }, OR: [{ promoterId: me.id }, { contactEmail: me.email.toLowerCase() }] } }),
    prisma.togetherPlan.findMany({
      where: { OR: [{ creatorId: me.id }, { members: { some: { userId: me.id } } }] },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: CAPS.plans,
      include: { items: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 200 }, members: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 100 }, _count: { select: { items: true, members: true } } },
    }),
    prisma.togetherPlan.count({ where: { OR: [{ creatorId: me.id }, { members: { some: { userId: me.id } } }] } }),
    prisma.venueFollow.findMany({ where: { userId: me.id }, orderBy: [{ createdAt: 'desc' }, { venueKey: 'asc' }], take: CAPS.follows }),
    prisma.venueFollow.count({ where: { userId: me.id } }),
    prisma.promoterFollow.findMany({ where: { followerId: me.id }, orderBy: [{ createdAt: 'desc' }, { promoterId: 'asc' }], take: CAPS.follows }),
    prisma.promoterFollow.count({ where: { followerId: me.id } }),
    // Activity/history completion. Every query is scoped to this
    // account's id — reports and suggestions filed as a guest under a
    // typed email are NOT matched by email here, because that address
    // was never verified as this account's.
    prisma.eventSignal.findMany({
      where: { userId: me.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: CAPS.eventSignals,
      select: { kind: true, eventId: true, createdAt: true, event: { select: { title: true, description: true, venueName: true, venueAddress: true, organiserName: true, communityKey: true, communityFlags: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, deletedAt: true, approvalState: true, hidden: true, moderationStatus: true, status: true, duplicateOfId: true } } },
    }),
    prisma.eventSignal.count({ where: { userId: me.id } }),
    prisma.newsletterSend.findMany({
      where: { userId: me.id },
      orderBy: [{ sentAt: 'desc' }, { id: 'asc' }],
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
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: CAPS.termsAcceptances,
      select: { doc: true, version: true, context: true, createdAt: true },
    }),
    prisma.termsAcceptance.count({ where: { userId: me.id } }),
    prisma.eventReport.findMany({
      where: { userId: me.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: CAPS.reports,
      select: {
        id: true, eventId: true, reason: true, details: true, status: true,
        createdAt: true, resolvedAt: true, event: { select: { title: true, description: true, venueName: true, venueAddress: true, organiserName: true, communityKey: true, communityFlags: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, deletedAt: true, approvalState: true, hidden: true, moderationStatus: true, status: true, duplicateOfId: true } },
      },
    }),
    prisma.eventReport.count({ where: { userId: me.id } }),
    prisma.localListingReport.findMany({
      where: { userId: me.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: CAPS.reports,
      select: {
        id: true, listingId: true, reason: true, details: true, status: true,
        createdAt: true, resolvedAt: true, listing: { select: { title: true, description: true, organiserName: true, address: true, status: true, duplicateOfId: true, expiresAt: true } },
      },
    }),
    prisma.localListingReport.count({ where: { userId: me.id } }),
    prisma.venueEventReport.findMany({
      where: { reporterUserId: me.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: CAPS.reports,
      select: {
        id: true, venueId: true, eventId: true, reason: true, details: true,
        status: true, createdAt: true, reviewedAt: true,
      },
    }),
    prisma.venueEventReport.count({ where: { reporterUserId: me.id } }),
    prisma.suggestion.findMany({
      where: { userId: me.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      take: CAPS.suggestions,
      select: { id: true, message: true, role: true, createdAt: true },
    }),
    prisma.suggestion.count({ where: { userId: me.id } }),
  ])
  if (!user) return unauthorized()

  // Snapshot sections judge against live rows (RED #789 M-D):
  // collections, itinerary stops and Together items are rebuilt
  // from public fields or tombstoned; unknown/local-unknown
  // fail closed. Custom itinerary stops are the account's own
  // words and keep them. Bounds: ids deduped and capped, lookup
  // errors tombstone instead of trusting stored snapshots.
  const snapshotOf = (raw: unknown): CollectionSnapshot | null => {
    if (!raw || typeof raw !== 'object') return null
    const e = raw as Record<string, unknown>
    if (typeof e.id !== 'string' || !/^[\w-]{1,160}$/.test(e.id)) return null
    const str = (v: unknown) => (typeof v === 'string' ? v : null)
    return {
      id: e.id, title: str(e.title) ?? '', date: isDateStr(e.date) ? e.date : '1970-01-01',
      time: isTimeStr(e.time) ? e.time : null, venueName: str(e.venueName) ?? '', suburb: str(e.suburb),
      city: str(e.city), category: str(e.category), imageUrl: str(e.imageUrl),
      isFree: e.isFree === true, price: str(e.price), href: str(e.href),
    }
  }
  const collectionSnapshots = collections.flatMap((c) => (Array.isArray(c.events) ? c.events.slice(0, 500) : []))
    .map(snapshotOf).filter((e): e is CollectionSnapshot => !!e)
  const itineraryItems = cleanItineraryItems(itinerary?.items)
  const planEventIds = plans.flatMap((plan) => plan.items.map((item) => item.eventId).filter((id): id is string => !!id))
  const allJudgeIds = [...new Set([
    ...collectionSnapshots.map((e) => e.id),
    ...itineraryItems.filter((item) => item.kind === 'event').map((item) => item.id),
    ...planEventIds,
  ])]
  const judgeIds = allJudgeIds.slice(0, 2000)
  // DB errors propagate (RED 791 M3): an outage must not mint a
  // full export of tombstones that reads as "everything pulled".
  const [judgeEvents, judgeLocals] = judgeIds.length ? await Promise.all([
    prisma.event.findMany({ where: { id: { in: judgeIds } }, select: SNAPSHOT_EVENT_SELECT }),
    prisma.localListing.findMany({ where: { id: { in: judgeIds } }, select: SNAPSHOT_LOCAL_SELECT }),
  ]) : [[], []]
  const judgeOne = makeSnapshotJudge(judgeEvents as never, judgeLocals as never)
  const judgeIdSet = new Set(judgeIds)
  const liveById = new Map((judgeEvents as { id: string }[]).map((e) => [e.id, e]))
  const judgedCollections = collections.map((c) => ({
    ...c,
    events: (Array.isArray(c.events) ? c.events.slice(0, 500) : []).map(snapshotOf)
      .filter((e): e is CollectionSnapshot => !!e)
      .map((e) => judgeIdSet.has(e.id) ? judgeOne(e) : { ...e, title: 'Listing no longer available', time: null, venueName: '', suburb: null, city: null, category: null, imageUrl: null, isFree: false, price: null, href: null }),
  }))
  const judgedItinerary = itinerary ? {
    ...itinerary,
    items: itineraryItems.map((item) => {
      if (item.kind === 'custom') return item
      const snap = snapshotOf(item)
      const judged = snap && judgeIdSet.has(item.id) ? judgeOne(snap) : null
      if (!judged || judged.title === 'Listing no longer available') {
        return { ...item, title: 'Listing no longer available', venueName: null, suburb: null, href: null, place: null, city: null, lat: null, lng: null, imageUrl: null, note: null, okWith: undefined, adId: null, stopCategory: null, order: null, geoFailed: undefined, endDate: null, endTime: null, time: null }
      }
      const school = isSchoolTreatmentRow((liveById.get(item.id) ?? {}) as never)
      return { ...item, title: judged.title, date: judged.date, time: judged.time, venueName: judged.venueName, suburb: judged.suburb, city: judged.city, href: judged.href, imageUrl: judged.imageUrl, place: judged.venueName || judged.suburb, lat: null, lng: null, note: item.note ? (school ? redactSchoolNames(stripStreetAddresses(item.note)) : item.note) : null, okWith: undefined, adId: null, stopCategory: null, geoFailed: undefined, endDate: null, endTime: null }
    }),
  } : null
  const judgedPlans = plans.map((plan) => ({
    ...plan,
    name: titleHeldBack(plan.name) ? 'Together plan' : plan.name,
    items: plan.items.map((item) => {
      if (!item.eventId) return { ...item, title: titleHeldBack(item.title ?? '') ? 'Listing no longer available' : item.title, address: item.address ? stripStreetAddresses(item.address) : null }
      const planDate = plan.planDate && !Number.isNaN(plan.planDate.getTime()) ? plan.planDate.toISOString().slice(0, 10) : ''
      const snap = snapshotOf({ id: item.eventId, title: item.title, date: isDateStr(planDate) ? planDate : '1970-01-01' })
      const judged = snap && judgeIdSet.has(item.eventId) ? judgeOne(snap) : null
      if (!judged || judged.title === 'Listing no longer available') {
        return { ...item, title: 'Listing no longer available', address: null, note: null, startTime: null, endTime: null, latitude: null, longitude: null }
      }
      const school = isSchoolTreatmentRow((liveById.get(item.eventId) ?? {}) as never)
      return { ...item, title: judged.title, address: judged.venueName || judged.suburb, note: item.note ? (school ? redactSchoolNames(stripStreetAddresses(item.note)) : item.note) : null, latitude: school ? null : (item as { latitude?: number | null }).latitude ?? null, longitude: school ? null : (item as { longitude?: number | null }).longitude ?? null }
    }),
  }))
  const judgedEventTitle = (ev: { title: string } & Record<string, unknown>) =>
    savedRowTombstoned(ev as never) ? 'Listing no longer available'
      : isSchoolTreatmentRow(ev as never) ? redactSchoolNames(stripStreetAddresses(ev.title)) : ev.title
  const judgedLocalTitle = (l: { title: string; status: string; duplicateOfId: string | null; expiresAt: Date } & Record<string, unknown>) =>
    l.status !== 'APPROVED' || l.duplicateOfId || l.expiresAt < new Date() || titleHeldBack(l.title)
      ? 'Listing no longer available'
      : isSchoolTreatmentRow({ title: l.title, description: l.description as string | null, venueName: l.organiserName as string | null, venueAddress: l.address as string | null, organiserName: l.organiserName as string | null })
        ? redactSchoolNames(stripStreetAddresses(l.title)) : l.title


  // True-scope totals (RED 793 M5): nested totals count the
  // whole account scope, not only the returned parents.
  const planScope = { OR: [{ creatorId: me.id }, { members: { some: { userId: me.id } } }] }
  const [collectionEventsTotal, planItemsTotal, planMembersTotal] = await Promise.all([
    prisma.$queryRaw<[{ n: number }]>`
      SELECT COALESCE(sum(jsonb_array_length(events)), 0)::int AS n
      FROM "UserCollection" WHERE "userId" = ${me.id} AND jsonb_typeof(events) = 'array'
    `.then((rows) => Number(rows[0]?.n ?? 0)),
    prisma.togetherItem.count({ where: { plan: planScope } }),
    prisma.togetherMember.count({ where: { plan: planScope } }),
  ])
  const itineraryRawCount = Array.isArray(itinerary?.items) ? itinerary.items.length : 0
  // Malformed stored shapes are signalled, not silently
  // dropped (RED 795 M5): non-array collection events,
  // invalid snapshots and itinerary items cleanItineraryItems
  // removed all count here.
  // Counted across ALL the account's collections and every
  // stored snapshot (RED 796 Low), not only the returned
  // page / first 500 per collection. snapshotOf invalid =
  // non-object element or an id outside [\w-]{1,160}.
  const [malformedCollections, malformedSnapshots] = await Promise.all([
    prisma.$queryRaw<[{ n: number }]>`
      SELECT count(*)::int AS n FROM "UserCollection"
      WHERE "userId" = ${me.id} AND jsonb_typeof(events) <> 'array'
    `.then((rows) => Number(rows[0]?.n ?? 0)),
    prisma.$queryRaw<[{ n: number }]>`
      SELECT count(*)::int AS n
      FROM "UserCollection" c, jsonb_array_elements(c.events) AS elem
      WHERE c."userId" = ${me.id} AND jsonb_typeof(c.events) = 'array'
        AND (jsonb_typeof(elem) <> 'object'
          OR COALESCE(elem->>'id', '') !~ '^[A-Za-z0-9_-]{1,160}$')
    `.then((rows) => Number(rows[0]?.n ?? 0)),
  ])
  const malformedItinerary = Math.max(0, itineraryRawCount - itineraryItems.length)

  const body = buildConsumerExport({
    exportedAt: new Date(),
    user,
    savedEvents: saved.map((row) => ({ ...row, event: exportEvent(row.event as ExportEvent) })),
    attendances: attending.map((row) => ({ ...row, event: exportEvent(row.event as ExportEvent) })),
    collections: judgedCollections,
    itinerary: judgedItinerary,
    localListings: localListings as unknown as Record<string, unknown>[],
    communityListings: communityListings as unknown as Record<string, unknown>[],
    togetherPlans: judgedPlans as unknown as Record<string, unknown>[],
    venueFollows,
    promoterFollows,
    eventSignals: eventSignals.map((s) => ({ kind: s.kind, eventId: s.eventId, eventTitle: judgedEventTitle(s.event as never), createdAt: s.createdAt })),
    eventSignalsTotal,
    newsletterSends: newsletterSends.map((s) => ({ ...s, clicksTotal: s._count.clicks })),
    newsletterSendsTotal,
    newsletterClicksTotal,
    termsAcceptances,
    termsAcceptancesTotal,
    eventReports: eventReports.map((r) => ({
      id: r.id, eventId: r.eventId, eventTitle: judgedEventTitle(r.event as never), reason: r.reason,
      details: r.details, status: r.status, createdAt: r.createdAt, resolvedAt: r.resolvedAt,
    })),
    eventReportsTotal,
    localListingReports: localListingReports.map((r) => ({
      id: r.id, listingId: r.listingId, listingTitle: judgedLocalTitle(r.listing as never), reason: r.reason,
      details: r.details, status: r.status, createdAt: r.createdAt, resolvedAt: r.resolvedAt,
    })),
    localListingReportsTotal,
    venueEventReports,
    venueEventReportsTotal,
    suggestions,
    suggestionsTotal,
    // Cap signal for every capped section (RED 792 M3),
    // nested caps included: collection snapshot tails, plan
    // items/members and the judge-id cap all say so.
    sectionTotals: {
      savedEvents: { total: savedTotal, returned: saved.length },
      attendances: { total: attendingTotal, returned: attending.length },
      collections: { total: collectionsTotal, returned: collections.length },
      collectionEvents: {
        total: collectionEventsTotal,
        returned: judgedCollections.reduce((n, c) => n + c.events.length, 0),
      },
      itineraryItems: { total: itineraryRawCount, returned: judgedItinerary?.items.length ?? 0 },
      localListings: { total: localListingsTotal, returned: localListings.length },
      communityListings: { total: communityListingsTotal, returned: communityListings.length },
      togetherPlans: { total: plansTotal, returned: plans.length },
      togetherPlanItems: {
        total: planItemsTotal,
        returned: plans.reduce((n, plan) => n + plan.items.length, 0),
      },
      togetherPlanMembers: {
        total: planMembersTotal,
        returned: plans.reduce((n, plan) => n + plan.members.length, 0),
      },
      venueFollows: { total: venueFollowsTotal, returned: venueFollows.length },
      promoterFollows: { total: promoterFollowsTotal, returned: promoterFollows.length },
      eventSignals: { total: eventSignalsTotal, returned: eventSignals.length },
      newsletterSends: { total: newsletterSendsTotal, returned: newsletterSends.length },
      newsletterClicks: {
        // Same scope both sides: clicks of the returned sends.
        // The all-sends total rides as its own section.
        total: newsletterSends.reduce((n, send) => n + send._count.clicks, 0),
        returned: newsletterSends.reduce((n, send) => n + send.clicks.length, 0),
      },
      newsletterClicksAllSends: {
        total: newsletterClicksTotal,
        returned: newsletterSends.reduce((n, send) => n + send.clicks.length, 0),
      },
      termsAcceptances: { total: termsAcceptancesTotal, returned: termsAcceptances.length },
      eventReports: { total: eventReportsTotal, returned: eventReports.length },
      localListingReports: { total: localListingReportsTotal, returned: localListingReports.length },
      venueEventReports: { total: venueEventReportsTotal, returned: venueEventReports.length },
      suggestions: { total: suggestionsTotal, returned: suggestions.length },
      snapshotJudge: { total: allJudgeIds.length, returned: judgeIds.length },
      malformedCollections: { total: malformedCollections, returned: 0 },
      malformedCollectionEvents: { total: malformedSnapshots, returned: 0 },
      malformedItineraryItems: { total: malformedItinerary, returned: 0 },
    },
  })

  // Belt and braces: the builder picks fields explicitly, but if a secret
  // field ever slips into the payload the export fails closed with no data.
  if (secretKeyPaths(body).length > 0) {
    console.error('[export] secret field guard tripped; export withheld')
    return NextResponse.json({ error: 'Could not build your export' }, { status: 500, headers: { 'cache-control': 'no-store' } })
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
