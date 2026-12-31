import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getSessionUser, unauthorized } from '@/lib/session'
import { BOARD_SELECT } from '@/lib/board-feed'
import { sanitisePublicImage } from '@/lib/images/display-spec'
import { PUBLIC_DISCOVERY_AND, titleHeldBack, redactCommunityPublic, stripCommunityGateFields } from '@/lib/community-shared'
import { presentListing } from '@/lib/categories'
import { collapseShowings, hiddenFromPublic } from '@/lib/listing-visibility'
import { isPastEvent } from '@/lib/seo'
import { boardCitiesFor, CITY_NAMES, DEFAULT_CITY } from '@/lib/cities'
import { sydneyToday } from '@/lib/event-store'
import { asVibe, VIBE_CATEGORIES } from '@/lib/vibe-shared'
import { ageState } from '@/lib/profile-shared'
import { adultsOnly } from '@/lib/newsletter/taste'
import { PRIVATE_NO_STORE } from '@/lib/http-cache'
import {
  buildSignals,
  hasAnySignal,
  railReasons,
  rankPersonalEvents,
  savedDayPicks,
  summariseNew,
  type PersonalCandidate,
} from '@/lib/home-personal'
import type { Prisma } from '@prisma/client'

export const dynamic = 'force-dynamic'

const HORIZON_DAYS = 21
const MAX_SINCE_DAYS = 90

type PoolRow = Prisma.EventGetPayload<{ select: typeof BOARD_SELECT }> & { promoterId: string | null }

/**
 * The board's own public shaping, privacy included (lib/board-feed's
 * shapeBoard): community and school listings are redacted BEFORE
 * anything reads them, and a non-precise community pin never leaves
 * the server. The personal rail returns rows in its payload, so it
 * must meet the same bar as the public board — not just render safely.
 */
function shapePublic(rows: PoolRow[]) {
  const presented = rows
    .map((row) => {
      const opened = redactCommunityPublic(row)
      const listed = sanitisePublicImage(presentListing(opened))
      const hidePin = (!!listed.communityKey && listed.locationVisibility !== 'PRECISE') || !!listed.isOnline
      const { description: _description, organiserName: _organiserName, ...shaped } = stripCommunityGateFields(listed)
      return hidePin ? { ...shaped, latitude: null, longitude: null } : shaped
    })
    .filter((row) => !isPastEvent(row) && !hiddenFromPublic(row) && !titleHeldBack(row.title))
  return collapseShowings(presented)
}

/**
 * The signed-in home's personal layer (B4: R-08, R-09, R-48): a ranked
 * rail from the member's own follows, saves and vibe answers, plus the
 * return strip's raw material — new listings in their world since the
 * last visit (the client holds the baseline and passes it as `since`)
 * and their saved gigs landing today or tomorrow.
 *
 * Anonymous callers get a 401 and the client never mounts the layer
 * for them, so the signed-out home stays exactly the generic one.
 */
export async function GET(request: NextRequest) {
  const me = await getSessionUser()
  if (!me) return unauthorized()

  const params = request.nextUrl.searchParams
  const askedCity = params.get('city') ?? ''

  let since: Date | null = null
  const sinceRaw = params.get('since')
  if (sinceRaw) {
    const parsed = new Date(sinceRaw)
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() < Date.now()) {
      const floor = Date.now() - MAX_SINCE_DAYS * 86_400_000
      since = parsed.getTime() < floor ? new Date(floor) : parsed
    }
  }

  const today = sydneyToday()
  const horizon = new Date(today.getTime() + HORIZON_DAYS * 86_400_000)

  const savedEventSelect = {
    id: true, title: true, date: true, endDate: true, time: true, endTime: true,
    startsAt: true, endsAt: true, allDay: true, venueName: true, venueAddress: true,
    description: true, organiserName: true,
    suburb: true, city: true, isOnline: true, category: true,
    subTags: true, status: true, duplicateOfId: true, deletedAt: true,
    communityKey: true, locationVisibility: true, childrenInImage: true, imageKidSafe: true, communityFlags: true,
  } as const

  const [user, venueFollows, promoterFollows, savedRows, pickRows] = await Promise.all([
    prisma.user.findUnique({
      where: { id: me.id },
      select: { preferredCategories: true, vibeProfile: true, homeCity: true, birthYear: true },
    }),
    prisma.venueFollow.findMany({
      where: { userId: me.id },
      orderBy: { createdAt: 'desc' },
      take: 40,
      select: { venueKey: true, venueName: true, city: true },
    }),
    prisma.promoterFollow.findMany({
      where: { followerId: me.id },
      take: 40,
      select: { promoterId: true, promoter: { select: { orgName: true, name: true } } },
    }),
    prisma.savedEvent.findMany({
      where: { userId: me.id },
      orderBy: { createdAt: 'desc' },
      take: 150,
      select: { event: { select: savedEventSelect } },
    }),
    // The picks get their own query so the announcement gate is the
    // board's own PUBLIC_EVENT_AND — the same constant, never a
    // hand-copied replica that could drift from it. The window reaches
    // a week back as well as forward: a multi-day run that started
    // days ago can still be on now on any of its days, and a lagging
    // city's evening is still live when Sydney has rolled past
    // midnight. Finished gigs never reach the strip — isPastEvent
    // below and the daypart helper's own silence for anything over
    // drop them, whatever the window fetched.
    prisma.savedEvent.findMany({
      where: {
        userId: me.id,
        event: {
          AND: [
            ...PUBLIC_DISCOVERY_AND,
            { date: { gte: new Date(today.getTime() - 7 * 86_400_000), lt: new Date(today.getTime() + 2 * 86_400_000) } },
          ],
        },
      },
      select: { event: { select: savedEventSelect } },
    }),
  ])
  if (!user) return unauthorized()

  const boardCity = CITY_NAMES.includes(askedCity)
    ? askedCity
    : user.homeCity && CITY_NAMES.includes(user.homeCity)
      ? user.homeCity
      : DEFAULT_CITY
  const cities = boardCitiesFor(boardCity)

  // Children's Code P0 (P0-PLAN §1.5): a child-grade member (under
  // 18, or age unascertained) is personalised from stated preferences
  // only — follows, stated categories and their own saves. Their vibe
  // answers, the one profiling input this layer takes, are discarded
  // exactly as the digest's minor path discards them, and
  // adults-only events are not surfaced to them as picks (the rail
  // and the new-since strip below; their own saved gigs in the strip
  // are theirs and stay).
  const childGrade = ageState(user.birthYear) !== 'adult'
  const vibe = asVibe(user.vibeProfile)
  const vibeCategories = childGrade ? [] : [...new Set((vibe.vibes ?? []).flatMap((v) => VIBE_CATEGORIES[v] ?? []))]
  const dropAdultsOnly = <T extends { title: string; category: string; subTags?: string[] | null }>(rows: T[]): T[] =>
    childGrade
      ? rows.filter((row) => !adultsOnly({
          ageRestriction: (row as { ageRestriction?: string | null }).ageRestriction ?? null,
          category: row.category,
          subTags: row.subTags ?? [],
          title: row.title,
          description: (row as { description?: string | null }).description ?? null,
        }))
      : rows
  // Saves are redacted, then presented, before they signal or speak —
  // the board's own order — so the names the signals key on are the
  // names the site itself shows, and a redacted community address can
  // never reach the strip through a saved venue name.
  const presentSaved = (row: (typeof savedRows)[number]) => presentListing(redactCommunityPublic({ ...row.event }))
  const savedEvents = savedRows.map(presentSaved)
  const signals = buildSignals({
    preferredCategories: user.preferredCategories ?? [],
    vibeCategories,
    venueFollows: venueFollows.map((v) => ({ venueKey: v.venueKey, venueName: v.venueName })),
    promoterFollows: promoterFollows.map((p) => ({ promoterId: p.promoterId, name: p.promoter.orgName ?? p.promoter.name ?? '' })),
    saved: savedEvents.map((e) => ({ eventId: e.id, category: e.category, venueName: e.venueName, city: e.city })),
  })

  // A saved gig may only be announced with a relative phrase when it
  // is still true: publicly visible (the pickRows query applies the
  // board's PUBLIC_EVENT_AND), not past, and not hidden by the session
  // rules. (Status and duplicate copies are judged inside
  // savedDayPicks; the phrase itself is lib/daypart's, read from the
  // start clock in the event's own city — never the date alone.)
  const picks = savedDayPicks(
    pickRows
      .map(presentSaved)
      .filter((e) => !e.deletedAt && !isPastEvent(e) && !hiddenFromPublic(e) && !titleHeldBack(e.title))
      .map((e) => ({
        eventId: e.id,
        title: e.title,
        date: e.date.toISOString().slice(0, 10),
        time: e.time,
        venueName: e.venueName,
        suburb: e.suburb,
        status: e.status,
        duplicateOfId: e.duplicateOfId,
        city: e.city,
        endDate: e.endDate ? e.endDate.toISOString().slice(0, 10) : null,
        endTime: e.endTime,
        allDay: e.allDay,
        startsAt: e.startsAt,
        endsAt: e.endsAt,
      })),
  )

  const strip = {
    // The baseline actually counted from — the server clamps an old
    // baseline to 90 days, and the strip names the clamped day, never
    // a longer window than the count covers.
    since: since ? since.toISOString() : null,
    newCount: null as number | null,
    venueNews: [] as { venueName: string; count: number }[],
    savedPicks: picks,
  }

  if (!hasAnySignal(signals)) {
    return NextResponse.json(
      { city: boardCity, hasSignals: false, rail: [], reasons: [], strip },
      { headers: PRIVATE_NO_STORE },
    )
  }

  // The match arms: an event can only enter the member's world through
  // a signal they actually gave. Venue arms match on the stored name;
  // the exact venue key (name + city) is re-checked in lib/home-personal
  // when scoring, so a same-named room in another city never counts as
  // the followed one.
  // Both name forms arm the SQL match: the raw stored names (what the
  // column actually holds) and the presented names (what follows were
  // recorded under). Scoring re-checks the exact key in code, so the
  // broader arm can only over-fetch, never over-claim.
  const venueNames = [...new Set([
    ...venueFollows.map((v) => v.venueName),
    ...savedEvents.map((e) => e.venueName),
    ...savedRows.map((row) => row.event.venueName),
  ].filter(Boolean))]
  const matchCategories = [...new Set([...signals.categories, ...signals.vibeCategories, ...signals.savedCategories.keys()])]
  const strongOr: Prisma.EventWhereInput[] = []
  if (venueNames.length) strongOr.push({ venueName: { in: venueNames } })
  if (signals.promoterIds.size) strongOr.push({ promoterId: { in: [...signals.promoterIds] } })
  const categoryOr: Prisma.EventWhereInput[] = matchCategories.length ? [{ category: { in: matchCategories } }] : []

  const baseWhere: Prisma.EventWhereInput = {
    city: { in: cities },
    status: { not: 'CANCELLED' },
    duplicateOfId: null,
  }
  const spanArm: Prisma.EventWhereInput = {
    OR: [
      { date: { gte: today, lte: horizon } },
      { date: { lte: horizon }, endDate: { gte: today } },
    ],
  }
  const poolWhere = (or: Prisma.EventWhereInput[]): Prisma.EventWhereInput => ({
    ...baseWhere,
    AND: [...PUBLIC_DISCOVERY_AND, { OR: or }, spanArm],
  })
  const poolSelect = { ...BOARD_SELECT, promoterId: true }

  // Strong signals (followed venues and promoters, saved venues) get
  // their own fetch so a busy followed category can never crowd the
  // member's strongest matches out of the pool before ranking.
  const [strongPool, categoryPool, newRows] = await Promise.all([
    strongOr.length
      ? prisma.event.findMany({ where: poolWhere(strongOr), orderBy: [{ date: 'asc' }], take: 200, select: poolSelect })
      : Promise.resolve([] as PoolRow[]),
    categoryOr.length
      ? prisma.event.findMany({ where: poolWhere(categoryOr), orderBy: [{ date: 'asc' }], take: 500, select: poolSelect })
      : Promise.resolve([] as PoolRow[]),
    since
      ? prisma.event.findMany({
          where: {
            ...baseWhere,
            createdAt: { gt: since },
            AND: [...PUBLIC_DISCOVERY_AND, { OR: [...strongOr, ...categoryOr] }, spanArm],
          },
          orderBy: [{ createdAt: 'desc' }],
          take: 1000,
          select: poolSelect,
        })
      : Promise.resolve(null),
  ])

  if (newRows) {
    // Counted the way the board would show them: presented, still on,
    // publicly visible, and collapsed to one showing per night — a
    // count of raw ingest rows would overstate the news.
    const summary = summariseNew(dropAdultsOnly(shapePublic(newRows)), signals)
    strip.newCount = summary.total
    strip.venueNews = summary.venues
  }

  const poolById = new Map<string, PoolRow>()
  for (const row of [...strongPool, ...categoryPool]) poolById.set(row.id, row)
  const shaped = dropAdultsOnly(shapePublic([...poolById.values()]))
  const shapedById = new Map(shaped.map((row) => [row.id, row]))
  const candidates: PersonalCandidate[] = shaped.map((row) => ({
    id: row.id,
    date: row.date.toISOString().slice(0, 10),
    venueName: row.venueName,
    city: row.city,
    category: row.category,
    promoterId: row.promoterId,
  }))
  const ranked = rankPersonalEvents(candidates, signals, 10)
  const rail = ranked.map((r) => ({
    ...shapedById.get(r.event.id),
    why: r.reason.label,
    whyKind: r.reason.kind,
  }))

  return NextResponse.json(
    { city: boardCity, hasSignals: true, rail, reasons: railReasons(ranked), strip },
    { headers: PRIVATE_NO_STORE },
  )
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
