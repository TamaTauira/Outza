import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { classifyHeld, scoreDuplicate } from '@/lib/ops/ai'
import { llmConfigured } from '@/lib/llm'
import { applyOpsAction, restoreSnapshot, type ApplyInput } from '@/lib/ops/apply'
import { backlogApplyEnabled, decide, loadRuleConfig, readLiveSince, recentDecision, undoDecision } from '@/lib/ops/decide'
import { runTripwire } from '@/lib/ops/tripwire'
import { decideDuplicate, type IdentityEvent } from '@/lib/event-identity'
import { emailMatchesOrganiser, notifyTrustTeam } from '@/lib/trust'
import { duplicatePrimaryId } from '@/lib/trust-queue'
import { locateAddress } from '@/lib/geocode'
import { placeFromText } from '@/lib/venue-place'
import { pinFitsCity } from '@/lib/listing-venue'
import { fakePublicUrl } from '@/lib/listing-moderation'
import { readJobMark, writeJobCursor } from '@/lib/job-watermark'
import { yieldIfBudget } from '@/lib/source-budget'
import { markDigestItem, openDigestItemExistsForPair, timeConflictDigestAlreadyHandled, upsertDigestItem } from '@/lib/ops/queue'
import {
  ruleClaim,
  ruleDuplicateFlagged,
  ruleDuplicateReview,
  ruleEventReport,
  ruleExpiredHidden,
  ruleHeldEvent,
  ruleMissingCoords,
  ruleTimeConflict,
  safetyHoldFamilyKey,
  ruleVenueProfile,
  countRepeatTimeConflicts,
  shouldResolveExisting,
  timeConflictIdentity,
  type SourceLook,
} from '@/lib/ops/rules'
import type { RuleKey, Ruling, Snapshot } from '@/lib/ops/types'
import { classifyPastItems, type PastItem } from '@/lib/ops/past-items'

const PAGE = 60
const BUDGET_MS = 120_000
/**
 * Per-phase model budgets per run. The old single shared cap of 8 calls
 * a day let the audits phase spend the whole allowance before the held,
 * report and claim phases ran; each phase now has its own.
 */
const AI_BUDGET: Record<number, number> = { 0: 25, 1: 25, 2: 10 }
/**
 * How long a safety-hold notification suppresses another one for the
 * same listing family. Hold episodes for one series span weeks (the
 * MHFA course was ingested on 25 Nov and again on 12 Dec), so the
 * window runs well past the generic 30-day decision horizon.
 */
const SAFETY_EMAIL_WINDOW_DAYS = 90

const MAX_GEOCODE = 10
const MAX_FETCH = 20
/** Past-item expiry sweep bounds per run: scan the oldest waiting
 * items, close at most this many. The hourly cron drains a backlog
 * of a few hundred in a few runs without starving the phases. */
const EXPIRY_SCAN = 1000
const EXPIRY_MAX = 100

type Work = {
  kind: string
  rule: RuleKey
  targetType: string
  targetId: string
  createdAt: Date
  summary: string
  ruling: Ruling | null
  apply: ApplyInput
  /** Dedupe key for the safety-hold email: the listing family, set for held events. */
  safetyKey?: string
  /** TIME_CONFLICT disagreement identity (conflicting times), for
   *  event-level digest dedupe across re-minted audit rows. */
  timeConflictIdentity?: string
  prepare?: () => Promise<Ruling>
}

function past(date: Date, today: Date): boolean {
  return date.getTime() < today.getTime()
}

async function sourceLook(url: string | null | undefined): Promise<SourceLook> {
  if (!url) return { ok: false }
  const ac = new AbortController()
  const timer = setTimeout(() => ac.abort(), 4_000)
  try {
    const res = await fetch(url, { signal: ac.signal, redirect: 'follow', headers: { 'user-agent': 'VibePeep listings check' } })
    if (res.status === 404 || res.status === 410) return { ok: true, missing: true }
    if (!res.ok) return { ok: false }
    const text = (await res.text()).slice(0, 50_000)
    const cancelled = /\b(cancelled|canceled)\b/i.test(text)
    const date = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/)?.[1] ?? null
    return { ok: true, cancelled, date, missing: false }
  } catch {
    return { ok: false }
  } finally {
    clearTimeout(timer)
  }
}

async function finish(work: Work, ruling: Ruling): Promise<'acted' | 'queued' | 'skipped'> {
  if (ruling.outcome === 'skip') return 'skipped'
  if (await recentDecision(work.targetType, work.targetId, ruling.outcome === 'act' ? ruling.action : 'digest')) {
    return 'skipped'
  }
  if (ruling.outcome === 'digest') {
    // One queue item per duplicate pair, however many audit rows flag it.
    // When the pair is already waiting under another row, this row's flag
    // is closed instead — the same DISMISSED close the queue collapse
    // applies to surplus rows — so the pair is decided once, on the
    // waiting item, and a closed row can never mint a replacement item
    // after the owner has decided the pair.
    const guardEventId = work.apply.eventId
    const guardPrimaryId = work.apply.primaryId
    const pairAlreadyWaiting =
      (work.kind === 'DUPLICATE_REVIEW' || work.kind === 'DUPLICATE_FLAGGED') &&
      work.targetType === 'quality_audit' &&
      !!guardEventId &&
      !!guardPrimaryId &&
      (await openDigestItemExistsForPair({
        eventId: guardEventId,
        primaryId: guardPrimaryId,
        exceptTargetId: work.targetId,
      }))
    if (pairAlreadyWaiting) {
      const applied = await applyOpsAction({ ...work.apply, action: 'close-audit' })
      await decide({
        kind: work.kind,
        targetType: work.targetType,
        targetId: work.targetId,
        action: 'close-audit',
        reason: 'Duplicate flag for a pair that is already waiting on another item. The flag is closed; the pair is decided once, on the waiting item.',
        confidence: ruling.confidence,
        actor: 'bot:rules',
        before: applied.before as Prisma.InputJsonValue,
        after: applied.after as Prisma.InputJsonValue,
      })
      await markDigestItem(work.targetType, work.targetId, 'HANDLED')
      return 'acted'
    }
    // Event-level TIME_CONFLICT dedupe: a re-minted audit row for a
    // disagreement already waiting on, or recently decided by, the
    // owner (decline included) must not mint another digest item.
    // This row's own item means leave it as it is; a sibling row's
    // item means close this surplus row, as with duplicate pairs.
    if (work.kind === 'TIME_CONFLICT' && work.targetType === 'quality_audit' && work.apply.eventId && work.timeConflictIdentity) {
      const suppression = await timeConflictDigestAlreadyHandled({
        eventId: work.apply.eventId,
        identity: work.timeConflictIdentity,
        exceptTargetId: work.targetId,
      })
      if (suppression === 'skip-self') return 'skipped'
      if (suppression === 'close-sibling') {
        const applied = await applyOpsAction({ ...work.apply, action: 'close-audit' })
        await decide({
          kind: work.kind,
          targetType: work.targetType,
          targetId: work.targetId,
          action: 'close-audit',
          reason: 'Same time-conflict disagreement already has a digest item (waiting or recently decided); this surplus flag is closed so it is decided once.',
          confidence: ruling.confidence,
          actor: 'bot:rules',
          before: applied.before as Prisma.InputJsonValue,
          after: applied.after as Prisma.InputJsonValue,
        })
        await markDigestItem(work.targetType, work.targetId, 'HANDLED')
        return 'acted'
      }
    }
    await upsertDigestItem({
      kind: work.kind,
      targetType: work.targetType,
      targetId: work.targetId,
      summary: ruling.summary,
      confidence: ruling.confidence,
      status: 'OPEN',
      payload: {
        approveAction: ruling.approveAction,
        declineAction: ruling.declineAction,
        ...work.apply,
        ...(work.timeConflictIdentity ? { timeConflictIdentity: work.timeConflictIdentity } : {}),
      } as Prisma.InputJsonValue,
    })
    await decide({
      kind: work.kind,
      targetType: work.targetType,
      targetId: work.targetId,
      action: 'digest',
      reason: ruling.reason,
      confidence: ruling.confidence,
      actor: 'bot:rules',
    })
    return 'queued'
  }
  const applied = await applyOpsAction({ ...work.apply, action: ruling.action, patch: { ...work.apply.patch, ...ruling.patch } })
  await decide({
    kind: work.kind,
    targetType: work.targetType,
    targetId: work.targetId,
    action: ruling.action,
    reason: ruling.reason,
    confidence: ruling.confidence,
    actor: ruling.actor,
    before: applied.before as Prisma.InputJsonValue,
    after: applied.after as Prisma.InputJsonValue,
  })
  await markDigestItem(work.targetType, work.targetId, 'HANDLED')
  if (ruling.highRisk && work.apply.eventId) {
    // One notification per listing family per hold episode. A source
    // listing arrives as one row per occurrence and every row rules
    // high-risk on its own; keyed on the row id, the old guard let each
    // row send its own identical email (the 12 Dec flood: 8 rows of one
    // course, 8 emails; 118 in total since 25 Nov). The stamp is
    // written BEFORE the send, so a sibling row later in this run — or
    // any re-scan, retry or worker restart — can never send a second
    // copy. If the send itself fails, the stamp is undone so the alert
    // is retried by a later item instead of being lost.
    const familyKey = work.safetyKey ?? work.apply.eventId
    const familyType = work.safetyKey ? 'safety_family' : 'event'
    const already = await recentDecision(familyType, familyKey, 'safety-email', new Date(), SAFETY_EMAIL_WINDOW_DAYS)
    if (!already) {
      const stamp = await decide({
        kind: 'SAFETY_HOLD',
        targetType: familyType,
        targetId: familyKey,
        action: 'safety-email',
        reason: ruling.reason,
        confidence: ruling.confidence,
        actor: ruling.actor,
      })
      try {
        await notifyTrustTeam(`Safety hold: ${work.summary.slice(0, 80)}`, [['Why', ruling.reason], ['Listing', work.apply.eventId]])
      } catch (err) {
        await undoDecision(stamp.id, 'bot:rules').catch(() => {})
        throw err
      }
    }
  }
  return 'acted'
}

/**
 * Closes waiting approvals items whose event has already happened.
 *
 * The verdict itself — which classes may expire, protected pairs and
 * claims excluded, postponed/rescheduled listings kept, rule
 * switches honoured, recent undos honoured — lives in
 * lib/ops/past-items.ts and is shared with the Monday digest guard,
 * so the sweep and the email can never disagree about an item.
 *
 * This is the one resolver step that is NOT gated by `live-since`,
 * deliberately: for the classes the verdict allows, it never
 * re-judges a historical row (no linking, granting, publishing or
 * venue change), it only retires owner-queue items whose question
 * is moot — including the burst-era pairs the queue collapse kept,
 * whose audit rows the phases skip forever behind the live-since
 * fence. Without this, past items sit OPEN and head every Monday
 * email until the owner decides November gigs by hand.
 * `OPS_RESOLVE_BACKLOG` is not involved and stays unset. Rule
 * switches ARE honoured (the caller passes the config the tripwire
 * just settled): switching a class off stops its expiry too.
 *
 * Each close claims the digest item first (conditional OPEN/QUEUED
 * -> HANDLED, the same claim shape the owner paths use, so a
 * concurrent owner decision always wins), closes the target row
 * with its own status re-check, and writes a QUEUE_EXPIRY decision
 * carrying the before-snapshot: undoable for 30 days like every bot
 * act, counted in the Monday bot summary, and — the kind being
 * unlisted in KIND_TO_RULE, like QUEUE_COLLAPSE — unable to trip
 * the undo tripwire and disable a judgement rule. A target already
 * in a terminal state is skipped outright: its item stays for the
 * owner rather than closing with a snapshot whose undo would
 * reopen an item for an already-decided target. The shared verdict
 * already fails those items safe (so the digest keeps showing
 * them); the re-check here covers a target decided between
 * classification and close.
 */
async function expirePastItems(
  now: Date,
  budget: () => boolean,
  enabled: Record<RuleKey, boolean>,
): Promise<number> {
  const items = await prisma.opsDigestItem.findMany({
    where: { status: { in: ['OPEN', 'QUEUED'] } },
    orderBy: { createdAt: 'asc' },
    take: EXPIRY_SCAN,
    select: { id: true, kind: true, targetType: true, targetId: true, status: true, resolvedAt: true },
  })
  if (!items.length) return 0
  // classifyPastItems already excludes protected pairs, claims,
  // postponed/rescheduled listings, switched-off classes and items
  // whose expiry the owner recently undid.
  const past = await classifyPastItems(items, now, enabled)
  if (!past.size) return 0

  let expired = 0
  for (const info of past.values()) {
    if (expired >= EXPIRY_MAX || budget()) break
    try {
      if (await expirePastItem(info, now)) expired += 1
    } catch (err) {
      console.error('[ops] past-item expiry failed', info.item.id, err instanceof Error ? err.message : err)
    }
  }
  return expired
}

/**
 * Rolls an expiry close back, retrying once. restoreSnapshot is
 * retry-safe — a row already back in its before-state counts as
 * restored — so the second attempt re-runs only what the first
 * could not finish (say the target came back but the item write
 * failed) instead of stranding a HANDLED item over an open target
 * with no decision row and no later scan that would ever see it.
 * If both attempts fail the failure is logged loudly for manual
 * recovery; nothing is swallowed.
 */
async function rollbackExpiry(snapshot: Snapshot, itemId: string, what: string): Promise<void> {
  try {
    await restoreSnapshot(snapshot)
  } catch (err) {
    console.error(
      `[ops] past-item expiry ${what} rollback failed, retrying once`,
      itemId,
      err instanceof Error ? err.message : err,
    )
    await restoreSnapshot(snapshot).catch((retryErr) =>
      console.error(
        `[ops] past-item expiry ${what} rollback failed after retry`,
        itemId,
        retryErr instanceof Error ? retryErr.message : retryErr,
      ),
    )
  }
}

async function expirePastItem(info: PastItem, now: Date): Promise<boolean> {
  const { item } = info

  // Load the target before claiming anything. Only an OPEN audit /
  // report, or a listing still held for review, is ours to retire;
  // a target already decided (or gone) keeps its item for the owner.
  const before: Snapshot = {
    digestItem: {
      id: item.id,
      status: item.status ?? 'OPEN',
      resolvedAt: item.resolvedAt?.toISOString() ?? null,
      closedStatus: 'HANDLED',
      closedAt: now.toISOString(),
      targetType: item.targetType,
      targetId: item.targetId,
    },
  }
  if (item.targetType === 'quality_audit') {
    const row = await prisma.qualityAudit.findUnique({
      where: { id: item.targetId },
      select: { id: true, status: true, reviewedAt: true },
    })
    if (!row || row.status !== 'OPEN') return false
    before.qualityAudit = {
      id: row.id,
      status: row.status,
      reviewedAt: row.reviewedAt?.toISOString() ?? null,
      closedStatus: 'DISMISSED',
      closedAt: now.toISOString(),
    }
  } else if (item.targetType === 'event_report') {
    const row = await prisma.eventReport.findUnique({
      where: { id: item.targetId },
      select: { id: true, status: true, resolvedAt: true },
    })
    if (!row || row.status !== 'OPEN') return false
    before.eventReport = {
      id: row.id,
      status: row.status,
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
      closedStatus: 'DISMISSED',
      closedAt: now.toISOString(),
    }
  } else if (item.targetType === 'event') {
    // Held listings need no target write — the listing stays hidden
    // and unjudged, exactly as close-past leaves it — but only while
    // it is still held. One published or hidden since keeps its item.
    const row = await prisma.event.findUnique({
      where: { id: item.targetId },
      select: { id: true, moderationStatus: true },
    })
    if (!row || row.moderationStatus !== 'review') return false
  } else {
    // classifyPastItems never yields claims, venue items or unknown
    // classes; refuse defensively rather than close on a guess.
    return false
  }

  const claimed = await prisma.opsDigestItem.updateMany({
    where: { id: item.id, status: { in: ['OPEN', 'QUEUED'] } },
    data: { status: 'HANDLED', resolvedAt: now },
  })
  if (claimed.count !== 1) return false

  // Close the target conditionally: DISMISSED, as the queue collapse
  // closes surplus flags — the flag/report is retired as moot, the
  // merits were never judged. No reporter thank-you hook: expiry is
  // not a judgement on the report (and the hook sends nothing today).
  // If the target was decided between the load above and here, put
  // the item back and leave the whole thing to the owner.
  let targetClosed = true
  if (item.targetType === 'quality_audit') {
    const closed = await prisma.qualityAudit.updateMany({
      where: { id: item.targetId, status: 'OPEN' },
      data: { status: 'DISMISSED', reviewedAt: now },
    })
    targetClosed = closed.count === 1
  } else if (item.targetType === 'event_report') {
    const closed = await prisma.eventReport.updateMany({
      where: { id: item.targetId, status: 'OPEN' },
      data: { status: 'DISMISSED', resolvedAt: now },
    })
    targetClosed = closed.count === 1
  }
  if (!targetClosed) {
    await rollbackExpiry({ digestItem: before.digestItem }, item.id, 'item')
    return false
  }

  try {
    await decide({
      kind: 'QUEUE_EXPIRY',
      targetType: item.targetType,
      targetId: item.targetId,
      action: 'expire-past',
      reason: `Closed automatically: the event has passed, so this ${item.kind.replace(/_/g, ' ').toLowerCase()} item no longer needs a decision. Nothing was decided on the merits; undo within 30 days reopens it.`,
      confidence: 1,
      actor: 'bot:rules',
      before: before as Prisma.InputJsonValue,
      after: {
        action: 'expire-past',
        itemId: item.id,
        originalKind: item.kind,
        eventId: info.eventId,
        primaryId: info.primaryId,
      } as Prisma.InputJsonValue,
    })
  } catch (err) {
    // No audit trail, no close: put the item and target back —
    // conditionally, so a decision that landed in between is not
    // clobbered — so a later run retries with the decision row
    // written. The rollback itself retries once (rollbackExpiry);
    // a failure after that is logged, never swallowed.
    await rollbackExpiry(before, item.id, 'close')
    throw err
  }
  return true
}

/**
 * Resolves new trust items after the quality pass.
 * Rows created before the first run stay for the dry-run report.
 */
export async function runAutoResolve(now = new Date()) {
  if (yieldIfBudget('ops resolve')) return { acted: 0, queued: 0, skipped: 0, expired: 0, paused: true }
  const started = Date.now()
  // The tripwire runs first so a rule it switches off is off for this run.
  await runTripwire(now).catch((err) =>
    console.error('[ops] tripwire failed', err instanceof Error ? err.message : err),
  )
  const liveSince = await readLiveSince(now)
  const allowBacklog = backlogApplyEnabled()
  const { enabled, thresholds } = await loadRuleConfig()
  const mark = await readJobMark('opsResolve').catch(() => null)
  let phase = mark?.page ?? 0
  let afterId = mark?.sweepId || undefined
  let acted = 0
  let queued = 0
  let skipped = 0
  const aiLeft: Record<number, number> = { ...AI_BUDGET }
  let geoLeft = MAX_GEOCODE
  let fetchLeft = MAX_FETCH
  const today = new Date(now)
  today.setUTCHours(0, 0, 0, 0)

  const budget = () => Date.now() - started >= BUDGET_MS || yieldIfBudget('ops resolve')

  // Past items expire before the phases run, so a Monday-morning
  // queue is already draining when the digest guard reads it. A
  // sweep failure never blocks the resolver itself.
  const expired = await expirePastItems(now, budget, enabled).catch((err) => {
    console.error('[ops] past-item expiry sweep failed', err instanceof Error ? err.message : err)
    return 0
  })

  while (!budget() && phase <= 5) {
    const phaseAtLoad = phase
    const batch = await loadPhase(phase, afterId, liveSince, allowBacklog, enabled, thresholds, today, now, {
      takeAi: () => ((aiLeft[phaseAtLoad] ?? 0) > 0 && llmConfigured() ? ((aiLeft[phaseAtLoad] as number) -= 1, true) : false),
      takeGeo: () => (geoLeft > 0 ? (geoLeft -= 1, true) : false),
      takeFetch: () => (fetchLeft > 0 ? (fetchLeft -= 1, true) : false),
    })
    if (!batch.lastId) {
      phase += 1
      afterId = undefined
      continue
    }
    for (const work of batch.items) {
      if (budget()) {
        await writeJobCursor('opsResolve', now, phase, 0, afterId ?? null).catch(() => {})
        return { acted, queued, skipped, expired, paused: true, phase }
      }
      try {
        const ruling = work.ruling ?? (work.prepare ? await work.prepare() : null)
        if (!ruling) { skipped += 1; continue }
        const result = await finish(work, ruling)
        if (result === 'acted') acted += 1
        else if (result === 'queued') queued += 1
        else skipped += 1
      } catch (err) {
        console.error('[ops] item failed', err instanceof Error ? err.message : err)
        skipped += 1
      }
    }
    afterId = batch.lastId
    if (!batch.more) {
      phase += 1
      afterId = undefined
    }
  }
  if (phase > 5) await writeJobCursor('opsResolve', now, 0, 0, null).catch(() => {})
  else await writeJobCursor('opsResolve', now, phase, 0, afterId ?? null).catch(() => {})
  return { acted, queued, skipped, expired, paused: phase <= 5, phase }
}

type BudgetFns = {
  takeAi: () => boolean
  takeGeo: () => boolean
  takeFetch: () => boolean
}

type Batch = { items: Work[]; lastId: string | null; more: boolean }

function pack(rows: { id: string }[], items: Work[]): Batch {
  return { items, lastId: rows.at(-1)?.id ?? null, more: rows.length === PAGE }
}

async function loadPhase(
  phase: number,
  afterId: string | undefined,
  liveSince: Date,
  allowBacklog: boolean,
  enabled: Record<RuleKey, boolean>,
  thresholds: Awaited<ReturnType<typeof loadRuleConfig>>['thresholds'],
  today: Date,
  now: Date,
  budget: BudgetFns,
): Promise<Batch> {
  const cursor = afterId ? { id: { gt: afterId } } : {}
  if (phase === 0) return loadAudits(cursor, liveSince, allowBacklog, enabled, thresholds, today, now, budget)
  if (phase === 1) return loadHeld(cursor, liveSince, allowBacklog, enabled, thresholds, today, budget)
  if (phase === 2) return loadReports(cursor, liveSince, allowBacklog, enabled, thresholds, budget)
  if (phase === 3) return loadEventClaims(cursor, liveSince, allowBacklog, enabled)
  if (phase === 4) return loadVenueClaims(cursor, liveSince, allowBacklog, enabled)
  if (phase === 5) return loadVenueChanges(cursor, liveSince, allowBacklog, enabled)
  return { items: [], lastId: null, more: false }
}

async function loadAudits(
  cursor: { id?: { gt: string } },
  liveSince: Date,
  allowBacklog: boolean,
  enabled: Record<RuleKey, boolean>,
  thresholds: Awaited<ReturnType<typeof loadRuleConfig>>['thresholds'],
  today: Date,
  now: Date,
  budget: BudgetFns,
): Promise<Batch> {
  const rows = await prisma.qualityAudit.findMany({
    where: { status: 'OPEN', ...cursor },
    orderBy: { id: 'asc' },
    take: PAGE,
    select: { id: true, action: true, detail: true, eventId: true, createdAt: true },
  })
  const out: Work[] = []
  for (const row of rows) {
    if (!shouldResolveExisting(row.createdAt, liveSince, allowBacklog)) continue
    const event = row.eventId
      ? await prisma.event.findUnique({
        where: { id: row.eventId },
        select: {
          id: true, title: true, venueName: true, venueAddress: true, suburb: true, city: true, date: true, time: true,
          latitude: true, longitude: true, ticketUrl: true, organiserUrl: true, sourceUrl: true, source: true, sources: true,
          organiserName: true, status: true, price: true, organiserEditedAt: true,
          promoterId: true, duplicateOfId: true,
          fieldOverrides: { where: { active: true }, select: { id: true }, take: 1 },
          promotions: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 },
        },
      })
      : null
    const base = {
      targetType: 'quality_audit',
      targetId: row.id,
      createdAt: row.createdAt,
      apply: { auditId: row.id, eventId: row.eventId, primaryId: duplicatePrimaryId(row.detail) } as ApplyInput,
    }
    if (row.action === 'EXPIRED_HIDDEN' && enabled.expired_hidden) {
      out.push({ ...base, kind: 'EXPIRED_HIDDEN', rule: 'expired_hidden', summary: row.detail ?? 'Expired listing', ruling: ruleExpiredHidden({ past: !event || past(event.date, today) }) })
    } else if (row.action === 'MISSING_COORDS' && enabled.missing_coords && event) {
      out.push({ ...base, kind: 'MISSING_COORDS', rule: 'missing_coords', summary: event.title, ruling: null, prepare: () => prepareCoords(row.id, event, budget) })
    } else if (row.action === 'TIME_CONFLICT' && enabled.time_conflict) {
      const hours = /outside .* hours/i.test(row.detail ?? '')
      // A source dissenting on the same start time again and again was
      // auto-dismissed unseen every time. Count prior dismissals of
      // the same disagreement — same event, same conflicting times
      // (timeConflictIdentity survives title/venue/status edits to
      // the detail text), windowed from dismissal time (reviewedAt)
      // — so the rule can surface a repeat dissenter in the ops
      // digest instead of closing it a fourth time.
      // The repeat window ends at the real now, not at UTC midnight
      // (`today`): dismissals made earlier today count, so the
      // fourth flag today surfaces instead of auto-closing unseen
      // until tomorrow.
      const dismissedSince = new Date(now.getTime() - 7 * 86_400_000)
      const repeatCount = row.eventId
        ? countRepeatTimeConflicts(
          await prisma.qualityAudit.findMany({
            where: {
              action: 'TIME_CONFLICT',
              status: 'DISMISSED',
              eventId: row.eventId,
              id: { not: row.id },
              OR: [
                { reviewedAt: { gte: dismissedSince } },
                { reviewedAt: null, createdAt: { gte: dismissedSince } },
              ],
            },
            select: { detail: true, createdAt: true, reviewedAt: true },
            take: 500,
          }),
          row.detail,
          now,
        )
        : 0
      out.push({
        ...base,
        kind: 'TIME_CONFLICT',
        rule: 'time_conflict',
        timeConflictIdentity: timeConflictIdentity(row.detail),
        summary: event?.title ?? 'Time conflict',
        ruling: ruleTimeConflict({
          kind: hours ? 'hours' : 'sources',
          ticketUrl: event?.ticketUrl,
          organiserUrl: event?.organiserUrl,
          sources: await sourceFreshness(event?.id, event?.sources ?? []),
          thresholds,
          repeatCount,
        }),
      })
    } else if (row.action === 'DUPLICATE_FLAGGED' && enabled.duplicate_flagged && event) {
      const primaryId = duplicatePrimaryId(row.detail)
      const primary = primaryId
        ? await prisma.event.findUnique({ where: { id: primaryId }, select: { promoterId: true, promotions: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 } } })
        : null
      out.push({
        ...base,
        kind: 'DUPLICATE_FLAGGED',
        rule: 'duplicate_flagged',
        summary: event.title,
        apply: { ...base.apply, primaryId },
        ruling: ruleDuplicateFlagged({
          primaryPromoted: !!(primary?.promoterId || primary?.promotions.length),
          otherPromoted: !!(event.promoterId || event.promotions.length),
        }),
      })
    } else if (row.action === 'DUPLICATE_REVIEW' && enabled.duplicate_review && event) {
      out.push({
        ...base,
        kind: 'DUPLICATE_REVIEW',
        rule: 'duplicate_review',
        summary: event.title,
        ruling: null,
        prepare: () => prepareDuplicate(row.id, row.detail, event, thresholds, budget),
      })
    }
  }
  return pack(rows, out)
}

async function prepareCoords(
  auditId: string,
  event: { id: string; title: string; venueName: string; venueAddress: string | null; suburb: string | null; city: string; latitude: number | null; longitude: number | null; promoterId: string | null; promotions: { id: string }[]; organiserEditedAt: Date | null; fieldOverrides: { id: string }[] },
  budget: BudgetFns,
): Promise<Ruling> {
  const failures = await prisma.opsDecision.count({ where: { targetType: 'quality_audit', targetId: auditId, action: 'geocode-failed', undoneAt: null } })
  const promoted = event.promoterId != null || event.promotions.length > 0 || event.organiserEditedAt != null || event.fieldOverrides.length > 0
  if (promoted) {
    // Protected venues stay with a person; don't spend a geocode on them.
    return ruleMissingCoords({
      hasPin: event.latitude != null && event.longitude != null,
      geocoded: null,
      failures,
      centroid: null,
      promoted: true,
    })
  }
  let geocoded: { lat: number; lng: number } | null = null
  let triedAndMissed = false
  if (event.latitude == null || event.longitude == null) {
    const sibling = await prisma.event.findFirst({
      where: { id: { not: event.id }, city: event.city, venueName: event.venueName, latitude: { not: null }, longitude: { not: null } },
      select: { latitude: true, longitude: true },
    })
    if (sibling?.latitude != null && sibling.longitude != null && pinFitsCity(sibling.latitude, sibling.longitude, event.city, event.venueAddress, event.suburb)) {
      geocoded = { lat: sibling.latitude, lng: sibling.longitude }
    } else if (budget.takeGeo()) {
      const query = [event.venueName, event.venueAddress, event.suburb].filter(Boolean).join(', ')
      const pin = await locateAddress(query, event.city).catch(() => null)
      if (pin && pinFitsCity(pin.lat, pin.lng, event.city, event.venueAddress, event.suburb)) geocoded = pin
      else {
        triedAndMissed = true
        await decide({
          kind: 'MISSING_COORDS',
          targetType: 'quality_audit',
          targetId: auditId,
          action: 'geocode-failed',
          reason: 'Geocode did not return a pin in the event city.',
          confidence: 0.2,
          actor: 'bot:rules',
        })
      }
    }
  }
  const place = placeFromText({ venueAddress: event.venueAddress, venueName: event.venueName, suburb: event.suburb, city: event.city })
  return ruleMissingCoords({
    hasPin: event.latitude != null && event.longitude != null,
    geocoded,
    failures: failures + (triedAndMissed ? 1 : 0),
    centroid: place.lat != null && place.lng != null ? { lat: place.lat, lng: place.lng } : null,
    promoted,
  })
}

async function sourceFreshness(eventId: string | undefined, sources: string[]) {
  if (!eventId) return sources.map((source) => ({ source, refreshedAt: null as string | null }))
  const records = await prisma.sourceRecord.findMany({ where: { eventId }, select: { source: true, seenAt: true } })
  if (!records.length) return sources.map((source) => ({ source, refreshedAt: null as string | null }))
  return records.map((row) => ({ source: row.source, refreshedAt: row.seenAt.toISOString() }))
}

/**
 * Records a failed source read for a report, at most one row per UTC
 * day, and returns how many distinct days the page has failed on.
 * Transient failures retry on later days; three failed days dismiss
 * the report (see ruleEventReport).
 */
async function recordReadFailure(reportId: string): Promise<number> {
  const prior = await prisma.opsDecision.findMany({
    where: { targetType: 'event_report', targetId: reportId, action: 'source-read-failed', undoneAt: null },
    select: { createdAt: true },
  })
  const days = new Set(prior.map((row) => row.createdAt.toISOString().slice(0, 10)))
  const todayKey = new Date().toISOString().slice(0, 10)
  if (!days.has(todayKey)) {
    await decide({
      kind: 'EVENT_REPORT',
      targetType: 'event_report',
      targetId: reportId,
      action: 'source-read-failed',
      reason: 'The source page could not be read.',
      confidence: 0,
      actor: 'bot:rules',
    })
    days.add(todayKey)
  }
  return days.size
}

type IdentityRow = {
  title: string
  venueName: string
  city: string
  date: Date
  time: string | null
  source: string | null
  organiserName: string | null
  venueAddress: string | null
  status: string
  price: string | null
  sourceUrl: string | null
  ticketUrl: string | null
  latitude: number | null
  longitude: number | null
}

function asIdentity(row: IdentityRow): IdentityEvent {
  return {
    title: row.title,
    venueName: row.venueName,
    city: row.city,
    date: row.date.toISOString().slice(0, 10),
    time: row.time,
    source: row.source,
    organiserName: row.organiserName,
    address: row.venueAddress,
    status: row.status,
    price: row.price,
    url: row.sourceUrl || row.ticketUrl,
    lat: row.latitude,
    lng: row.longitude,
  }
}

async function prepareDuplicate(
  auditId: string,
  detail: string | null,
  event: IdentityRow & { id: string; promoterId: string | null; organiserEditedAt: Date | null; promotions: { id: string }[]; fieldOverrides: { id: string }[] },
  thresholds: Awaited<ReturnType<typeof loadRuleConfig>>['thresholds'],
  budget: BudgetFns,
): Promise<Ruling> {
  const primaryId = duplicatePrimaryId(detail)
  if (!primaryId) {
    // No id could be read out of the flag detail. That is a parse
    // failure, never evidence the listing is gone, and no score was
    // attempted: a person looks, with copy that says exactly that.
    return ruleDuplicateReview({ score: null, det: null, scoreNotAttempted: true, thresholds })
  }
  const primary = await prisma.event.findUnique({
    where: { id: primaryId },
    select: {
      title: true, venueName: true, city: true, date: true, time: true, source: true, organiserName: true,
      venueAddress: true, status: true, price: true, sourceUrl: true, ticketUrl: true, latitude: true, longitude: true,
      promoterId: true, organiserEditedAt: true, promotions: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 },
      fieldOverrides: { where: { active: true }, select: { id: true }, take: 1 },
    },
  })
  if (!primary) {
    // Even with the kept listing gone, a protected listing in the pair
    // is never auto-dismissed: a person closes protected pairs.
    const eventProtected =
      event.promoterId != null || event.promotions.length > 0 || event.organiserEditedAt != null || event.fieldOverrides.length > 0
    if (eventProtected) return ruleDuplicateReview({ score: null, det: null, protectedPair: true, thresholds })
    return ruleDuplicateReview({ score: null, primaryGone: true, thresholds })
  }
  // The deterministic matcher runs on every pair now: it is the fallback
  // when the model fails and the second opinion when it scores.
  const det = decideDuplicate(asIdentity(primary), asIdentity(event))
  const protectedPair =
    primary.promoterId != null || primary.promotions.length > 0 || primary.organiserEditedAt != null || primary.fieldOverrides.length > 0 ||
    event.promoterId != null || event.promotions.length > 0 || event.organiserEditedAt != null || event.fieldOverrides.length > 0
  if (protectedPair) return ruleDuplicateReview({ score: null, det, protectedPair: true, thresholds })
  if (!budget.takeAi()) return { outcome: 'skip', reason: 'Model budget spent. Next run will try again.' }
  const when = (row: { date: Date; time: string | null }) => `${row.date.toISOString().slice(0, 16)} ${row.time ?? ''}`.trim()
  const score = await scoreDuplicate({
    left: { title: primary.title, venue: primary.venueName, when: when(primary), url: primary.sourceUrl || primary.ticketUrl || '' },
    right: { title: event.title, venue: event.venueName, when: when(event), url: event.sourceUrl || event.ticketUrl || '' },
  })
  if (score != null) return ruleDuplicateReview({ score, det, thresholds })
  // The model failed. Count the distinct days it has failed for this
  // pair; bookkeeping rows keep the count across runs and days.
  const prior = await prisma.opsDecision.findMany({
    where: { targetType: 'quality_audit', targetId: auditId, action: 'duplicate-score-failed', undoneAt: null },
    select: { createdAt: true },
  })
  const days = new Set(prior.map((row) => row.createdAt.toISOString().slice(0, 10)))
  const todayKey = new Date().toISOString().slice(0, 10)
  if (!days.has(todayKey)) {
    await decide({
      kind: 'DUPLICATE_REVIEW',
      targetType: 'quality_audit',
      targetId: auditId,
      action: 'duplicate-score-failed',
      reason: 'The model did not return a score for this pair.',
      confidence: 0,
      actor: 'bot:rules',
    })
    days.add(todayKey)
  }
  return ruleDuplicateReview({ score: null, det, modelFailedDays: days.size, thresholds })
}

async function loadHeld(
  cursor: { id?: { gt: string } },
  liveSince: Date,
  allowBacklog: boolean,
  enabled: Record<RuleKey, boolean>,
  thresholds: Awaited<ReturnType<typeof loadRuleConfig>>['thresholds'],
  today: Date,
  budget: BudgetFns,
): Promise<Batch> {
  if (!enabled.held_events) return { items: [], lastId: null, more: false }
  const rows = await prisma.event.findMany({
    where: { moderationStatus: 'review', ...cursor },
    orderBy: { id: 'asc' },
    take: PAGE,
    select: { id: true, title: true, description: true, date: true, createdAt: true, venueName: true, city: true },
  })
  const out: Work[] = []
  for (const row of rows) {
    if (!shouldResolveExisting(row.createdAt, liveSince, allowBacklog)) continue
    const baseRuling = ruleHeldEvent({ title: row.title, description: row.description, past: past(row.date, today), thresholds })
    const obvious = baseRuling.outcome === 'act' && (baseRuling.action === 'close-past' || baseRuling.action === 'keep-hidden')
    out.push({
      kind: 'HELD_EVENT',
      rule: 'held_events',
      targetType: 'event',
      targetId: row.id,
      createdAt: row.createdAt,
      summary: row.title,
      apply: { eventId: row.id },
      safetyKey: safetyHoldFamilyKey({ title: row.title, venueName: row.venueName, city: row.city }),
      ruling: obvious ? baseRuling : null,
      prepare: obvious ? undefined : async () => {
        if (!budget.takeAi()) return baseRuling
        const ai = await classifyHeld(row.title, row.description)
        return ruleHeldEvent({ title: row.title, description: row.description, past: past(row.date, today), ai, thresholds })
      },
    })
  }
  return pack(rows, out)
}

async function loadReports(
  cursor: { id?: { gt: string } },
  liveSince: Date,
  allowBacklog: boolean,
  enabled: Record<RuleKey, boolean>,
  thresholds: Awaited<ReturnType<typeof loadRuleConfig>>['thresholds'],
  budget: BudgetFns,
): Promise<Batch> {
  if (!enabled.event_reports) return { items: [], lastId: null, more: false }
  const rows = await prisma.eventReport.findMany({
    where: { status: 'OPEN', ...cursor },
    orderBy: { id: 'asc' },
    take: PAGE,
    include: { event: { select: { id: true, title: true, date: true, sourceUrl: true, ticketUrl: true, venueName: true, time: true } } },
  })
  const out: Work[] = []
  for (const row of rows) {
    if (!shouldResolveExisting(row.createdAt, liveSince, allowBacklog)) continue
    out.push({
      kind: 'EVENT_REPORT',
      rule: 'event_reports',
      targetType: 'event_report',
      targetId: row.id,
      createdAt: row.createdAt,
      summary: `${row.reason}: ${row.event.title}`,
      apply: { reportId: row.id, eventId: row.eventId, primaryId: null },
      ruling: null,
      prepare: async () => {
        if (row.reason === 'DUPLICATE') {
          if (!budget.takeAi()) return { outcome: 'skip', reason: 'Model budget spent. Next run will try again.' }
          const score = await scoreDuplicate({
            left: { title: row.event.title, venue: row.event.venueName, when: row.event.date.toISOString(), url: row.event.sourceUrl || '' },
            right: { title: row.details ?? row.event.title, venue: row.event.venueName, when: row.event.date.toISOString(), url: '' },
          })
          return ruleEventReport({ reason: 'DUPLICATE', source: null, score, thresholds })
        }
        if (row.reason === 'OTHER') {
          return ruleEventReport({ reason: 'OTHER', source: null, summary: row.details })
        }
        if (!budget.takeFetch()) return { outcome: 'skip', reason: 'Fetch budget spent. Next run will try again.' }
        const look = await sourceLook(row.event.sourceUrl || row.event.ticketUrl)
        if (!look.ok) {
          const failures = await recordReadFailure(row.id)
          if (failures >= 3) return ruleEventReport({ reason: row.reason, source: look, readFailures: failures, thresholds })
          return { outcome: 'skip', reason: `Source page unreadable (${failures} of 3 daily attempts). Will retry on a later day.` }
        }
        const eventDay = row.event.date.toISOString().slice(0, 10)
        const source = look.date && look.date !== eventDay ? look : { ...look, date: null }
        return ruleEventReport({ reason: row.reason, source, thresholds })
      },
    })
  }
  return pack(rows, out)
}

async function loadEventClaims(
  cursor: { id?: { gt: string } },
  liveSince: Date,
  allowBacklog: boolean,
  enabled: Record<RuleKey, boolean>,
): Promise<Batch> {
  if (!enabled.claims) return { items: [], lastId: null, more: false }
  const events = await prisma.eventClaim.findMany({
      where: { status: 'PENDING', ...cursor },
      orderBy: { id: 'asc' },
      take: PAGE,
      include: {
        user: { select: { email: true } },
        event: { select: { organiserUrl: true, ticketUrl: true, sourceUrl: true, promoterId: true, promotions: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 } } },
      },
    })
  const out: Work[] = []
  const claimCounts = events.length
    ? await prisma.eventClaim.groupBy({
      by: ['eventId'],
      where: { status: 'PENDING', eventId: { in: events.map((row) => row.eventId) } },
      _count: { _all: true },
    })
    : []
  const pendingByEvent = new Map(claimCounts.map((row) => [row.eventId, row._count._all]))
  for (const row of events) {
    if (!shouldResolveExisting(row.createdAt, liveSince, allowBacklog)) continue
    const verified = await prisma.emailVerificationCode.findFirst({
      where: { purpose: 'EVENT_CLAIM', subjectId: row.id, usedAt: { not: null } },
      select: { id: true },
    })
    const urls = [row.event.organiserUrl, row.event.ticketUrl, row.event.sourceUrl]
    out.push({
      kind: 'EVENT_CLAIM',
      rule: 'claims',
      targetType: 'event_claim',
      targetId: row.id,
      createdAt: row.createdAt,
      summary: `Claim for listing ${row.eventId}`,
      apply: { claimId: row.id, claimKind: 'event', email: row.user.email },
      ruling: ruleClaim({
        email: row.user.email,
        organiserUrls: urls,
        emailVerified: !!verified,
        hasEvidence: !!row.evidenceUrl,
        dispute: false,
        competing: (pendingByEvent.get(row.eventId) ?? 0) > 1,
        promoted: !!(row.event.promoterId || row.event.promotions.length),
        domainMatches: emailMatchesOrganiser(row.user.email, urls),
      }),
    })
  }
  return pack(events, out)
}

async function loadVenueClaims(
  cursor: { id?: { gt: string } },
  liveSince: Date,
  allowBacklog: boolean,
  enabled: Record<RuleKey, boolean>,
): Promise<Batch> {
  if (!enabled.claims) return { items: [], lastId: null, more: false }
  const venues = await prisma.venueClaimRequest.findMany({
    where: { status: 'PENDING', ...cursor },
    orderBy: { id: 'asc' },
    take: PAGE,
    include: { venue: { select: { website: true, officialDomain: true, claimStatus: true } } },
  })
  const out: Work[] = []
  const venueClaimCounts = venues.length
    ? await prisma.venueClaimRequest.groupBy({
      by: ['venueId'],
      where: { status: 'PENDING', venueId: { in: venues.map((row) => row.venueId) } },
      _count: { _all: true },
    })
    : []
  const pendingByVenue = new Map(venueClaimCounts.map((row) => [row.venueId, row._count._all]))
  for (const row of venues) {
    if (!shouldResolveExisting(row.submittedAt, liveSince, allowBacklog)) continue
    const verified = await prisma.emailVerificationCode.findFirst({
      where: { purpose: 'VENUE_CLAIM', subjectId: row.id, usedAt: { not: null } },
      select: { id: true },
    })
    out.push({
      kind: 'VENUE_CLAIM',
      rule: 'claims',
      targetType: 'venue_claim',
      targetId: row.id,
      createdAt: row.submittedAt,
      summary: `Venue claim ${row.venueId}`,
      apply: { claimId: row.id, claimKind: 'venue', email: row.businessEmail },
      ruling: ruleClaim({
        email: row.businessEmail,
        organiserUrls: [row.venue.website, row.venue.officialDomain ? `https://${row.venue.officialDomain}` : null],
        emailVerified: !!verified,
        hasEvidence: !!row.evidenceReference,
        dispute: row.venue.claimStatus === 'CLAIMED',
        competing: (pendingByVenue.get(row.venueId) ?? 0) > 1,
        promoted: false,
        domainMatches: emailMatchesOrganiser(row.businessEmail, [row.venue.website, row.venue.officialDomain ? `https://${row.venue.officialDomain}` : null]),
      }),
    })
  }
  return pack(venues, out)
}

async function loadVenueChanges(
  cursor: { id?: { gt: string } },
  liveSince: Date,
  allowBacklog: boolean,
  enabled: Record<RuleKey, boolean>,
): Promise<Batch> {
  if (!enabled.venue_profile) return { items: [], lastId: null, more: false }
  const rows = await prisma.venueProfileChange.findMany({
    where: { status: 'PENDING', ...cursor },
    orderBy: { id: 'asc' },
    take: PAGE,
  })
  const out: Work[] = []
  for (const row of rows) {
    if (!shouldResolveExisting(row.createdAt, liveSince, allowBacklog)) continue
    const grant = await prisma.venueManagementGrant.findFirst({
      where: { venueId: row.venueId, status: 'APPROVED', revokedAt: null },
      select: { id: true },
    })
    const suspect = fakePublicUrl(row.proposedValue) || /picsum|placehold|unsplash\.com\/random/i.test(row.proposedValue)
    out.push({
      kind: 'VENUE_PROFILE',
      rule: 'venue_profile',
      targetType: 'venue_profile',
      targetId: row.id,
      createdAt: row.createdAt,
      summary: `${row.fieldName} change`,
      apply: { changeId: row.id, venueId: row.venueId, field: row.fieldName, value: row.proposedValue },
      ruling: ruleVenueProfile({ field: row.fieldName, verifiedManager: !!grant, imageSuspect: suspect }),
    })
  }
  return pack(rows, out)
}
