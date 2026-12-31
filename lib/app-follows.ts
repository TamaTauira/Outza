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
import { heldBackTitle, publicSpanEligibility, redactCommunityPublic } from '@/lib/community-shared'
import { hiddenFromPublic } from '@/lib/listing-visibility'
import { publicDisplayManifest } from '@/lib/images/display-spec'
import { publicImageAsset } from '@/lib/images/spec'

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
  // A backslash anywhere is refused: browsers read /\host and
  // https:\\host as protocol-relative / host-swapping spellings,
  // so no legitimate stored link needs one.
  if (/[\\\s\u0000-\u001f\u007f]/.test(trimmed)) return null
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  // Site-relative paths are first-party links (holding art, internal
  // pages); a protocol-relative //host is not.
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return trimmed
  return null
}

/**
 * A social profile link: a full http(s) URL passes, a bare handle
 * (@name or name) normalises to the profile URL the web page builds,
 * anything else (a path fragment, a javascript: value) is null.
 */
const SOCIAL_HOSTS: Record<string, string[]> = {
  'instagram.com': ['instagram.com', 'www.instagram.com', 'm.instagram.com'],
  // l.facebook.com is the outbound redirector (l.php?u=<anywhere>):
  // never a profile host, however it is spelled.
  'facebook.com': ['facebook.com', 'www.facebook.com', 'm.facebook.com', 'web.facebook.com', 'fb.com', 'www.fb.com', 'm.fb.com'],
  'threads.net': ['threads.net', 'www.threads.net', 'threads.com', 'www.threads.com'],
  'threads.com': ['threads.com', 'www.threads.com', 'threads.net', 'www.threads.net'],
  'tiktok.com': ['tiktok.com', 'www.tiktok.com', 'm.tiktok.com'],
  'x.com': ['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'],
  'twitter.com': ['twitter.com', 'www.twitter.com', 'mobile.twitter.com', 'x.com', 'www.x.com', 'mobile.x.com'],
  'youtube.com': ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be'],
  'linkedin.com': ['linkedin.com', 'www.linkedin.com'],
}

/** Path first-segments that are site plumbing, never a profile. */
const SOCIAL_RESERVED_PATHS = new Set([
  'login', 'signup', 'sign-up', 'signin', 'sign-in', 'share', 'sharer', 'watch', 'results',
  'search', 'explore', 'home', 'settings', 'privacy', 'terms', 'help', 'about', 'accounts',
  'oauth', 'dialog', 'plugins', 'tr', 'redirect', 'out', 'intent',
])

const SOCIAL_RESERVED_BY_HOST: Record<string, Set<string>> = {
  'facebook.com': new Set(['events', 'groups', 'watch', 'marketplace', 'gaming', 'pages', 'people', 'photo', 'photos', 'video', 'videos', 'reel', 'reels', 'stories', 'story', 'posts', 'l.php', 'sharer.php', 'profile.php', 'help', 'login', 'reg', 'recover', 'checkpoint', 'settings', 'notifications', 'messages', 'friends', 'memories', 'saved', 'ads', 'business', 'developers']),
  'instagram.com': new Set(['p', 'reel', 'reels', 'stories', 'story', 'tv', 'explore', 'accounts', 'direct', 'about', 'legal', 'developer', 'press', 'api', 'oauth', 'challenge', 'session', 'emails']),
  'threads.net': new Set(['t', 'post', 'search', 'activity', 'insights', 'login', 'signup', 'about', 'privacy', 'terms']),
  'threads.com': new Set(['t', 'post', 'search', 'activity', 'insights', 'login', 'signup', 'about', 'privacy', 'terms']),
  'tiktok.com': new Set(['video', 'tag', 'music', 'live', 'discover', 'following', 'foryou', 'upload', 'login', 'signup', 'about', 'legal', 'business', 'creators', 'effects', 'sticker', 'share']),
  'x.com': new Set(['i', 'home', 'explore', 'search', 'notifications', 'messages', 'settings', 'login', 'signup', 'logout', 'compose', 'hashtag', 'intent', 'share', 'tos', 'privacy', 'about', 'help', 'account', 'following', 'followers', 'lists', 'topics', 'moments', 'status']),
  'twitter.com': new Set(['i', 'home', 'explore', 'search', 'notifications', 'messages', 'settings', 'login', 'signup', 'logout', 'compose', 'hashtag', 'intent', 'share', 'tos', 'privacy', 'about', 'help', 'account', 'following', 'followers', 'lists', 'topics', 'moments', 'status']),
  'youtube.com': new Set(['watch', 'shorts', 'live', 'playlist', 'results', 'feed', 'premium', 'music', 'gaming', 'news', 'sports', 'account', 'upload', 'studio', 'about', 't', 'embed', 'clip', 'hashtag']),
  'linkedin.com': new Set(['jobs', 'feed', 'pulse', 'posts', 'events', 'groups', 'learning', 'sales', 'talent', 'ads', 'help', 'login', 'signup', 'authwall', 'uas', 'mynetwork', 'messaging', 'notifications', 'search', 'company-admin']),
}

const HANDLE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Profile-shaped only (RED #787 M3): a social link that leaves is
 * this venue's profile on that network, never a post, event,
 * group, redirector or site path wearing the network's host.
 * Typed prefixes (linkedin /in/, youtube /channel/) must carry a
 * non-empty name segment; a bare prefix or a bare '@' is plumbing.
 */
function socialPathSane(host: string, url: URL): boolean {
  let segments: string[]
  try { segments = url.pathname.split('/').filter(Boolean).map((seg) => decodeURIComponent(seg)) } catch { return false }
  if (!segments.length) return false
  if (segments.some((seg) => seg === '.' || seg === '..' || /[\s\u0000-\u001f\u007f\\]/.test(seg))) return false
  const first = segments[0].toLowerCase()
  if (SOCIAL_RESERVED_PATHS.has(first)) return false
  if (SOCIAL_RESERVED_BY_HOST[host]?.has(first) && !(host === 'facebook.com' && (first === 'profile.php' || first === 'people' || first === 'pages'))) return false
  // Redirector shapes on any host: l.php / redirect / out with a
  // target parameter never leave as a "profile".
  if (/^(l\.php|redirect|out|away|exit)$/.test(first)) return false
  if (host === 'linkedin.com') {
    return ['in', 'company', 'school', 'showcase'].includes(first)
      && segments.length === 2 && HANDLE.test(segments[1])
  }
  if (host === 'youtube.com') {
    if (url.hostname.toLowerCase() === 'youtu.be') return segments.length === 1 && HANDLE.test(segments[0])
    if (first.startsWith('@')) return segments.length === 1 && segments[0].length > 1 && HANDLE.test(segments[0].slice(1))
    return ['channel', 'c', 'user'].includes(first) && segments.length === 2 && HANDLE.test(segments[1])
  }
  if (host === 'facebook.com') {
    if (first === 'profile.php') return segments.length === 1 && /^\d+$/.test(url.searchParams.get('id') ?? '')
    if (first === 'people' || first === 'pages') return segments.length === 3 && HANDLE.test(segments[1]) && /^\d+$/.test(segments[2])
    return segments.length === 1 && HANDLE.test(segments[0])
  }
  if (host === 'tiktok.com') {
    return segments.length === 1 && segments[0].startsWith('@') && segments[0].length > 1 && HANDLE.test(segments[0].slice(1))
  }
  // instagram / threads / x: one handle segment, nothing deeper —
  // /p/<id>, /t/<id> and /<handle>/status/<id> are posts.
  return segments.length === 1 && HANDLE.test(segments[0].replace(/^@/, ''))
}

export function safeSocialUrl(value: string | null | undefined, host: string): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (/^https?:\/\//i.test(trimmed)) {
    // Host allowlist per network: a stored URL for another host —
    // including userinfo tricks (https://instagram.com@evil.example)
    // and lookalikes (instagram.com.evil.example) — is not this
    // network's profile link and never leaves. https only: a plain
    // http profile link does not leave either.
    if (!/^https:\/\//i.test(trimmed)) return null
    const clean = safeHttpUrl(trimmed)
    if (!clean) return null
    let url: URL
    try { url = new URL(clean) } catch { return null }
    if (url.username || url.password || url.port) return null
    const wanted = host.toLowerCase()
    const hostname = url.hostname.toLowerCase()
    const allowed = SOCIAL_HOSTS[wanted] ?? [wanted]
    // LinkedIn country subdomains (au.linkedin.com and kin) are the
    // same network; no other network gets a subdomain wildcard.
    const hostOk = allowed.includes(hostname)
      || (wanted === 'linkedin.com' && /^[a-z]{2,3}\.linkedin\.com$/.test(hostname))
    if (!hostOk) return null
    return socialPathSane(wanted, url) ? clean : null
  }
  const handle = trimmed.replace(/^@/, '')
  // Dot-only / dot-edged handles ('..', '.name', 'name..x') resolve
  // as path traversal against the profile host, never as a profile.
  if (!/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/.test(handle) || handle.length > 64) return null
  if (SOCIAL_RESERVED_PATHS.has(handle.toLowerCase())) return null
  if (SOCIAL_RESERVED_BY_HOST[host.toLowerCase()]?.has(handle.toLowerCase())) return null
  return `https://${host}/${handle}`
}

/** Bound a public text field; stored copy longer than this truncates. */
export function boundedText(value: string | null | undefined, max: number): string | null {
  if (value == null) return null
  return value.length > max ? value.slice(0, max) : value
}

export function boundedList(values: string[] | null | undefined, maxItems: number, maxChars: number): string[] {
  return (values ?? []).slice(0, maxItems).map((v) => String(v).slice(0, maxChars))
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
    bio: boundedText(row.bio, 2000),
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
    address: boundedText(row.address, 300),
    website: safeHttpUrl(row.website),
    description: boundedText(row.description, 4000),
    contactPhone: row.contactPhone,
    instagram: safeSocialUrl(row.instagram, 'instagram.com'),
    facebook: safeSocialUrl(row.facebook, 'facebook.com'),
    categories: boundedList(row.categories, 24, 80),
    facilities: boundedList(row.facilities, 24, 80),
    accessibilityInfo: boundedText(row.accessibilityInfo, 2000),
    gettingThere: boundedText(row.gettingThere, 2000),
    hours: venueHoursLine(row),
    hoursNote: boundedText(row.hoursNote, 500),
    openTime: row.openTime,
    closeTime: row.closeTime,
    logoUrl: safeHttpUrl(row.logoUrl),
    photos: (row.photos ?? []).map(safeHttpUrl).filter(Boolean).slice(0, 12) as string[],
    announcement: boundedText(row.announcement, 1000),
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
  const imageUrl = safeHttpUrl(event.imageUrl)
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
    subTags: boundedList(event.subTags, 24, 80),
    isLGBTI: event.isLGBTI,
    isFree: event.isFree,
    price: event.price,
    priceMin: event.priceMin,
    priceMax: event.priceMax,
    ticketUrl: safeHttpUrl(event.ticketUrl),
    sourceUrl: safeHttpUrl(event.sourceUrl),
    imageUrl,
    // Picture-derived fields clear with a redacted/absent picture:
    // the blur is a miniature of it.
    imageWidth: imageUrl ? event.imageWidth ?? null : null,
    imageHeight: imageUrl ? event.imageHeight ?? null : null,
    imageColor: imageUrl ? event.imageColor ?? null : null,
    imageBlur: imageUrl ? event.imageBlur ?? null : null,
    // A redacted/absent image must not survive through a derivative
    // manifest, and pipeline internals never leave (board-feed
    // shaping already sanitises; this is the door-side twin).
    imageDisplay: imageUrl ? publicDisplayManifest(event.imageDisplay) : null,
    imageAsset: imageUrl ? publicImageAsset(event.imageAsset as Parameters<typeof publicImageAsset>[0]) : null,
    latitude: event.latitude,
    longitude: event.longitude,
  }
}

/** The delegates the follow store reads and writes. Tests pass a fake. */
export type FollowDb = Pick<PrismaClient, 'promoterFollow' | 'venueFollow'>

/**
 * The store as production passes it: the full client, whose
 * $transaction runs the write under a per-person advisory lock so
 * parallel duplicates serialise — the second sees the first's row,
 * reports changed:false, and spends no allowance and no metric.
 * A fake without $transaction (unit tests) runs unlocked; the
 * createMany count still derives `changed` from the actual insert.
 */
export type FollowStore = FollowDb & {
  // Prisma's interactive-transaction form; typed loosely so the full
  // client assigns without a cast at every door.
  $transaction?: (fn: (tx: any) => Promise<any>) => Promise<any>
}

async function withFollowLock<T>(db: FollowStore, userId: string, fn: (tx: FollowDb) => Promise<T>): Promise<T> {
  if (!db.$transaction) return fn(db)
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`follow:${userId}`}))`
    return fn(tx)
  })
}

/**
 * Spends one new-follow allowance for this person; false when the
 * hourly cap is reached. Production doors pass the durable atomic
 * counter (lib/follow-allowance over the UploadRateLimit table), so
 * the cap counts write attempts in the window — unfollowing does
 * not refund it, and parallel attempts cannot both slip past.
 */
export type TakeFollowAllowance = (tx?: unknown) => Promise<boolean>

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

const RATE_LIMITED: SetFollowResult = {
  status: 429,
  error: 'Too many follows in the last hour. Try again later.',
  code: 'follow_rate_limited',
}

async function allowanceSpent(
  db: FollowDb,
  userId: string,
  takeAllowance: TakeFollowAllowance | undefined,
  now: Date | undefined,
): Promise<boolean> {
  // The counter runs on the transaction client when the door wired
  // it that way: taking it on the global pool while this transaction
  // holds a connection (and the per-person lock) can starve a small
  // pool into deadlock-by-exhaustion. Transactional spend also means
  // a follow that rolls back refunds its attempt — bounded to the
  // error path, and the cap still counts every committed attempt.
  if (takeAllowance) return takeAllowance(db)
  // No counter wired (unit fakes): fall back to counting surviving
  // rows. Production doors always wire the counter — the wiring
  // test pins that — because this count is refundable by unfollow.
  return !followRateLimited(await recentFollowWrites(db, userId, now))
}

/**
 * Idempotent promoter follow toggle on the web's own table. Adding a
 * new row spends the hourly allowance; re-asserting an existing
 * follow and removing one never do. `changed` is derived from the
 * actual insert/delete count, under the per-person lock when the
 * store provides one.
 */
export async function setPromoterFollow(
  db: FollowStore,
  input: { followerId: string; promoterId: string; follow: boolean; now?: Date; takeAllowance?: TakeFollowAllowance },
): Promise<SetFollowResult> {
  return withFollowLock(db, input.followerId, async (tx) => {
    const existing = await tx.promoterFollow.findUnique({
      where: { followerId_promoterId: { followerId: input.followerId, promoterId: input.promoterId } },
      select: { followerId: true },
    })
    if (input.follow === !!existing) return { status: 200, following: input.follow, changed: false }
    if (!input.follow) {
      const removed = await tx.promoterFollow.deleteMany({
        where: { followerId: input.followerId, promoterId: input.promoterId },
      })
      return { status: 200, following: false, changed: removed.count > 0 }
    }
    if (!(await allowanceSpent(tx, input.followerId, input.takeAllowance, input.now))) return RATE_LIMITED
    const created = await tx.promoterFollow.createMany({
      data: [{ followerId: input.followerId, promoterId: input.promoterId }],
      skipDuplicates: true,
    })
    return { status: 200, following: true, changed: created.count > 0 }
  })
}

/**
 * Idempotent venue follow toggle on the web's own table. The row is
 * keyed exactly as the venue page keys it — venueKey(name, city) —
 * while reads and removals also honour the venue's own key, the same
 * pair venueFollowerCount counts, so a follow recorded under either
 * spelling is one follow here. Removal judges every key spelling
 * the caller can name, so it works when the venue record is gone.
 */
export async function setVenueFollow(
  db: FollowStore,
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
    takeAllowance?: TakeFollowAllowance
  },
): Promise<SetFollowResult> {
  return withFollowLock(db, input.userId, async (tx) => {
    const existing = await tx.venueFollow.findFirst({
      where: { userId: input.userId, venueKey: { in: input.keys } },
      select: { venueKey: true },
    })
    if (input.follow === !!existing) {
      // A re-assert under the primary key still refreshes the stored
      // name/city spelling, exactly as the web upsert does.
      if (input.follow && existing?.venueKey === input.key) {
        await tx.venueFollow.upsert({
          where: { userId_venueKey: { userId: input.userId, venueKey: input.key } },
          create: { userId: input.userId, venueKey: input.key, venueName: input.venueName, city: input.city },
          update: { venueName: input.venueName, city: input.city },
        })
      }
      return { status: 200, following: input.follow, changed: false }
    }
    if (!input.follow) {
      const removed = await tx.venueFollow.deleteMany({
        where: { userId: input.userId, venueKey: { in: input.keys } },
      })
      return { status: 200, following: false, changed: removed.count > 0 }
    }
    if (!(await allowanceSpent(tx, input.userId, input.takeAllowance, input.now))) return RATE_LIMITED
    await tx.venueFollow.upsert({
      where: { userId_venueKey: { userId: input.userId, venueKey: input.key } },
      create: { userId: input.userId, venueKey: input.key, venueName: input.venueName, city: input.city },
      update: { venueName: input.venueName, city: input.city },
    })
    // Under the per-person lock the existing-check above is exact, so
    // reaching the upsert means this call created the follow.
    return { status: 200, following: true, changed: true }
  })
}

/** A venue as named on public listings (grouped name/city rows). */
export type ListedVenueRow = { venueName: string; city: string }

/**
 * Resolve a caller-named venue against the venues public listings
 * actually name. A supplied city must agree with a listing's city —
 * a real venue in another city never validates an invented
 * name+city pair. The canonical name/city come from the listing
 * row, never the caller's spelling. With no city supplied and
 * listings in several cities, the declared rule is deterministic:
 * first city, then name, alphabetical (case-insensitive) — the
 * follow is canonical either way, never caller-invented.
 */
/**
 * Codepoint order on the lowercased value, then the raw value —
 * never localeCompare, whose answer depends on the runtime's ICU
 * locale/collation and can disagree with the database's ORDER BY
 * collation, so a capped fetch and this sort could pick different
 * winners for the same rows.
 */
function compareFolded(a: string, b: string): number {
  const la = a.toLowerCase()
  const lb = b.toLowerCase()
  if (la !== lb) return la < lb ? -1 : 1
  if (a !== b) return a < b ? -1 : 1
  return 0
}

export function resolveListedVenue(
  rows: ListedVenueRow[],
  city: string | null | undefined,
): ListedVenueRow | null {
  const wanted = (city ?? '').trim().toLowerCase()
  const pool = rows.filter(
    (row) => row.venueName?.trim() && row.city?.trim() && (!wanted || row.city.trim().toLowerCase() === wanted),
  )
  if (!pool.length) return null
  const sorted = [...pool].sort((a, b) =>
    compareFolded(a.city, b.city) || compareFolded(a.venueName, b.venueName))
  return { venueName: sorted[0].venueName, city: sorted[0].city }
}

export type VenueRecordRow = { key: string; name: string; city: string; id?: string }

/**
 * Resolve a caller-named venue against venue RECORDS, the twin of
 * resolveListedVenue with the same declared ambiguity rule: an exact
 * key match wins; otherwise a supplied city must agree, and with no
 * city and same-named records in several cities the first city, then
 * name, then key, alphabetical (case-insensitive) wins — never
 * whichever row the database returned first.
 */
export function resolveVenueRecord(
  rows: VenueRecordRow[],
  input: { key: string; city: string | null | undefined },
): VenueRecordRow | null {
  const byKey = rows
    .filter((row) => row.key === input.key)
    // Duplicate keys resolve deterministically (first id), never by
    // whichever row the database returned first.
    .sort((a, b) => compareFolded(a.id ?? '', b.id ?? '') || compareFolded(a.name, b.name) || compareFolded(a.city, b.city))[0]
  if (byKey) return byKey
  const wanted = (input.city ?? '').trim().toLowerCase()
  const pool = rows.filter((row) => row.name?.trim() && row.city?.trim() && (!wanted || row.city.trim().toLowerCase() === wanted))
  if (!pool.length) return null
  return [...pool].sort((a, b) =>
    compareFolded(a.city, b.city) ||
    compareFolded(a.name, b.name) ||
    compareFolded(a.key, b.key) ||
    compareFolded(a.id ?? '', b.id ?? ''))[0]
}

/**
 * Next-event ordering, declared: an event that has not started yet
 * (its date reaches today) is the next event ahead of one already
 * ongoing from an earlier date — "next" means upcoming, and the
 * ongoing run is the fallback when nothing upcoming survives.
 * Within each bucket: date, then time (untimed last), then id.
 */
export function compareNextEventCandidates(
  a: { date: Date; endDate?: Date | null; endsAt?: Date | null; time: string | null; id: string; city?: string | null },
  b: { date: Date; endDate?: Date | null; endsAt?: Date | null; time: string | null; id: string; city?: string | null },
  today: Date | ((city: string | null | undefined) => Date),
): number {
  // The upcoming/ongoing bucket is judged on the event's own city
  // today: a Perth event dated Perth-today is upcoming even when
  // Sydney has already rolled to tomorrow.
  const todayFor = typeof today === 'function' ? today : () => today
  const bucket = (row: { date: Date; city?: string | null }) =>
    (row.date.getTime() >= todayFor(row.city).getTime() ? 0 : 1)
  // Times compare as minutes, never as strings: '9:00' sorts after
  // '10:00' lexically, and a 12-hour spelling must not win either.
  const minutes = (time: string | null) => {
    const m = time?.trim().match(/^(\d{1,2}):(\d{2})(?:\s*([ap])\.?m\.?)?$/i)
    if (!m) return Number.POSITIVE_INFINITY
    let h = Number(m[1])
    const min = Number(m[2])
    if (min > 59) return Number.POSITIVE_INFINITY
    if (m[3]) {
      if (h < 1 || h > 12) return Number.POSITIVE_INFINITY
      h = (h % 12) + (m[3].toLowerCase() === 'p' ? 12 : 0)
    } else if (h > 23) return Number.POSITIVE_INFINITY
    return h * 60 + min
  }
  const byId = a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  if (bucket(a) !== bucket(b)) return bucket(a) - bucket(b)
  if (bucket(a) === 1) {
    // Ongoing fallback order: soonest to finish first (endsAt,
    // then endDate, open-ended last), then most recently started —
    // never the longest-running row first by start date alone.
    const endOf = (row: typeof a) => row.endsAt?.getTime() ?? row.endDate?.getTime() ?? Number.POSITIVE_INFINITY
    if (endOf(a) !== endOf(b)) return endOf(a) - endOf(b)
    return b.date.getTime() - a.date.getTime() || byId
  }
  return a.date.getTime() - b.date.getTime() ||
    (minutes(a.time) === minutes(b.time) ? 0 : minutes(a.time) - minutes(b.time)) ||
    byId
}

/**
 * Tag (preferred-category) toggle under the same per-person lock as
 * venue/promoter follows: the read-modify-write of
 * preferredCategories serialises, so parallel toggles cannot lose
 * each other's update or both report `changed` (double metric).
 */
export type TagFollowDb = {
  // Loosely typed like FollowStore.$transaction, so the full Prisma
  // client (and its transaction client) assigns without a cast.
  user: any
}
export async function setTagFollow(
  db: FollowStore & TagFollowDb,
  input: { userId: string; tag: string; follow: boolean },
): Promise<{ tags: string[]; changed: boolean }> {
  return withFollowLock(db, input.userId, async (tx) => {
    const store = tx as unknown as TagFollowDb
    const user = await store.user.findUnique({
      where: { id: input.userId },
      select: { preferredCategories: true },
    })
    const current = new Set(user?.preferredCategories ?? [])
    const changed = input.follow ? !current.has(input.tag) : current.has(input.tag)
    if (input.follow) current.add(input.tag)
    else current.delete(input.tag)
    if (changed) {
      await store.user.update({
        where: { id: input.userId },
        data: { preferredCategories: [...current] },
      })
    }
    return { tags: [...current], changed }
  })
}

/**
 * Next-event date eligibility for the following list: the board's
 * span rule, plus the ongoing arm a null endsAt needs — a multi-day
 * run that started before the floor and is still inside its
 * endDate span qualifies even though no endsAt instant exists to
 * compare. A null-endsAt row whose span has ended never qualifies
 * through this arm (endDate must reach the floor).
 */
export function nextEventEligibility(floor: Date, now = new Date()) {
  return publicSpanEligibility(floor, now)
}

/** A next-event row as the following list selects it, redaction fields included. */
export type NextEventRow = {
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
  venueAddress: string | null
  suburb: string | null
  city: string
  imageUrl: string | null
  promoterId: string | null
  venueId: string | null
  communityKey: string | null
  locationVisibility: string | null
  childrenInImage: boolean | null
  imageKidSafe: boolean | null
  communityFlags: string[] | null
}

/**
 * One followed promoter/venue's next event, shaped by the same rules
 * as every public surface: a private-gathering title or a hidden
 * session is not a next event at all (null — the caller moves to the
 * following candidate), and a community listing passes through
 * redactCommunityPublic, so a school listing's street address and
 * children image never surface here. A community listing's
 * promoterId is its submitter; that is why this shaping, not the
 * raw row, is what the following list may show.
 */
export function nextEventPayload(event: NextEventRow | undefined, now = new Date()) {
  if (!event) return null
  if (heldBackTitle(event.title) || hiddenFromPublic(event, now)) return null
  const opened = redactCommunityPublic(event)
  return {
    id: opened.id,
    title: opened.title,
    date: opened.date.toISOString(),
    endDate: opened.endDate?.toISOString() ?? null,
    time: opened.time,
    endTime: opened.endTime,
    venueName: opened.venueName,
    suburb: opened.suburb,
    city: opened.city,
    imageUrl: safeHttpUrl(opened.imageUrl),
  }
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
