/**
 * Outbound link health: the "Get tickets" / "More info" link an event page
 * sends a visitor to must still be there.
 *
 * Ticket and listing pages rot independently of the feeds that list the
 * event: a source keeps re-listing an event whose Humanitix page has been
 * taken down, and nothing noticed (E2E-48 — a live census on 2026-11-30
 * found 22 confirmed-dead links across 25 upcoming events, ~1.1% of unique
 * live ticket links). The retirement pass cannot see this: it judges the
 * source listing, never the outbound URL itself.
 *
 * This pass checks the exact URL `eventOutbound()` would send a visitor to
 * (lib/listing-link.ts), on the same discipline as lib/retirement.ts:
 * - Only a definitive 404 or 410 counts as dead. A 403, 429, 5xx, timeout
 *   or network error proves nothing — Ticketmaster bot-blocks server-side
 *   fetches outright — so it never counts toward a hide.
 * - An event is soft-hidden only after TWO consecutive passes find its
 *   link dead (the standing data-quality rule for a missing source), and
 *   it restores automatically when a pass finds the link alive again.
 * - A host whose links suddenly read dead at an implausible rate is
 *   treated as a broken checker target, not a vanishing catalogue: its
 *   dead results that pass do not count, hides it would have caused are
 *   held, and an OPEN audit is left for admins (mirrors the retirement
 *   suspicion guard).
 * - Hides are this pass's own: deletedAt plus a LINK_RETIRED audit in one
 *   transaction, and the EventLinkHealth row's retiredAt is the ownership
 *   record, so the pass never lifts a delete set by retirement or by hand.
 *
 * State lives in the EventLinkHealth table (one row per checked event).
 * The pass no-ops until that table exists — see
 * prisma/sql/20261130_event_link_health.sql — so the code is safe to
 * deploy before the DDL is applied. Runs inside the finalize cycle, after
 * the retirement pass; no new cron.
 */
import { prisma } from '@/lib/prisma'
import { eventOutbound } from '@/lib/listing-link'
import { toSydneyParts } from '@/lib/event-store-parts'

export const LINK_HEALTH_BUDGET_MS = 60_000
/** Consecutive confirmed-dead passes before a link can hide its event. */
export const LINK_MISSES_BEFORE_HIDE = 2
/** Dead share of a host's judged links beyond both bounds looks like a broken target, not rot. */
export const LINK_SUSPICIOUS_SHARE = 0.3
export const LINK_SUSPICIOUS_MIN = 10
const CHECK_TIMEOUT_MS = 5_000
const CHECK_CONCURRENCY = 10
const PASS_CANDIDATE_CAP = 350
const FETCH_BUDGET_MS = 50_000
const CHECK_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

export type LinkVerdict = 'alive' | 'dead' | 'unknown'

/** Only a definitive "this page is gone" counts. Everything else is no judgement. */
export function classifyLinkStatus(status: number): LinkVerdict {
  if (status === 404 || status === 410) return 'dead'
  if (status >= 200 && status < 400) return 'alive'
  return 'unknown'
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase()
  } catch {
    return ''
  }
}

export type LinkCheckInput = {
  eventId: string
  url: string
  /** The event's current soft-delete, if any. */
  deletedAt: Date | null
  /** Ledger state before this pass: consecutive dead count and whether this pass owns a hide. */
  misses: number
  retiredAt: Date | null
}

export type LinkHealthPlan = {
  /** Final ledger state per checked event (the runner stamps checkedAt itself). */
  upserts: { eventId: string; url: string; misses: number; retiredAt: Date | null }[]
  hideEventIds: string[]
  restoreEventIds: string[]
  /** Events that met the hide rule but were held because their host read suspicious. */
  heldEventIds: string[]
  /** Hosts whose dead rate this pass was implausible. */
  suspiciousHosts: string[]
  judged: number
  dead: number
}

/**
 * Pure plan for one pass. `verdicts` carries one verdict per checked URL;
 * events whose URL has no verdict were not reached this pass and are left
 * completely untouched (no stamp, no miss change).
 */
export function planLinkHealth(input: {
  checks: LinkCheckInput[]
  verdicts: Map<string, LinkVerdict>
  now: Date
}): LinkHealthPlan {
  const judgedByHost = new Map<string, number>()
  const deadByHost = new Map<string, number>()
  let judged = 0
  let dead = 0
  for (const check of input.checks) {
    const verdict = input.verdicts.get(check.url)
    if (!verdict || verdict === 'unknown') continue
    const host = hostOf(check.url)
    judged++
    judgedByHost.set(host, (judgedByHost.get(host) ?? 0) + 1)
    if (verdict === 'dead') {
      dead++
      deadByHost.set(host, (deadByHost.get(host) ?? 0) + 1)
    }
  }
  const suspiciousHosts: string[] = []
  for (const [host, hostDead] of deadByHost) {
    const hostJudged = judgedByHost.get(host) ?? 0
    if (hostDead >= LINK_SUSPICIOUS_MIN && hostJudged > 0 && hostDead > hostJudged * LINK_SUSPICIOUS_SHARE) {
      suspiciousHosts.push(host)
    }
  }
  const suspicious = new Set(suspiciousHosts)

  const upserts: LinkHealthPlan['upserts'] = []
  const hideEventIds: string[] = []
  const restoreEventIds: string[] = []
  const heldEventIds: string[] = []
  for (const check of input.checks) {
    const verdict = input.verdicts.get(check.url)
    if (!verdict) continue
    let misses = check.misses
    // Ownership of a hide only counts while the delete it set is still in
    // place. If someone lifted the delete out-of-band, the stale retiredAt
    // must not block a future hide, so it is released here.
    let retiredAt = check.retiredAt && check.deletedAt ? check.retiredAt : null
    if (verdict === 'alive') {
      misses = 0
      if (retiredAt) {
        restoreEventIds.push(check.eventId)
        retiredAt = null
      }
    } else if (verdict === 'dead') {
      if (suspicious.has(hostOf(check.url))) {
        // A distrusted pass: the dead result does not count, and a hide it
        // would have completed is held rather than actioned.
        if (!retiredAt && !check.deletedAt && check.misses + 1 >= LINK_MISSES_BEFORE_HIDE) {
          heldEventIds.push(check.eventId)
        }
      } else {
        misses = check.misses + 1
        if (!retiredAt && !check.deletedAt && misses >= LINK_MISSES_BEFORE_HIDE) {
          hideEventIds.push(check.eventId)
          retiredAt = input.now
        }
      }
    }
    upserts.push({ eventId: check.eventId, url: check.url, misses, retiredAt })
  }
  return { upserts, hideEventIds, restoreEventIds, heldEventIds, suspiciousHosts, judged, dead }
}

async function fetchVerdict(url: string): Promise<LinkVerdict> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'user-agent': CHECK_UA, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
    })
    const verdict = classifyLinkStatus(res.status)
    try {
      await res.body?.cancel()
    } catch { /* the status was all we needed */ }
    return verdict
  } catch {
    return 'unknown'
  } finally {
    clearTimeout(timer)
  }
}

/** Fetch each unique URL once, bounded by concurrency and a start deadline. */
async function fetchAllVerdicts(urls: string[], deadlineMs: number): Promise<Map<string, LinkVerdict>> {
  const verdicts = new Map<string, LinkVerdict>()
  let next = 0
  const worker = async () => {
    while (next < urls.length) {
      if (Date.now() > deadlineMs) return
      const url = urls[next++]
      verdicts.set(url, await fetchVerdict(url))
    }
  }
  await Promise.all(Array.from({ length: Math.min(CHECK_CONCURRENCY, urls.length) }, worker))
  return verdicts
}

async function hideForDeadLink(eventId: string, url: string, now: Date): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const res = await tx.event.updateMany({
      where: { id: eventId, deletedAt: null },
      data: { deletedAt: now },
    })
    if (res.count === 0) return false
    await tx.qualityAudit.create({
      data: {
        eventId,
        action: 'LINK_RETIRED',
        status: null,
        detail: `The page this event's outbound link points to (${url}) returned 404/410 on ${LINK_MISSES_BEFORE_HIDE} consecutive link-health passes. Soft-hidden, never deleted; it restores automatically when a pass finds the link alive again.`,
      },
    })
    return true
  })
}

async function restoreForLiveLink(eventId: string, url: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const res = await tx.event.updateMany({
      where: { id: eventId, deletedAt: { not: null } },
      data: { deletedAt: null },
    })
    if (res.count === 0) return false
    await tx.qualityAudit.create({
      data: {
        eventId,
        action: 'LINK_RESTORED',
        status: null,
        detail: `The outbound link (${url}) answers again after this event was hidden for a dead link. Soft-delete lifted.`,
      },
    })
    return true
  })
}

const EMPTY = { checked: 0, judged: 0, dead: 0, hidden: 0, restored: 0, held: 0 }

/**
 * One link-health pass. Idempotent in the same way the retirement pass is:
 * hides and restores derive from the ledger, so a repeat pass changes
 * nothing the first one settled. Never throws for a missing table — until
 * the DDL lands there is simply nothing to check with.
 */
export async function runLinkHealthPass(now = new Date()): Promise<typeof EMPTY> {
  try {
    await prisma.eventLinkHealth.findFirst({ select: { eventId: true } })
  } catch (err) {
    console.log(
      '[link-health] EventLinkHealth is unavailable; skipping the pass (apply prisma/sql/20261130_event_link_health.sql to enable it)',
      err instanceof Error ? err.message : err,
    )
    return EMPTY
  }

  const todayStart = new Date(`${toSydneyParts(now).date}T00:00:00.000Z`)
  const scope = {
    date: { gte: todayStart },
    duplicateOfId: null,
    communityKey: null,
    status: { not: 'CANCELLED' },
    hidden: false,
    OR: [{ moderationStatus: null }, { moderationStatus: { not: 'hidden' } }],
  }
  const select = {
    id: true,
    title: true,
    source: true,
    ticketUrl: true,
    sourceUrl: true,
    organiserUrl: true,
    deletedAt: true,
    linkHealth: { select: { misses: true, retiredAt: true, checkedAt: true } },
  } as const

  // Events this pass itself hid come first, however old their last check:
  // a link that comes back should restore its event on the next pass.
  const retiredRows = await prisma.eventLinkHealth.findMany({
    where: { retiredAt: { not: null } },
    select: { eventId: true },
    take: PASS_CANDIDATE_CAP,
  })
  const retiredEvents = retiredRows.length
    ? await prisma.event.findMany({ where: { ...scope, id: { in: retiredRows.map((r) => r.eventId) } }, select })
    : []

  const slots = PASS_CANDIDATE_CAP - retiredEvents.length
  const live: typeof retiredEvents = []
  if (slots > 0) {
    // Never-checked events first (soonest first), then the stalest checks.
    const neverChecked = await prisma.event.findMany({
      where: { ...scope, deletedAt: null, linkHealth: null },
      orderBy: { date: 'asc' },
      take: slots,
      select,
    })
    live.push(...neverChecked)
    if (live.length < slots) {
      const stalest = await prisma.event.findMany({
        where: { ...scope, deletedAt: null, linkHealth: { isNot: null } },
        orderBy: { linkHealth: { checkedAt: 'asc' } },
        take: slots - live.length,
        select,
      })
      live.push(...stalest)
    }
  }

  const checks: LinkCheckInput[] = []
  for (const ev of [...retiredEvents, ...live]) {
    if (ev.deletedAt && !ev.linkHealth?.retiredAt) continue // soft-deleted by someone else; never ours to judge
    const outbound = eventOutbound({
      id: ev.id,
      title: ev.title,
      ticketUrl: ev.ticketUrl,
      sourceUrl: ev.sourceUrl,
      organiserUrl: ev.organiserUrl,
      source: ev.source,
    })
    if (!outbound || outbound.kind === 'search') continue
    if (!/^https?:\/\//i.test(outbound.href)) continue
    checks.push({
      eventId: ev.id,
      url: outbound.href,
      deletedAt: ev.deletedAt,
      misses: ev.linkHealth?.misses ?? 0,
      retiredAt: ev.linkHealth?.retiredAt ?? null,
    })
  }
  if (!checks.length) {
    console.log('[link-health]', EMPTY)
    return EMPTY
  }

  const urls = [...new Set(checks.map((c) => c.url))]
  const verdicts = await fetchAllVerdicts(urls, now.getTime() + FETCH_BUDGET_MS)
  const plan = planLinkHealth({ checks, verdicts, now })

  let hidden = 0
  for (const eventId of plan.hideEventIds) {
    const check = checks.find((c) => c.eventId === eventId)
    if (check && (await hideForDeadLink(eventId, check.url, now))) hidden++
  }
  let restored = 0
  for (const eventId of plan.restoreEventIds) {
    const check = checks.find((c) => c.eventId === eventId)
    if (check && (await restoreForLiveLink(eventId, check.url))) restored++
  }

  for (let i = 0; i < plan.upserts.length; i += 100) {
    const chunk = plan.upserts.slice(i, i + 100)
    await prisma.$transaction(
      chunk.map((u) =>
        prisma.eventLinkHealth.upsert({
          where: { eventId: u.eventId },
          create: { eventId: u.eventId, url: u.url, checkedAt: now, misses: u.misses, retiredAt: u.retiredAt },
          update: { url: u.url, checkedAt: now, misses: u.misses, retiredAt: u.retiredAt },
        }),
      ),
    )
  }

  if (plan.heldEventIds.length) {
    for (const host of plan.suspiciousHosts) {
      const existing = await prisma.qualityAudit.findFirst({
        where: { action: 'LINK_HEALTH_HELD', status: 'OPEN', detail: { startsWith: host } },
        select: { id: true },
      })
      if (!existing) {
        await prisma.qualityAudit.create({
          data: {
            eventId: null,
            action: 'LINK_HEALTH_HELD',
            status: 'OPEN',
            detail: `${host}: an implausible share of its judged links read dead in one link-health pass, so its dead results did not count and ${plan.heldEventIds.length} hide(s) were held. A host answering 404 at that rate is treated as a broken target, not a vanishing catalogue; the holds lift when its results look ordinary again.`,
          },
        })
      }
    }
    console.warn('[link-health] suspicious host held hides', { hosts: plan.suspiciousHosts, held: plan.heldEventIds.length })
  }

  const result = {
    checked: plan.upserts.length,
    judged: plan.judged,
    dead: plan.dead,
    hidden,
    restored,
    held: plan.heldEventIds.length,
  }
  console.log('[link-health]', result)
  return result
}
