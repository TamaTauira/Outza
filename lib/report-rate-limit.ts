import { createHash } from 'node:crypto'
import { isIP } from 'node:net'
import { prisma } from '@/lib/db'
import { takeRateLimit } from '@/lib/upload-rate-limit'
import { emailIdentityCandidateDomains, normaliseEmailIdentity } from '@/lib/email-normalise'
import { escapeLikePattern } from '@/lib/status-judgement'

/**
 * Rate limits for the two public report endpoints (POST /api/events/[id]/report
 * and POST /api/local/[id]/report). Anyone may report, signed out included, and
 * every accepted report lands in the admin trust queue a solo operator reads,
 * so the endpoints need a bound that leaves genuine reporting untouched:
 *
 * - The identity bound never blocks a first-time identified reporter
 *   (their stored count is zero). The shared-IP bounds can block a first
 *   report from an address that has already exhausted them (anonymous
 *   15/hour, anyone 60/hour per IP) — the ceilings sit at flood-level
 *   volume, so that only bites an address already flooding or shared
 *   with one that is.
 * - A genuine user reporting several different listings in one sitting stays
 *   well under the identity allowance.
 * - Sustained flooding is throttled per identity and per client IP.
 *
 * Two bounds, deliberately kept independent:
 *
 * 1. Identity (account, else provided email), counted from the report rows
 *    the product already stores — EventReport and LocalListingReport combined,
 *    so switching surfaces does not reset the allowance. Durable and exact;
 *    no new storage. The decision itself is the pure function
 *    identityReportLimitDecision below.
 *
 * 2. Client IP, counted with the codebase's established durable counter.
 *    Trust assumption: the IP comes from platform-set forwarding headers —
 *    x-vercel-forwarded-for first, which Vercel's edge sets and a client
 *    cannot spoof; the first hop of x-forwarded-for is only a fallback
 *    (client-influenceable if a proxy is ever fronted), then x-real-ip.
 *    (takeRateLimit in lib/upload-rate-limit.ts, a Postgres fixed-window
 *    counter shared across serverless instances — no in-memory state, so no
 *    cold-start amnesia). Anonymous reporters are stored with no identity at
 *    all, so their rows cannot be counted per reporter; the IP in the
 *    platform's forwarding headers is the only per-reporter signal available
 *    for them. The IP is hashed before it becomes a counter key, so raw
 *    addresses are never stored. If no forwarding header is present there is
 *    nothing trustworthy to key on and the IP bound is skipped; if the
 *    counter store errors, the IP bound fails open (and logs), mirroring
 *    takeEventImageUpload — a broken counter must not take down reporting.
 *
 * The Local auto-hold (three distinct identified reporters, lib/local-report)
 * is unaffected: each genuine reporter is judged on their own identity, whose
 * first report always has a stored count of zero.
 */

export const REPORT_IDENTITY_LIMIT_PER_HOUR = 10
export const REPORT_IDENTITY_LIMIT_PER_DAY = 30
export const REPORT_IP_LIMIT_PER_HOUR = 60
export const REPORT_IP_LIMIT_PER_DAY = 300
export const REPORT_ANON_IP_LIMIT_PER_HOUR = 15
export const REPORT_ANON_IP_LIMIT_PER_DAY = 60
/** Guest acknowledgement (S4) caps. The ack mails an unverified typed
 *  address, so it gets its own, tighter bounds on top of the report
 *  limits: per normalised recipient inbox (plus/dot variants share
 *  one allowance, so distributed IPs cannot flood one inbox) and per
 *  client IP. Signed-in reporters are thanked at their account
 *  address exactly as before and never pass through these caps. */
export const REPORT_ACK_RECIPIENT_LIMIT_PER_DAY = 5
export const REPORT_ACK_IP_LIMIT_PER_HOUR = 10
export const REPORT_ACK_IP_LIMIT_PER_DAY = 20

/** Newest-first cap on each table's candidate fetch in
 *  recentIdentityReportTimestamps. The identity decision needs at
 *  most the day allowance (30) of the identity's own rows to judge;
 *  500 newest same-domain (or same-account) rows per table is far
 *  past that, and if a flood of other same-domain reports ever
 *  saturated the window, the atomic identity counter below is the
 *  enforcing bound — the stored-row read is the durable belt to its
 *  braces, never the only control. */
export const REPORT_IDENTITY_CANDIDATE_TAKE = 500

export const REPORT_WINDOW_HOUR_MS = 60 * 60 * 1000
export const REPORT_WINDOW_DAY_MS = 24 * 60 * 60 * 1000

export type ReportIdentity = { type: 'user'; value: string } | { type: 'email'; value: string }

/** The reporter identity the identity bound judges: the account when signed
 *  in, else the email the reporter provided, else null (anonymous). Emails
 *  are normalised to inbox identity (lib/email-normalise) so case,
 *  plus-tag and Gmail dot variants of one inbox share one allowance. */
export function reportIdentity(input: { userId?: string | null; email?: string | null }): ReportIdentity | null {
  if (input.userId) return { type: 'user', value: input.userId }
  // Normalised inbox identity: plus-tag and Gmail dot variants of
  // one inbox share one allowance instead of each minting a fresh
  // identity (the ack-spam vector the guest thanks mail opened).
  const email = normaliseEmailIdentity(input.email)
  if (email) return { type: 'email', value: email }
  return null
}

/** Counter and log key for an identity. Namespaced so an account id and an
 *  email can never collide, and so report keys can never collide with the
 *  upload limiter's keys in the shared counter table. */
export function reportIdentityKey(identity: ReportIdentity): string {
  return identity.type === 'user' ? `report:user:${identity.value}` : `report:email:${identity.value}`
}

/** The client IP from the platform's forwarding headers, in trust order:
 *  x-vercel-forwarded-for first (set by Vercel's edge; a client cannot
 *  spoof it, so a forged x-forwarded-for is ignored on Vercel), then the
 *  first hop of x-forwarded-for as a fallback, then x-real-ip. Null when
 *  no header carries a usable value. */
/** One spelling per address, so rate-limit keys cannot be rotated by
 *  respelling the same IP: IPv6 case, zero-compression and leading
 *  zeros collapse, a zone id is dropped, and an IPv4-mapped IPv6
 *  address (::ffff:1.2.3.4, in either spelling) canonicalises to the
 *  IPv4 form. Anything that is not an IP returns null. */
export function canonicalIp(value: string | null | undefined): string | null {
  const raw = value?.trim().toLowerCase().split('%')[0]
  if (!raw || !isIP(raw)) return null
  if (isIP(raw) === 4) return raw.split('.').map((o) => String(Number(o))).join('.')
  // Expand IPv6 to eight 16-bit groups (an embedded IPv4 tail counts
  // as two groups).
  let addr = raw
  const v4Tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(addr)
  if (v4Tail) {
    const [a, b, c, d] = v4Tail[1].split('.').map(Number)
    addr = `${addr.slice(0, v4Tail.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`
  }
  const [head, tail] = addr.split('::')
  const headGroups = head ? head.split(':') : []
  const tailGroups = tail ? tail.split(':') : []
  const groups = addr.includes('::')
    ? [...headGroups, ...Array(8 - headGroups.length - tailGroups.length).fill('0'), ...tailGroups]
    : headGroups
  if (groups.length !== 8) return null
  const nums = groups.map((g) => parseInt(g || '0', 16))
  // IPv4-mapped: ::ffff:a.b.c.d is the IPv4 address a.b.c.d.
  if (nums.slice(0, 5).every((n) => n === 0) && nums[5] === 0xffff) {
    return [nums[6] >> 8, nums[6] & 0xff, nums[7] >> 8, nums[7] & 0xff].join('.')
  }
  const hex = nums.map((n) => n.toString(16))
  // Compress the longest run of zero groups (length >= 2), first wins.
  let bestStart = -1, bestLen = 0, runStart = -1, runLen = 0
  nums.forEach((n, i) => {
    if (n === 0) { if (runStart < 0) { runStart = i; runLen = 1 } else runLen++ }
    else { runStart = -1; runLen = 0 }
    if (runLen > bestLen) { bestLen = runLen; bestStart = runStart }
  })
  if (bestLen < 2) return hex.join(':')
  return `${hex.slice(0, bestStart).join(':')}::${hex.slice(bestStart + bestLen).join(':')}`
}

export function clientIpFromHeaders(get: (name: string) => string | null): string | null {
  const usable = (value: string | null | undefined): string | null => {
    const first = value?.split(',')[0]?.trim()
    // A real IP or nothing: any other string ('unknown', rotating
    // garbage in a client-influenceable fallback header) must fall
    // through to the next header and ultimately to null — the
    // callers' shared 'unknown' bucket — never mint a fresh
    // rate-limit key per forged value. A real IP is canonicalised,
    // so respellings of one address share one allowance.
    return canonicalIp(first)
  }
  return usable(get('x-vercel-forwarded-for')) ?? usable(get('x-forwarded-for')) ?? usable(get('x-real-ip'))
}

function hashIp(ip: string): string {
  return createHash('sha256').update(canonicalIp(ip) ?? ip).digest('hex').slice(0, 32)
}

/** Counter key for the IP bound that applies to every reporter. */
export function reportIpKey(ip: string): string {
  return `report:ip:${hashIp(ip)}`
}

/** Counter key for the tighter IP bound that applies to anonymous reporters
 *  only. Distinct from reportIpKey, so the two allowances never share a count. */
export function reportAnonIpKey(ip: string): string {
  return `report:anon-ip:${hashIp(ip)}`
}

export type ReportLimitWindow = 'hour' | 'day'

export type IdentityReportLimitDecision = {
  allowed: boolean
  retryAfterSec: number
  limitedBy: ReportLimitWindow | null
  hourCount: number
  dayCount: number
}

/**
 * Pure sliding-window decision over the created-at timestamps of one
 * identity's stored reports. A report counts against the hour window while
 * it is younger than an hour, and against the day window while it is younger
 * than a day. The identity is allowed while both counts stay under their
 * limits; when blocked, retryAfterSec is when the oldest report inside the
 * tripped window ages out of it. Timestamps outside the day window are
 * ignored, so an old flood never blocks a reporter forever.
 */
export function identityReportLimitDecision(
  timestamps: Date[],
  now: Date,
  limits: { perHour: number; perDay: number } = { perHour: REPORT_IDENTITY_LIMIT_PER_HOUR, perDay: REPORT_IDENTITY_LIMIT_PER_DAY },
): IdentityReportLimitDecision {
  const nowMs = now.getTime()
  const withinDay = timestamps.map((t) => t.getTime()).filter((ms) => nowMs - ms < REPORT_WINDOW_DAY_MS && ms <= nowMs).sort((a, b) => a - b)
  const withinHour = withinDay.filter((ms) => nowMs - ms < REPORT_WINDOW_HOUR_MS)
  const dayCount = withinDay.length
  const hourCount = withinHour.length
  if (hourCount >= limits.perHour) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((withinHour[0] + REPORT_WINDOW_HOUR_MS - nowMs) / 1000)), limitedBy: 'hour', hourCount, dayCount }
  }
  if (dayCount >= limits.perDay) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((withinDay[0] + REPORT_WINDOW_DAY_MS - nowMs) / 1000)), limitedBy: 'day', hourCount, dayCount }
  }
  return { allowed: true, retryAfterSec: 0, limitedBy: null, hourCount, dayCount }
}

/** The stored-report timestamps for one identity over the last day, from both
 *  report tables combined. Email matching is case-insensitive because the
 *  routes store the address as typed. Every fetch is capped newest-first
 *  (REPORT_IDENTITY_CANDIDATE_TAKE per table) so a public endpoint never
 *  pulls an unbounded same-domain day of reports into memory. */
export async function recentIdentityReportTimestamps(identity: ReportIdentity, now = new Date()): Promise<Date[]> {
  const since = new Date(now.getTime() - REPORT_WINDOW_DAY_MS)
  if (identity.type === 'user') {
    const [events, local] = await Promise.all([
      prisma.eventReport.findMany({
        where: { userId: identity.value, createdAt: { gte: since } },
        select: { createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: REPORT_IDENTITY_CANDIDATE_TAKE,
      }),
      prisma.localListingReport.findMany({
        where: { userId: identity.value, createdAt: { gte: since } },
        select: { createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: REPORT_IDENTITY_CANDIDATE_TAKE,
      }),
    ])
    return [...events, ...local].map((r) => r.createdAt)
  }
  // Email identity is the normalised inbox, but rows store the
  // address as typed (plus-tags and all). Fetch the day's candidate
  // rows under the identity's domain(s) and keep the ones that
  // normalise to this inbox, so variants count together. The domain
  // is sanitised before it reaches the endsWith pattern:
  // emailIdentityCandidateDomains rejects anything that is not plain
  // hostname labels (LIKE wildcards %/_ included), and a rejected
  // domain fetches nothing — the atomic identity counter in
  // checkReportRateLimit still bounds that identity.
  const domains = emailIdentityCandidateDomains(identity.value)
  if (!domains.length) return []
  const candidate = {
    createdAt: { gte: since },
    OR: domains.map((domain) => ({ email: { endsWith: escapeLikePattern(`@${domain}`), mode: 'insensitive' as const } })),
  }
  const [events, local] = await Promise.all([
    prisma.eventReport.findMany({
      where: candidate,
      select: { createdAt: true, email: true },
      orderBy: { createdAt: 'desc' },
      take: REPORT_IDENTITY_CANDIDATE_TAKE,
    }),
    prisma.localListingReport.findMany({
      where: candidate,
      select: { createdAt: true, email: true },
      orderBy: { createdAt: 'desc' },
      take: REPORT_IDENTITY_CANDIDATE_TAKE,
    }),
  ])
  return [...events, ...local]
    .filter((r) => normaliseEmailIdentity(r.email) === identity.value)
    .map((r) => r.createdAt)
}

/** Truthful 429 copy, phrased from the window that tripped — never from the
 *  retry-after length, which can be short late in a day window. */
export function reportLimitMessage(limitedBy: ReportLimitWindow): string {
  return limitedBy === 'day'
    ? 'You’ve sent a lot of reports today. Please try again tomorrow.'
    : 'You’ve sent a lot of reports in a short time. Please wait a while before sending another.'
}

/** Counter key for the guest-ack recipient cap. The normalised inbox
 *  is hashed, so no raw address is stored in the counter table. */
export function reportAckRecipientKey(email: string): string {
  return `report-ack:recipient:${createHash('sha256').update(normaliseEmailIdentity(email)).digest('hex').slice(0, 32)}`
}

/** Counter key for the guest-ack per-IP cap (hashed, like reportIpKey). */
export function reportAckIpKey(ip: string): string {
  return `report-ack:ip:${hashIp(ip)}`
}

/**
 * Claim one guest acknowledgement send against the ack caps: per-IP
 * first (so one flooding IP does not burn a recipient's allowance),
 * then the per-normalised-recipient daily cap that bounds mail to
 * one inbox across plus/dot variants and across IPs. Atomic takes,
 * so parallel requests cannot race past either cap. Fails CLOSED:
 * if the counter store errors, no ack is sent — the report itself
 * still succeeds, only the unverified-address mail is withheld.
 * Callers must only claim for guest (typed-address) acks; signed-in
 * reporters keep the unchanged account-address path.
 */
export async function claimGuestReportAck(input: { email: string; ip: string | null }): Promise<boolean> {
  try {
    if (input.ip) {
      const hour = await takeRateLimit(`${reportAckIpKey(input.ip)}:hour`, REPORT_ACK_IP_LIMIT_PER_HOUR, REPORT_WINDOW_HOUR_MS)
      if (!hour.allowed) return false
      const day = await takeRateLimit(`${reportAckIpKey(input.ip)}:day`, REPORT_ACK_IP_LIMIT_PER_DAY, REPORT_WINDOW_DAY_MS)
      if (!day.allowed) return false
    }
    const recipient = await takeRateLimit(
      `${reportAckRecipientKey(input.email)}:day`,
      REPORT_ACK_RECIPIENT_LIMIT_PER_DAY,
      REPORT_WINDOW_DAY_MS,
    )
    return recipient.allowed
  } catch (err) {
    console.error('[report-rate-limit] ack counter failed; withholding guest ack', err instanceof Error ? err.message : err)
    return false
  }
}

export type ReportRateLimitVerdict =
  | { allowed: true }
  | { allowed: false; retryAfterSec: number; limitedBy: ReportLimitWindow; scope: 'identity' | 'ip' | 'anon-ip' }

/**
 * The full report limiter the two routes share, run after validation, target
 * lookup and the existing dedupe (a duplicate creates nothing and must not
 * consume allowance). Identity first (a read over stored rows), then the IP
 * takes — the hour take is spent either way, the usual fixed-window behaviour
 * the upload limiter documents. The IP bound fails open on counter errors;
 * the identity read is an ordinary Prisma query whose errors surface through
 * the routes' existing 500 handling.
 */
export async function checkReportRateLimit(input: {
  userId?: string | null
  email?: string | null
  ip: string | null
}): Promise<ReportRateLimitVerdict> {
  const identity = reportIdentity(input)
  if (identity) {
    const decision = identityReportLimitDecision(await recentIdentityReportTimestamps(identity), new Date())
    if (!decision.allowed && decision.limitedBy) {
      return { allowed: false, retryAfterSec: decision.retryAfterSec, limitedBy: decision.limitedBy, scope: 'identity' }
    }
  }
  if (input.ip) {
    try {
      const anonymous = !identity
      if (anonymous) {
        const anonHour = await takeRateLimit(`${reportAnonIpKey(input.ip)}:hour`, REPORT_ANON_IP_LIMIT_PER_HOUR, REPORT_WINDOW_HOUR_MS)
        if (!anonHour.allowed) return { allowed: false, retryAfterSec: anonHour.retryAfterSec, limitedBy: 'hour', scope: 'anon-ip' }
        const anonDay = await takeRateLimit(`${reportAnonIpKey(input.ip)}:day`, REPORT_ANON_IP_LIMIT_PER_DAY, REPORT_WINDOW_DAY_MS)
        if (!anonDay.allowed) return { allowed: false, retryAfterSec: anonDay.retryAfterSec, limitedBy: 'day', scope: 'anon-ip' }
      }
      const hour = await takeRateLimit(`${reportIpKey(input.ip)}:hour`, REPORT_IP_LIMIT_PER_HOUR, REPORT_WINDOW_HOUR_MS)
      if (!hour.allowed) return { allowed: false, retryAfterSec: hour.retryAfterSec, limitedBy: 'hour', scope: 'ip' }
      const day = await takeRateLimit(`${reportIpKey(input.ip)}:day`, REPORT_IP_LIMIT_PER_DAY, REPORT_WINDOW_DAY_MS)
      if (!day.allowed) return { allowed: false, retryAfterSec: day.retryAfterSec, limitedBy: 'day', scope: 'ip' }
    } catch (err) {
      console.error('[report-rate-limit] IP counter failed; allowing report', err instanceof Error ? err.message : err)
    }
  }
  // Email identities also take an atomic counter keyed on the
  // normalised inbox: the stored-row decision above is a
  // count-then-create read that parallel requests can race, and
  // variant addresses must share the bound even before their rows
  // land. Signed-in (user) identities keep the stored-row bound
  // alone, unchanged. Fails open like the IP bound — the ack caps
  // above are the fail-closed control on the mail itself.
  if (identity?.type === 'email') {
    try {
      const key = `report:email-identity:${createHash('sha256').update(identity.value).digest('hex').slice(0, 32)}`
      const hour = await takeRateLimit(`${key}:hour`, REPORT_IDENTITY_LIMIT_PER_HOUR, REPORT_WINDOW_HOUR_MS)
      if (!hour.allowed) return { allowed: false, retryAfterSec: hour.retryAfterSec, limitedBy: 'hour', scope: 'identity' }
      const day = await takeRateLimit(`${key}:day`, REPORT_IDENTITY_LIMIT_PER_DAY, REPORT_WINDOW_DAY_MS)
      if (!day.allowed) return { allowed: false, retryAfterSec: day.retryAfterSec, limitedBy: 'day', scope: 'identity' }
    } catch (err) {
      console.error('[report-rate-limit] email identity counter failed; allowing report', err instanceof Error ? err.message : err)
    }
  }
  return { allowed: true }
}
