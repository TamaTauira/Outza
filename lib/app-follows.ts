/**
 * Shared core for the native app's public promoter / venue pages and
 * follow doors (app/api/app/v1/promoters, .../venues, .../me/following).
 *
 * The web already owns every rule this layer needs, and this module
 * reuses those decisions rather than restating them:
 *
 * - who is a public promoter: lib/public-promoter (organisation name,
 *   at least one published listing, no test/QA markers) — the same
 *   predicate the /organisers/[id] page and the promoters directory
 *   judge by, so a profile the website hides is a 404 here too;
 * - what a public venue is: lib/venue-access publicVenue (id or key
 *   resolution, managed flag) — the payload builder below then picks
 *   only the fields the /venues/[id] page actually shows, so the
 *   contact email the web API carries never reaches the app;
 * - the follow rows themselves: PromoterFollow and VenueFollow, the
 *   exact tables the web doors write (POST /api/promoters/[id]/follow
 *   and POST /api/me/follows kind 'venue', keyed by
 *   lib/together venueKey(name, city)), so an app follow and a web
 *   follow are the same row and feed the same home/watch surfaces;
 * - upcoming events: the board feed (lib/board-feed getBoardFeed with
 *   promoterId / venueId), so cards arrive in the shape the app
 *   already renders, with the board's public filters (hidden, review,
 *   cancelled, duplicate, community redaction) already applied.
 *
 * Age rules (Children's Online Privacy Code programme): following is
 * a stated preference, which a declared 15–17-year-old may make —
 * the home layer already personalises child-grade accounts from
 * stated follows only. Two stricter-than-web gates apply at this
 * door: an account that has not declared a birth year must declare
 * first (the app routes the machine-readable refusal to its age
 * step), and a declared under-15 (a frozen legacy account) cannot
 * add follows. Removing a follow is never age-gated: taking a
 * preference away is always allowed. A follow writes no email, push
 * or marketing enrolment of its own, and the aggregate product
 * metric the web venue door records is skipped for non-adults.
 */
import type { PrismaClient } from '@prisma/client'
import { ageState, conservativeAge, MIN_AGE, type AgeState } from '@/lib/profile-shared'
import { venueHoursLine } from '@/lib/venue-profile'
import { isPublicPromoterProfile, publicListingFilter } from '@/lib/public-promoter'

/** New follows allowed per signed-in person per hour (reactions precedent). */
export const FOLLOW_HOUR_CAP = 30

export function followRateLimited(writesInLastHour: number): boolean {
  return writesInLastHour >= FOLLOW_HOUR_CAP
}

/**
 * Strict follow-toggle body: exactly { follow: boolean }. The web
 * doors default a missing flag to true; the app door refuses instead,
 * so a malformed client can never mint a follow it did not ask for.
 */
export function parseFollowBody(value: unknown): { follow: boolean } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const keys = Object.keys(value as Record<string, unknown>)
  if (keys.length !== 1 || keys[0] !== 'follow') return null
  const follow = (value as { follow: unknown }).follow
  return typeof follow === 'boolean' ? { follow } : null
}

export type FollowAgeRefusal = {
  status: 403
  code: 'age_declaration_required' | 'below_minimum_age'
  error: string
  ageState: AgeState
}

/**
 * Whether this account may ADD a follow. Null means it may: declared
 * adults and declared 15–17-year-olds. Unfollow never consults this.
 */
export function followAgeGate(
  birthYear: number | null | undefined,
  now = new Date(),
): FollowAgeRefusal | null {
  const state = ageState(birthYear, now)
  if (state === 'unascertained') {
    return {
      status: 403,
      code: 'age_declaration_required',
      error: 'Tell us the year you were born before following.',
      ageState: state,
    }
  }
  if (typeof birthYear === 'number' && conservativeAge(birthYear, now) < MIN_AGE) {
    return {
      status: 403,
      code: 'below_minimum_age',
      error: `You need to be ${MIN_AGE} or older to use VibePeep.`,
      ageState: state,
    }
  }
  return null
}

/** Aggregate follow metrics are an adult-only side effect at this door. */
export function followMetricAllowed(birthYear: number | null | undefined, now = new Date()): boolean {
  return ageState(birthYear, now) === 'adult'
}

/** Only http(s) links leave the server; a stored javascript:/data: value becomes null. */
export function safeHttpUrl(value: string | null | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  return /^https?:\/\//i.test(trimmed) ? trimmed : null
}

export type PublicPromoterRow = {
  id: string
  orgName: string | null
  bio: string | null
  website: string | null
  image: string | null
  homeCity: string | null
}

/**
 * The public promoter profile, field for field what /organisers/[id]
 * shows: organisation name (never the personal name), claimed tick,
 * home city, bio, website, image — plus the follower count the
 * promoters directory already publishes and the viewer's own follow
 * state. Email, birth year, role and moderation state never leave.
 */
export function publicPromoterPayload(
  row: PublicPromoterRow,
  input: { claimed: boolean; followers: number; following: boolean },
) {
  return {
    id: row.id,
    name: (row.orgName ?? '').trim(),
    orgName: (row.orgName ?? '').trim(),
    claimed: input.claimed,
    bio: row.bio,
    website: safeHttpUrl(row.website),
    image: safeHttpUrl(row.image),
    homeCity: row.homeCity,
    followers: input.followers,
    following: input.following,
  }
}

export type PublicVenueRow = {
  id: string
  name: string
  city: string
  address: string | null
  website: string | null
  description: string | null
  contactPhone: string | null
  instagram: string | null
  facebook: string | null
  categories: string[]
  facilities: string[]
  accessibilityInfo: string | null
  gettingThere: string | null
  hoursNote: string | null
  logoUrl: string | null
  photos: string[]
  announcement: string | null
  openTime: string | null
  closeTime: string | null
  latitude: number | null
  longitude: number | null
  managed: boolean
}

/**
 * The public venue profile, field for field what /venues/[id] shows.
 * publicVenue also carries contactEmail and a completeness score for
 * the web tools; neither is shown on the public page, so neither is
 * in this payload. The follower count is manager-only on the web, so
 * it is null here — the app shows the viewer's own state, not a tally.
 */
export function publicVenuePayload(row: PublicVenueRow, input: { following: boolean }) {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    address: row.address,
    website: safeHttpUrl(row.website),
    description: row.description,
    contactPhone: row.contactPhone,
    instagram: safeHttpUrl(row.instagram),
    facebook: safeHttpUrl(row.facebook),
    categories: row.categories ?? [],
    facilities: row.facilities ?? [],
    accessibilityInfo: row.accessibilityInfo,
    gettingThere: row.gettingThere,
    hours: venueHoursLine(row),
    hoursNote: row.hoursNote,
    openTime: row.openTime,
    closeTime: row.closeTime,
    logoUrl: safeHttpUrl(row.logoUrl),
    photos: (row.photos ?? []).map(safeHttpUrl).filter(Boolean).slice(0, 12) as string[],
    announcement: row.announcement,
    latitude: row.latitude,
    longitude: row.longitude,
    managed: row.managed,
    followers: null as number | null,
    following: input.following,
  }
}

export type BoardCardRow = {
  id: string
  title: string
  date: string
  endDate: string | null
  time: string | null
  endTime: string | null
  allDay: boolean
  startsAt: string | null
  endsAt: string | null
  venueName: string
  venueAddress: string | null
  suburb: string | null
  city: string
  isOnline: boolean
  category: string
  subTags: string[]
  isLGBTI: boolean
  isFree: boolean
  price: string | null
  priceMin: number | null
  priceMax: number | null
  ticketUrl: string | null
  sourceUrl: string | null
  imageUrl: string | null
  imageWidth?: number | null
  imageHeight?: number | null
  imageColor?: string | null
  imageBlur?: string | null
  imageDisplay?: unknown
  imageAsset?: unknown
  latitude: number | null
  longitude: number | null
}

/**
 * One upcoming event in the app's board-card shape. The board feed
 * row carries more (status, source, promo tier, friends-going); the
 * organiser and venue pages show none of that, and a paid-placement
 * tier in particular never rides along to a child-grade viewer, so
 * the card is picked field by field.
 */
export function boardCardPayload(event: BoardCardRow) {
  return {
    id: event.id,
    title: event.title,
    date: event.date,
    endDate: event.endDate,
    time: event.time,
    endTime: event.endTime,
    allDay: event.allDay,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    venueName: event.venueName,
    venueAddress: event.venueAddress,
    suburb: event.suburb,
    city: event.city,
    isOnline: event.isOnline,
    category: event.category,
    subTags: event.subTags ?? [],
    isLGBTI: event.isLGBTI,
    isFree: event.isFree,
    price: event.price,
    priceMin: event.priceMin,
    priceMax: event.priceMax,
    ticketUrl: event.ticketUrl,
    sourceUrl: event.sourceUrl,
    imageUrl: event.imageUrl,
    imageWidth: event.imageWidth ?? null,
    imageHeight: event.imageHeight ?? null,
    imageColor: event.imageColor ?? null,
    imageBlur: event.imageBlur ?? null,
    imageDisplay: event.imageDisplay ?? null,
    imageAsset: event.imageAsset ?? null,
    latitude: event.latitude,
    longitude: event.longitude,
  }
}

/** The delegates the follow store reads and writes. Tests pass a fake. */
export type FollowDb = Pick<PrismaClient, 'promoterFollow' | 'venueFollow'>

/** Follow rows this person created in the last hour, both kinds. */
export async function recentFollowWrites(db: FollowDb, userId: string, now = new Date()): Promise<number> {
  const since = new Date(now.getTime() - 60 * 60 * 1000)
  const [promoters, venues] = await Promise.all([
    db.promoterFollow.count({ where: { followerId: userId, createdAt: { gte: since } } }),
    db.venueFollow.count({ where: { userId, createdAt: { gte: since } } }),
  ])
  return promoters + venues
}

export type SetFollowResult =
  | { status: 200; following: boolean; changed: boolean }
  | { status: 429; error: string; code: 'follow_rate_limited' }

/**
 * Idempotent promoter follow toggle on the web's own table. Adding a
 * new row spends the hourly allowance; re-asserting an existing
 * follow and removing one never do.
 */
export async function setPromoterFollow(
  db: FollowDb,
  input: { followerId: string; promoterId: string; follow: boolean; now?: Date },
): Promise<SetFollowResult> {
  const existing = await db.promoterFollow.findUnique({
    where: { followerId_promoterId: { followerId: input.followerId, promoterId: input.promoterId } },
    select: { followerId: true },
  })
  if (input.follow === !!existing) return { status: 200, following: input.follow, changed: false }
  if (!input.follow) {
    await db.promoterFollow.deleteMany({
      where: { followerId: input.followerId, promoterId: input.promoterId },
    })
    return { status: 200, following: false, changed: true }
  }
  if (followRateLimited(await recentFollowWrites(db, input.followerId, input.now))) {
    return { status: 429, error: 'Too many follows in the last hour. Try again later.', code: 'follow_rate_limited' }
  }
  await db.promoterFollow.createMany({
    data: [{ followerId: input.followerId, promoterId: input.promoterId }],
    skipDuplicates: true,
  })
  return { status: 200, following: true, changed: true }
}

/**
 * Idempotent venue follow toggle on the web's own table. The row is
 * keyed exactly as the venue page keys it — venueKey(name, city) —
 * while reads and removals also honour the venue's own key, the same
 * pair venueFollowerCount counts, so a follow recorded under either
 * spelling is one follow here.
 */
export async function setVenueFollow(
  db: FollowDb,
  input: {
    userId: string
    /** Primary key to write: venueKey(name, city), as the web writes it. */
    key: string
    /** Every key this venue's follows may sit under, primary first. */
    keys: string[]
    venueName: string
    city: string | null
    follow: boolean
    now?: Date
  },
): Promise<SetFollowResult> {
  const existing = await db.venueFollow.findFirst({
    where: { userId: input.userId, venueKey: { in: input.keys } },
    select: { venueKey: true },
  })
  if (input.follow === !!existing) {
    // A re-assert under the primary key still refreshes the stored
    // name/city spelling, exactly as the web upsert does.
    if (input.follow && existing?.venueKey === input.key) {
      await db.venueFollow.upsert({
        where: { userId_venueKey: { userId: input.userId, venueKey: input.key } },
        create: { userId: input.userId, venueKey: input.key, venueName: input.venueName, city: input.city },
        update: { venueName: input.venueName, city: input.city },
      })
    }
    return { status: 200, following: input.follow, changed: false }
  }
  if (!input.follow) {
    await db.venueFollow.deleteMany({
      where: { userId: input.userId, venueKey: { in: input.keys } },
    })
    return { status: 200, following: false, changed: true }
  }
  if (followRateLimited(await recentFollowWrites(db, input.userId, input.now))) {
    return { status: 429, error: 'Too many follows in the last hour. Try again later.', code: 'follow_rate_limited' }
  }
  await db.venueFollow.upsert({
    where: { userId_venueKey: { userId: input.userId, venueKey: input.key } },
    create: { userId: input.userId, venueKey: input.key, venueName: input.venueName, city: input.city },
    update: { venueName: input.venueName, city: input.city },
  })
  return { status: 200, following: true, changed: true }
}

/** The delegates the public-promoter resolver reads. Tests pass a fake. */
export type PublicPromoterDb = Pick<PrismaClient, 'user' | 'event'>

/**
 * Resolve a promoter id to its public profile row, or null. The
 * judgement is the organiser page's own: PROMOTER role, organisation
 * name, at least one published listing, no test markers
 * (lib/public-promoter). A consumer, a private or test promoter and
 * a nonexistent id are indistinguishable — all null, all 404 — and
 * the personal name and email the predicate reads never leave here.
 */
export async function resolvePublicPromoter(
  db: PublicPromoterDb,
  id: string,
): Promise<PublicPromoterRow | null> {
  if (!id || id.length > 128) return null
  const user = await db.user.findUnique({
    where: { id },
    select: {
      id: true, name: true, orgName: true, email: true, bio: true,
      website: true, image: true, homeCity: true, role: true,
    },
  })
  if (!user || user.role !== 'PROMOTER') return null
  const published = await db.event.count({
    where: { promoterId: id, ...publicListingFilter() },
  })
  if (!isPublicPromoterProfile({
    orgName: user.orgName, name: user.name, email: user.email, publishedListings: published,
  })) return null
  return {
    id: user.id,
    orgName: user.orgName,
    bio: user.bio,
    website: user.website,
    image: user.image,
    homeCity: user.homeCity,
  }
}
