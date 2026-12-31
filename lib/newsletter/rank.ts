import { AsyncLocalStorage } from 'node:async_hooks'
import { prisma } from '@/lib/prisma'
import { toSydneyParts } from '@/lib/event-store'
import { cityDef } from '@/lib/cities'
import { activePromoWhere } from '@/lib/promotions'
import { popularity } from '@/lib/quality'
import { weekendRange } from '@/lib/seo'
import { buildProfile, digestPlacementAllowed, hasEmailAsk, rankDigest, type TasteAnchor } from './taste'
import { SPONSORED_SLOT_LIMIT } from './sponsored'
import { emailActivityAllowed } from '@/lib/email-activity'
import { declaredPhotoIsLowQuality, storedPhotoIsLowQuality } from '@/lib/images/listing-photo'
import { COMMUNITY_REDACTION_SELECT, SCHOOL_JUDGEMENT_SELECT, isPublicEventRow, PUBLIC_DISCOVERY_AND, PUBLIC_JUDGEMENT_SELECT, filterPublicEventRows, hasStoredImage, redactCommunityPublic, stripCommunityGateFields } from '@/lib/community-shared'

export const WINDOW_DAYS: Record<string, number> = { daily: 2, weekly: 7, monthly: 30 }
const BOOKABLE = ['SCHEDULED', 'RESCHEDULED']
/** How far ahead a Newsletter-boosted event can be and still ride in every issue while its boost is active. */
const BOOST_HORIZON_DAYS = 60
const SAVED_HORIZON_DAYS = 21
export const MAX_SPONSORED = SPONSORED_SLOT_LIMIT

export const nlEventSelect = {
  id: true, title: true, description: true, date: true, endDate: true, time: true, endTime: true, venueName: true, venueAddress: true, organiserName: true,
  suburb: true, city: true, category: true, subTags: true, isFree: true, isLGBTI: true, price: true, priceMin: true, priceMax: true, feesIncluded: true,
  imageUrl: true, imageColor: true, imageWidth: true, imageHeight: true, imageDisplay: true, ticketUrl: true, source: true, sources: true, status: true, statusSource: true, lastVerifiedAt: true, updatedAt: true,
  createdAt: true, latitude: true, longitude: true, ageRestriction: true, recurrence: true, duplicateOfId: true, promoterId: true, views: true, ticketClicks: true,
  ...COMMUNITY_REDACTION_SELECT, ...PUBLIC_JUDGEMENT_SELECT,
  imageAsset: { select: { id: true, originalPath: true, sourceUrl: true, isPublic: true, status: true } },
  _count: { select: { savedBy: true, attendees: true } },
} as const

type Row = Awaited<ReturnType<typeof loadPool>>[number]
export type NlEvent = Row & {
  score: number
  why: string[]
  whyLine: string
  travel: string | null
  hasImage: boolean
  /** The stored image is known to be under the 300px quality floor (stored size or URL-declared size). */
  imageLowQuality: boolean
  popularity: number
}

function decorate(input: Row): Row & { hasImage: boolean; imageLowQuality: boolean; popularity: number } {
  // Community redaction before ranking, copy, render or directions
  // read the row: a school/suburb-only listing enters the digest
  // only in its public shape (no street, no pin, no children
  // picture, description streets stripped), gate fields stripped.
  const judged = { ...input } as Record<string, unknown>
  delete judged.deletedAt; delete judged.approvalState; delete judged.hidden; delete judged.moderationStatus
  const row = stripCommunityGateFields(redactCommunityPublic(judged as typeof input))
  const imaged = hasStoredImage(row.imageUrl)
  return {
    ...row,
    // Picture-derived fields clear with a redacted/absent picture.
    ...(imaged ? {} : { imageUrl: null, imageColor: null, imageWidth: null, imageHeight: null, imageDisplay: null, imageAsset: null }),
    // Asset-only is imageless, as on every public surface.
    hasImage: imaged,
    imageLowQuality: imaged && (storedPhotoIsLowQuality(row.imageWidth, row.imageHeight) || declaredPhotoIsLowQuality(row.imageUrl)),
    popularity: popularity({
      saves: row._count.savedBy,
      attendees: row._count.attendees,
      views: row.views,
      ticketClicks: row.ticketClicks,
      sources: row.sources,
      imageUrl: imaged ? row.imageUrl : null,
    }),
  }
}

const anchor = (e: { id: string; title: string; category: string; venueName: string; suburb: string | null; subTags?: string[] }): TasteAnchor => ({
  id: e.id, title: e.title, category: e.category, venueName: e.venueName, suburb: e.suburb, subTags: e.subTags ?? [],
})
// A held-back/private title never becomes a taste anchor either:
// its venue/category must not steer or name a why-line.
type AnchorRow = { id: string; title: string; category: string; venueName: string; suburb: string | null; subTags?: string[]
  deletedAt?: Date | null; approvalState?: string | null; hidden?: boolean | null; moderationStatus?: string | null; status?: string | null; duplicateOfId?: string | null }
// Anchors judge by the whole shared judgement (RED #788 M1), not
// title alone: a hidden/cancelled/duplicate save must not steer
// or name a why-line.
const anchors = (rows: AnchorRow[]) =>
  rows.filter((row) => isPublicEventRow(row)).map(anchor)

type PoolRows = Awaited<ReturnType<typeof loadPoolRows>>

async function loadPoolRows(city: string, from: Date, to: Date) {
  return prisma.event.findMany({
    where: { city, date: { gte: from, lt: to }, status: { in: BOOKABLE }, duplicateOfId: null, AND: [...PUBLIC_DISCOVERY_AND] },
    orderBy: [{ date: 'asc' }], take: 600, select: nlEventSelect,
  })
}

/**
 * Candidate-pool memo scoped to one digest run: every subscriber
 * in the same city/edition ranks the identical 600-row pool, so
 * inside runWithDigestPoolMemo the pool is read once per
 * city|window instead of once per subscriber. Preview and test
 * sends run outside the memo and always read fresh. Sharing the
 * rows is safe because pickEvents never mutates them: they enter
 * ranking only through decorate(), which copies each row before
 * redaction/ranking touch it, and the pool array itself is only
 * iterated and counted. A failed load is evicted, never
 * memoised, so the next subscriber retries the read.
 */
const digestPoolMemo = new AsyncLocalStorage<Map<string, Promise<PoolRows>>>()

export function runWithDigestPoolMemo<T>(fn: () => Promise<T>): Promise<T> {
  return digestPoolMemo.run(new Map(), fn)
}

export function loadPool(city: string, from: Date, to: Date): Promise<PoolRows> {
  const memo = digestPoolMemo.getStore()
  if (!memo) return loadPoolRows(city, from, to)
  const key = `${city}|${from.toISOString()}|${to.toISOString()}`
  const hit = memo.get(key)
  if (hit) return hit
  const run: Promise<PoolRows> = loadPoolRows(city, from, to).then(
    (rows) => rows,
    (err) => {
      if (memo.get(key) === run) memo.delete(key)
      throw err
    },
  )
  memo.set(key, run)
  return run
}

export interface Picked {
  hero: NlEvent | null
  weekend: NlEvent[]
  because: NlEvent[]
  saved: NlEvent[]
  free: NlEvent[]
  popular: NlEvent[]
  /** Labelled paid placements (Newsletter boost first, then Headliner), max MAX_SPONSORED. */
  sponsored: (NlEvent & { tier: string })[]
  /** Active Newsletter boosts for this city that didn't fit this issue (only when more than MAX_SPONSORED are running). */
  missedBoosts: number
  city: string
  from: Date
  to: Date
  poolSize: number
  thin: boolean
  greeting: string
  intro: string
  nearTitle: string
  becauseTitle: string | null
  reminderOptIn: boolean
  /** True when the subscriber has no taste signal yet (no categories, saves or follows). Their selection is the popularity fallback; this flag matters on the skip path, where it names the true cause when even the fallback found nothing eligible. */
  noScope: boolean
  /** True when the selection is the popularity fallback (subscriber has no taste signal yet). */
  fallback: boolean
}

/**
 * Personalised selection for one subscriber.
 * Editorial picks come only from digest categories, followed interests, followed venues, followed promoters, and saved events.
 * Views, vibe and lookalike saves re-rank inside that set. They never add a category the person did not opt into.
 * Skips past, cancelled, duplicate and already-started events. Editorial picks skip the previous two real issues; saved reminders still appear.
 */
export async function pickEvents(userId: string, opts: { city?: string; edition?: string } = {}): Promise<Picked | null> {
  // Only the fields this selection reads — never the password
  // hash, bio or the rest of the User row.
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      name: true, preferredCities: true, homeCity: true, emailFrequency: true,
      homePostcode: true, preferredCategories: true, vibeProfile: true,
      birthYear: true, reminderOptIn: true, emailActivityPersonalisation: true,
    },
  })
  if (!user) return null
  const city = opts.city || user.preferredCities[0] || user.homeCity || 'Sydney'
  const tz = cityDef(city).tz
  const now = new Date()
  const nowParts = toSydneyParts(now, tz)
  const from = new Date(`${nowParts.date}T00:00:00.000Z`)
  const editionDays = WINDOW_DAYS[opts.edition ?? user.emailFrequency] ?? 7
  const to = new Date(from.getTime() + editionDays * 86400e3)
  const savedUntil = new Date(from.getTime() + Math.max(editionDays, SAVED_HORIZON_DAYS) * 86400e3)
  const weekend = weekendRange(cityDef(city), now)
  const [hh, mm] = nowParts.time.split(':').map(Number)
  const nowMin = hh * 60 + mm

  // Click history feeds ranking only for an ascertained adult with
  // the flag on — a stored true is inoperative while child-grade
  // (Children's Code P0 §1.5, red review H2).
  const useEmailClicks = emailActivityAllowed(user.emailActivityPersonalisation, user.birthYear)
  const [pool, savedRows, attended, clicks, recent, signals, venueFollows, promoterFollows, togetherItems, promos] = await Promise.all([
    loadPool(city, from, to),
    prisma.savedEvent.findMany({
      where: { userId, event: { date: { gte: from, lt: savedUntil }, status: { in: BOOKABLE }, duplicateOfId: null, AND: [...PUBLIC_DISCOVERY_AND] } },
      orderBy: { event: { date: 'asc' } },
      take: 40,
      select: { event: { select: nlEventSelect } },
    }),
    prisma.attendance.findMany({
      where: { userId },
      take: 80,
      select: { event: { select: { id: true, title: true, category: true, suburb: true, subTags: true, isFree: true, priceMin: true, time: true, ...PUBLIC_JUDGEMENT_SELECT, ...SCHOOL_JUDGEMENT_SELECT } } },
    }),
    useEmailClicks
      ? prisma.newsletterClick.findMany({
        where: { send: { userId }, target: { not: 'unsubscribe' } },
        take: 200,
        orderBy: { createdAt: 'desc' },
        select: { category: true },
      })
      : Promise.resolve([]),
    prisma.newsletterSend.findMany({ where: { userId, status: 'SENT' }, orderBy: { sentAt: 'desc' }, take: 2, select: { eventIds: true } }),
    prisma.eventSignal.findMany({
      where: { userId, kind: { in: ['VIEW', 'TICKET', 'SHARE', 'ITINERARY'] } },
      orderBy: { createdAt: 'desc' },
      take: 400,
      select: { kind: true, event: { select: { id: true, title: true, category: true, suburb: true, subTags: true, ...PUBLIC_JUDGEMENT_SELECT, ...SCHOOL_JUDGEMENT_SELECT } } },
    }),
    prisma.venueFollow.findMany({ where: { userId }, select: { venueName: true }, take: 40 }),
    prisma.promoterFollow.findMany({
      where: { followerId: userId },
      take: 40,
      select: { promoterId: true, promoter: { select: { orgName: true, name: true } } },
    }),
    prisma.togetherItem.findMany({
      where: {
        eventId: { not: null },
        OR: [{ addedById: userId }, { plan: { creatorId: userId } }, { plan: { members: { some: { userId } } } }],
      },
      take: 80,
      select: { event: { select: { id: true, title: true, category: true, suburb: true, subTags: true, ...PUBLIC_JUDGEMENT_SELECT, ...SCHOOL_JUDGEMENT_SELECT } } },
    }),
    prisma.promotion.findMany({
      where: {
        ...activePromoWhere(), tier: { in: ['SPOTLIGHT', 'GOLD'] },
        event: { city, date: { gte: from, lte: new Date(from.getTime() + BOOST_HORIZON_DAYS * 86400e3) }, status: { in: BOOKABLE }, duplicateOfId: null, AND: [...PUBLIC_DISCOVERY_AND] },
      },
      select: { tier: true, eventId: true, createdAt: true },
    }),
  ])

  const byId = new Map<string, Row>()
  for (const row of pool) byId.set(row.id, row)
  for (const row of savedRows) byId.set(row.event.id, row.event)
  const together = anchors(togetherItems.flatMap((row) => (row.event ? [row.event] : [])))
  const missingTogether = together.map((row) => row.id).filter((id) => !byId.has(id))
  if (missingTogether.length) {
    const extra = await prisma.event.findMany({
      where: { id: { in: missingTogether }, date: { gte: from, lt: savedUntil }, status: { in: BOOKABLE }, duplicateOfId: null, AND: [...PUBLIC_DISCOVERY_AND] },
      select: nlEventSelect,
    })
    for (const row of extra) byId.set(row.id, row)
  }

  const viewed = anchors(signals.filter((s) => s.kind === 'VIEW').map((s) => s.event))
  const ticketed = anchors(signals.filter((s) => s.kind === 'TICKET').map((s) => s.event))
  const itinerary = anchors(signals.filter((s) => s.kind === 'ITINERARY').map((s) => s.event))
  const history = [...savedRows.map((s) => s.event), ...attended.map((a) => a.event)]
  const profile = buildProfile({
    name: user.name,
    city,
    homePostcode: user.homePostcode,
    preferredCategories: user.preferredCategories,
    vibe: user.vibeProfile,
    birthYear: user.birthYear,
    reminderOptIn: user.reminderOptIn,
    venueNames: venueFollows.map((v) => v.venueName),
    promoters: promoterFollows.map((p) => ({ id: p.promoterId, name: p.promoter.orgName ?? p.promoter.name ?? '' })),
    saved: anchors(savedRows.map((s) => s.event)),
    attended: anchors(attended.map((a) => a.event)),
    viewed,
    ticketed,
    itinerary,
    together,
    clickedCategories: [...clicks.map((c) => c.category).filter((c): c is string => !!c), ...signals.filter((s) => s.kind === 'SHARE').map((s) => s.event.category)],
    freeCount: history.filter((e) => e.isFree).length,
    paidPrices: history.flatMap((e) => (!e.isFree && e.priceMin != null ? [e.priceMin] : [])),
  })

  const seen = new Set(recent.flatMap((r) => r.eventIds))
  const promoIds = new Set(promos.map((p) => p.eventId))
  const ranked = rankDigest([...byId.values()].map(decorate), profile, {
    from, to, savedUntil, todayKey: nowParts.date, nowMin, weekend, seen, promoIds,
  })

  const used = new Set(ranked.usedIds)
  const { sponsored, missedBoosts } = await pickSponsored(promos, {
    from, to, todayKey: nowParts.date, nowMin, lastIssue: new Set(recent[0]?.eventIds ?? []),
    free: (e) => !used.has(e.id),
    take: (e) => used.add(e.id),
    // The placement gate lives in taste.ts (digestPlacementAllowed): the
    // adults-only bar for minor/family profiles applies on both paths,
    // and a fallback issue's scope is the whole city (the promos query
    // above has already limited placements to this city, window and
    // bookable events), so placements keep their usual caps, order and
    // rotation instead of being scoped out by a profile that does not
    // exist yet.
    allow: (row) => digestPlacementAllowed(profile, {
      id: row.id, title: row.title, description: row.description, category: row.category, subTags: row.subTags ?? [], venueName: row.venueName, promoterId: row.promoterId, ageRestriction: row.ageRestriction,
    }, ranked.fallback),
  })

  return {
    hero: ranked.hero, weekend: ranked.weekend, because: ranked.because, saved: ranked.saved, free: ranked.free, popular: ranked.popular,
    sponsored, missedBoosts, city, from, to, poolSize: pool.length, thin: ranked.thin, greeting: ranked.greeting, intro: ranked.intro,
    nearTitle: ranked.nearTitle, becauseTitle: ranked.becauseTitle, reminderOptIn: profile.reminderOptIn, noScope: !hasEmailAsk(profile),
    fallback: ranked.fallback,
  }
}

type PromoRow = { tier: string; eventId: string; createdAt: Date }

/**
 * Fills up to MAX_SPONSORED labelled slots. Paid events are loaded directly (not from the editorial pool), so the
 * subscriber's repeat-avoidance and the editorial quality bar never knock out a placement someone paid for.
 * Order: Newsletter boosts first (ones this subscriber didn't see last issue, then soonest event, then oldest purchase),
 * then Headliner events in this issue's window.
 */
async function pickSponsored(promos: PromoRow[], o: { from: Date; to: Date; todayKey: string; nowMin: number; lastIssue: Set<string>; free: (e: NlEvent) => boolean; take: (e: NlEvent) => void; allow: (e: Row) => boolean }) {
  if (!promos.length) return { sponsored: [] as Picked['sponsored'], missedBoosts: 0 }
  const rows = filterPublicEventRows(await prisma.event.findMany({ where: { id: { in: [...new Set(promos.map((p) => p.eventId))] }, AND: [...PUBLIC_DISCOVERY_AND] }, select: nlEventSelect }))
  const byId = new Map(rows.map((r) => [r.id, r]))
  const startsTooSoon = (e: Row) => {
    if (e.date.toISOString().slice(0, 10) !== o.todayKey || !e.time) return false
    const [h, m] = e.time.split(':').map(Number)
    return h * 60 + m < o.nowMin + 60
  }
  const rank = (p: PromoRow) => {
    const e = byId.get(p.eventId)!
    return [p.tier === 'SPOTLIGHT' ? 0 : 1, o.lastIssue.has(p.eventId) ? 1 : 0, e.date.getTime(), p.createdAt.getTime()]
  }
  const sorted = promos.filter((p) => byId.has(p.eventId)).sort((a, b) => {
    const ra = rank(a), rb = rank(b)
    for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return ra[i] - rb[i]
    return 0
  })
  const sponsored: Picked['sponsored'] = []
  const placed = new Set<string>()
  for (const p of sorted) {
    if (sponsored.length >= MAX_SPONSORED) break
    const row = byId.get(p.eventId)!
    if (placed.has(row.id) || startsTooSoon(row) || !o.allow(row)) continue
    if (p.tier !== 'SPOTLIGHT' && row.date > o.to) continue
    const shaped = decorate(row)
    const e: NlEvent & { tier: string } = {
      ...shaped, score: 0, why: [`paid:${p.tier === 'SPOTLIGHT' ? 'newsletter-boost' : 'headliner'}`],
      whyLine: 'Paid placement from the organiser', travel: null, tier: p.tier,
    }
    if (!o.free(e)) continue
    sponsored.push(e); o.take(e); placed.add(row.id)
  }
  const boostIds = new Set(promos.filter((p) => p.tier === 'SPOTLIGHT' && byId.has(p.eventId) && !startsTooSoon(byId.get(p.eventId)!) && o.allow(byId.get(p.eventId)!)).map((p) => p.eventId))
  const missedBoosts = [...boostIds].filter((id) => !placed.has(id)).length
  return { sponsored, missedBoosts }
}
