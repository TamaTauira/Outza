/**
 * Which waiting approvals items are about events that have already
 * happened, so the question they ask the owner is moot.
 *
 * Two callers share this one definition so they can never disagree:
 * the resolver's expiry sweep (lib/ops/auto-resolve.ts) closes past
 * items, and the Monday digest (lib/ops/digest-run.ts) excludes them
 * from its selection and headline count even before the sweep has
 * drained them. Exclusions live here, in the shared verdict, so a
 * class that must not auto-close also stays visible in the owner's
 * Monday checkpoint instead of being silently hidden from it.
 *
 * "Past" is deliberately conservative — when in doubt the item stays
 * with the owner:
 * - The event's latest known end is used (`endsAt`, else `endDate`,
 *   else `date`; date-only values count as the end of that day), so
 *   same-day, ongoing and multi-day listings are never closed early.
 * - A 48-hour grace runs after that end, covering late finishes,
 *   timezone slop in stored dates, and the owner seeing a just-ended
 *   event in the next digest.
 * - Status gates first: only SCHEDULED, CANCELLED and SOLD_OUT
 *   listings can be past. POSTPONED and RESCHEDULED listings have a
 *   new date still to land (or just landed), so their old date being
 *   past proves nothing; any status outside the known set is treated
 *   the same way — uncertain means it stays.
 * - A future `EventOccurrence` row, or a future listing in the same
 *   series, keeps the item however old this row is: a series with
 *   future occurrences is still a live question. Series membership
 *   is checked by `seriesKey` and, because a past row's key can be
 *   null or stale (the quality pass backfills and rewrites keys on
 *   upcoming rows only), also by exact title + venue + city.
 * - A `recurrence` marker with no future occurrence or sibling gets
 *   a grace longer than its period (45 days for MONTHLY and for
 *   markers whose period is unknown), in case the next occurrence
 *   simply has not been ingested yet.
 * - A duplicate pair expires only when BOTH listings are past (or the
 *   kept listing the flag names is gone and the flagged one is past):
 *   if either side is still upcoming, linking them is still a real
 *   decision about a live listing. A flag whose detail does not name
 *   a kept listing at all is a parse failure, never evidence the
 *   listing is gone: the kept side is unknown — it may be upcoming
 *   or protected — so neither invariant can be checked and the pair
 *   stays with the owner, exactly as the duplicate phase rules it.
 *
 * Human-reserved classes never expire here, however past the event:
 * - Protected duplicate pairs (either listing promoted,
 *   organiser-owned, organiser-edited or field-overridden — the same
 *   detection the resolver's duplicate phase uses). The codebase
 *   reserves those pairs for a person; expiry would be an
 *   auto-dismissal of exactly that class. The same protection keeps
 *   MISSING_COORDS flags (the coords phase digests protected
 *   listings) and DUPLICATE reports (a duplicate judgement on a
 *   protected listing) with the owner.
 * - Listing claims (EVENT_CLAIM), entirely. Expiry used to write a
 *   terminal REJECTED, which decides competing claims by
 *   elimination and rejects claims a person was mid-dispute or
 *   mid-evidence-request on. No narrow safe subset is provable from
 *   the queue row alone, so claims stay with the owner until decided
 *   there; the claim phases and the admin queue remain their path.
 * - Venue claims and venue profile changes (the venue persists
 *   beyond any event), free-text OTHER reports (the text may concern
 *   an organiser or venue, not just this listing), unknown kinds,
 *   unknown report reasons, missing target rows, audits with no
 *   event, and items whose event row is gone: all fail safe to the
 *   owner. So do items whose target is no longer awaiting a decision
 *   — an audit/report already closed (or a status-null log row), a
 *   held listing no longer in review: the sweep would skip those
 *   forever, so the verdict must not hide them from the email either.
 *   The audit kind is read from the audit row's own `action`, and an
 *   item whose kind disagrees with it fails safe the same way.
 *
 * Rule switches are respected per class: if the owner (or the undo
 * tripwire) has switched a rule off, expiry neither closes nor hides
 * that class. The live-since fence is the one gate expiry does not
 * honour, deliberately: for the classes that remain, it never
 * re-judges a historical row (no linking, granting, publishing or
 * venue change), it only retires moot queue items — including the
 * burst-era pairs the queue collapse kept, whose audit rows the
 * phases skip forever behind the fence.
 *
 * An expiry the owner undid is not re-applied, and the item is not
 * hidden from the digest, for 30 days after the undo itself.
 *
 * Prisma is imported lazily inside classifyPastItems, like
 * lib/ops/describe.ts: the pure helpers above the loader are
 * unit-tested without a database. Relative imports for the same
 * reason.
 */
import { duplicatePrimaryId } from '../trust-queue'
import { KIND_TO_RULE } from './sample'
import type { RuleKey } from './types'

export const PAST_GRACE_MS = 48 * 60 * 60 * 1000
/** Longest recurrence grace: MONTHLY series and unknown markers. */
export const RECURRING_PAST_GRACE_MS = 45 * 24 * 60 * 60 * 1000
/** How long an undone expiry suppresses re-expiry, from the undo. */
export const UNDONE_EXPIRY_GUARD_MS = 30 * 24 * 60 * 60 * 1000

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Grace after a recurring listing's end before it counts as past,
 * when no future occurrence or sibling is on file. Each period gets
 * comfortably more than one cycle for the next occurrence to be
 * ingested; a marker whose period is unknown (RECURRING, or anything
 * new) gets the monthly-safe maximum.
 */
export function pastGraceMs(recurrence: string | null): number {
  switch (recurrence) {
    case null:
      return PAST_GRACE_MS
    case 'DAILY':
    case 'WEEKLY':
      return 14 * DAY_MS
    case 'FORTNIGHTLY':
      return 28 * DAY_MS
    default:
      // MONTHLY, RECURRING and anything unrecognised.
      return RECURRING_PAST_GRACE_MS
  }
}

export type EventDates = {
  id: string
  date: Date
  endDate: Date | null
  startsAt: Date | null
  endsAt: Date | null
  seriesKey: string | null
  recurrence: string | null
  /** SCHEDULED | CANCELLED | POSTPONED | RESCHEDULED | SOLD_OUT. */
  status: string
}

/** Statuses whose past date actually means the event is over. */
const PAST_ELIGIBLE_STATUSES = new Set(['SCHEDULED', 'CANCELLED', 'SOLD_OUT'])

/**
 * The latest moment this listing could still be running, from every
 * end the schema stores. Taking the maximum is the fail-safe: a stale
 * `endsAt` cannot close a listing whose `date` was moved into the
 * future, and a multi-day run's last day keeps it alive throughout.
 */
export function eventEndMs(event: EventDates): number {
  const candidates = [event.date.getTime() + DAY_MS]
  if (event.endDate) candidates.push(event.endDate.getTime() + DAY_MS)
  if (event.endsAt) candidates.push(event.endsAt.getTime())
  if (event.startsAt) candidates.push(event.startsAt.getTime())
  return Math.max(...candidates)
}

/** True only when the event is unambiguously over, grace included. */
export function eventIsPast(
  event: EventDates,
  now: Date,
  live: { hasFutureOccurrence?: boolean; hasFutureSeriesSibling?: boolean } = {},
): boolean {
  // Postponed/rescheduled (and any status we do not recognise) is
  // never past: the new date may not have landed yet, and expiring
  // now would close the question before it becomes live again.
  if (!PAST_ELIGIBLE_STATUSES.has(event.status)) return false
  if (live.hasFutureOccurrence || live.hasFutureSeriesSibling) return false
  return eventEndMs(event) + pastGraceMs(event.recurrence) <= now.getTime()
}

export type ProtectionFacts = {
  promoterId: string | null
  organiserEditedAt: Date | null
  promotions: readonly { id: string }[]
  fieldOverrides: readonly { id: string }[]
}

/**
 * The resolver's protected-listing detection, unchanged: promoted
 * (an ACTIVE promotion), organiser-owned (a promoter), organiser-
 * edited, or carrying an active field override. A protected listing
 * in a duplicate pair is never auto-dismissed — a person closes
 * protected pairs (prepareDuplicate in lib/ops/auto-resolve.ts).
 */
export function isProtectedListing(event: ProtectionFacts): boolean {
  return (
    event.promoterId != null ||
    event.promotions.length > 0 ||
    event.organiserEditedAt != null ||
    event.fieldOverrides.length > 0
  )
}

export type DigestItemRef = {
  id: string
  kind: string
  targetType: string
  targetId: string
  status?: string
  resolvedAt?: Date | null
}

/** The resolved facts behind one item, as loaded by classifyPastItems. */
export type ItemFacts = {
  /** The event the item is about, when it is event-bound. */
  eventId: string | null
  /** For duplicate pairs: the kept listing id parsed from the flag. */
  primaryId: string | null
  /** For reports: the report reason (OTHER never expires). */
  reportReason: string | null
  /** False when the target row itself no longer exists. */
  targetExists: boolean
  /**
   * True when the target is still in the state expiry would close:
   * an OPEN audit/report, or a held listing still in review. A
   * terminal target (or a listing published/hidden since) fails
   * safe to the owner in this shared verdict, so the email shows
   * the item the sweep will never close. See
   * targetStillAwaitingDecision.
   */
  targetAwaitingDecision: boolean
  /**
   * For duplicate pairs: true when the flag detail names no kept
   * listing (duplicatePrimaryId parsed nothing). Distinct from a
   * parsed id whose row is gone — that pair may expire on the
   * flagged side alone; an unparseable one never expires, because
   * the kept side's dates and protection are unknown. See
   * primaryIsUnparseable.
   */
  primaryUnparseable: boolean
  /**
   * For quality audits: the audit row's own `action`. The verdict
   * keys on it, not on the item's kind, and requires the two to
   * agree; a mislabelled item fails safe instead of expiring a
   * different class of audit than it claims. Null for non-audit
   * targets (and for a missing audit row, which targetExists
   * already fails safe).
   */
  auditAction: string | null
  /**
   * True when the event (or, for a pair, either listing) is
   * protected. Human-reserved classes check this; classes the
   * resolver already auto-closes on protected listings do not.
   */
  protectedSubject: boolean
}

/** Audit kinds expiry knows how to retire. Anything else stays. */
const EXPIRABLE_AUDIT_KINDS = new Set([
  'DUPLICATE_REVIEW',
  'DUPLICATE_FLAGGED',
  'MISSING_COORDS',
  'TIME_CONFLICT',
  'EXPIRED_HIDDEN',
])

/** Structured report reasons bound to the one listing. */
const EXPIRABLE_REPORT_REASONS = new Set([
  'WRONG_DATE',
  'WRONG_VENUE',
  'WRONG_PRICE',
  'CANCELLED',
  'DUPLICATE',
  'BROKEN_LINK',
])

const DUPLICATE_AUDIT_KINDS = new Set(['DUPLICATE_REVIEW', 'DUPLICATE_FLAGGED'])

/**
 * True when a duplicate flag's detail named no kept listing. Only
 * duplicate audits carry a kept listing to parse; for any other
 * action a null primary id is expected, not a parse failure. A
 * parsed id whose row has since gone is NOT unparseable — that is
 * the one case where the flagged side alone may be judged.
 */
export function primaryIsUnparseable(auditAction: string | null, primaryId: string | null): boolean {
  return auditAction != null && DUPLICATE_AUDIT_KINDS.has(auditAction) && !primaryId
}

/**
 * True when the target row is still in the state the expiry sweep
 * would close: OPEN for an audit/report (a status-null audit is a
 * log row, not a question), still in review for a held listing.
 * Anything else — already decided, published, hidden, unknown
 * target type — fails safe to the owner, so sweep and email agree
 * instead of the item being hidden from one and skipped by the
 * other forever.
 */
export function targetStillAwaitingDecision(targetType: string, targetStatus: string | null): boolean {
  switch (targetType) {
    case 'quality_audit':
    case 'event_report':
      return targetStatus === 'OPEN'
    case 'event':
      return targetStatus === 'review'
    default:
      return false
  }
}

/**
 * Pure expiry verdict for one item, given whether its event (and, for
 * a pair, the kept listing) is past. `primaryPast` is null when there
 * is no kept listing to judge: the flag named one and its row is
 * gone, or the class is not a pair. An unparseable flag also yields
 * null there, but facts.primaryUnparseable keeps it from expiring.
 * `enabled` is the owner's rule-switch map: a class whose rule is
 * switched off neither closes nor hides. Callers must pass the real
 * config (classifyPastItems requires it); a missing key means on,
 * matching loadRuleConfig's default.
 */
export function itemIsPast(
  item: DigestItemRef,
  facts: ItemFacts,
  eventPast: boolean,
  primaryPast: boolean | null,
  enabled: Partial<Record<RuleKey, boolean>> = {},
): boolean {
  if (!facts.targetExists || !facts.targetAwaitingDecision || !facts.eventId || !eventPast) return false
  const rule = KIND_TO_RULE[item.kind]
  if (rule && enabled[rule] === false) return false
  switch (item.targetType) {
    case 'quality_audit': {
      // The audit row's own action is the kind that counts, and it
      // must agree with the item's kind: a mislabelled item (say a
      // TIME_CONFLICT item over a duplicate-pair audit) fails safe
      // rather than expiring a class it does not claim to be.
      const auditKind = facts.auditAction
      if (!auditKind || auditKind !== item.kind) return false
      if (!EXPIRABLE_AUDIT_KINDS.has(auditKind)) return false
      if (DUPLICATE_AUDIT_KINDS.has(auditKind)) {
        // Protected pairs stay with a person, and a pair needs both
        // sides past. primaryPast null means the kept listing the
        // flag named is gone, where the flagged side being past is
        // enough (unless the flagged side itself is protected) —
        // but an unparseable flag names no kept listing at all, so
        // its dates and protection are unknown and it never expires.
        if (facts.protectedSubject || facts.primaryUnparseable) return false
        return primaryPast !== false
      }
      // The coords phase digests protected listings for a person, so
      // expiry must not close those flags either. Time-conflict and
      // expired-hidden flags are auto-closed by their phases even on
      // protected listings, so expiring them changes no policy.
      if (auditKind === 'MISSING_COORDS' && facts.protectedSubject) return false
      return true
    }
    case 'event':
      return item.kind === 'HELD_EVENT'
    case 'event_report': {
      if (item.kind !== 'EVENT_REPORT') return false
      if (!facts.reportReason || !EXPIRABLE_REPORT_REASONS.has(facts.reportReason)) return false
      // A duplicate report is a duplicate judgement; on a protected
      // listing that judgement belongs to a person, as with pairs.
      if (facts.reportReason === 'DUPLICATE' && facts.protectedSubject) return false
      return true
    }
    case 'event_claim':
      // Never. A terminal REJECTED would decide competing claims by
      // elimination and close disputes / evidence requests a person
      // is mid-way through. Claims stay owner-visible until decided.
      return false
    default:
      // venue_claim, venue_profile and anything unknown: the subject
      // persists beyond the event, so it stays with the owner.
      return false
  }
}

export type PastItem = {
  item: DigestItemRef
  eventId: string
  primaryId: string | null
}

/** Start of the undone-expiry guard window, measured from the undo. */
export function undoneGuardSince(now: Date): Date {
  return new Date(now.getTime() - UNDONE_EXPIRY_GUARD_MS)
}

/**
 * True when an expiry undone at `undoneAt` still suppresses
 * re-expiry at `now`. Anchored to the undo, not the decision's
 * creation: undo is allowed up to 30 days after creation, so a
 * creation-anchored window would re-expire a day-29 undo about a
 * day later instead of honouring it for 30 days.
 */
export function undoneWithinGuard(undoneAt: Date | null, now: Date): boolean {
  return undoneAt != null && undoneAt.getTime() >= undoneGuardSince(now).getTime()
}

/**
 * Removes items whose expiry the owner recently undid, so the sweep
 * does not re-close them and the digest shows them again — the
 * owner's explicit "bring it back" reaches the Monday checkpoint.
 */
export function applyUndoneGuard(
  past: ReadonlyMap<string, PastItem>,
  undone: readonly { targetType: string; targetId: string; undoneAt: Date | null }[],
  now: Date,
): Map<string, PastItem> {
  const suppressed = new Set(
    undone
      .filter((row) => undoneWithinGuard(row.undoneAt, now))
      .map((row) => `${row.targetType}:${row.targetId}`),
  )
  const out = new Map<string, PastItem>()
  for (const [id, info] of past) {
    if (!suppressed.has(`${info.item.targetType}:${info.item.targetId}`)) out.set(id, info)
  }
  return out
}

/**
 * The digest's actionable selection: past items are neither shown nor
 * counted. When the loaded window did not cover the whole queue
 * (`totalOpen` beyond the window), items past the window are counted
 * as waiting — the headline may overstate, never understate, and the
 * shown items are still all actionable.
 */
export function selectActionable<T extends { id: string }>(
  windowItems: readonly T[],
  pastIds: ReadonlySet<string>,
  totalOpen: number,
  shown: number,
): { shownItems: T[]; waiting: number; extra: number } {
  const actionable = windowItems.filter((item) => !pastIds.has(item.id))
  const beyondWindow = Math.max(0, totalOpen - windowItems.length)
  const waiting = actionable.length + beyondWindow
  const shownItems = actionable.slice(0, shown)
  return { shownItems, waiting, extra: Math.max(0, waiting - shownItems.length) }
}

/**
 * Loads the records behind a batch of waiting items and returns the
 * ones whose event has passed, keyed by item id. Batched: one query
 * per target type, one for the events, and the occurrence/series
 * guards only for events already past on their own dates.
 * `enabled` is required so no caller can accidentally bypass the
 * owner's rule switches.
 */
export async function classifyPastItems(
  items: readonly DigestItemRef[],
  now: Date,
  enabled: Record<RuleKey, boolean>,
): Promise<Map<string, PastItem>> {
  const out = new Map<string, PastItem>()
  if (!items.length) return out
  const { prisma } = await import('@/lib/db')

  const auditIds = items.filter((i) => i.targetType === 'quality_audit').map((i) => i.targetId)
  const reportIds = items.filter((i) => i.targetType === 'event_report').map((i) => i.targetId)
  // Claims are not loaded at all: they never expire (see itemIsPast),
  // so there is nothing to resolve for them.
  const [audits, reports] = await Promise.all([
    auditIds.length
      ? prisma.qualityAudit.findMany({ where: { id: { in: auditIds } }, select: { id: true, eventId: true, detail: true, action: true, status: true } })
      : [],
    reportIds.length
      ? prisma.eventReport.findMany({ where: { id: { in: reportIds } }, select: { id: true, eventId: true, reason: true, status: true } })
      : [],
  ])
  const auditById = new Map(audits.map((row) => [row.id, row]))
  const reportById = new Map(reports.map((row) => [row.id, row]))

  const factsByItem = new Map<string, ItemFacts>()
  const eventIds = new Set<string>()
  for (const item of items) {
    let facts: ItemFacts = {
      eventId: null, primaryId: null, reportReason: null, targetExists: false,
      targetAwaitingDecision: false, primaryUnparseable: false, auditAction: null,
      protectedSubject: false,
    }
    if (item.targetType === 'quality_audit') {
      const audit = auditById.get(item.targetId)
      if (audit) {
        const primaryId = duplicatePrimaryId(audit.detail)
        facts = {
          eventId: audit.eventId,
          primaryId,
          reportReason: null,
          targetExists: true,
          // A closed (or status-null log) audit is not ours to
          // retire; fail safe so the email keeps showing its item.
          targetAwaitingDecision: targetStillAwaitingDecision(item.targetType, audit.status),
          primaryUnparseable: primaryIsUnparseable(audit.action, primaryId),
          auditAction: audit.action,
          protectedSubject: false,
        }
      }
    } else if (item.targetType === 'event') {
      // targetAwaitingDecision is settled below from the loaded
      // event's moderationStatus; until then it fails safe.
      facts = {
        eventId: item.targetId, primaryId: null, reportReason: null, targetExists: true,
        targetAwaitingDecision: false, primaryUnparseable: false, auditAction: null,
        protectedSubject: false,
      }
    } else if (item.targetType === 'event_report') {
      const report = reportById.get(item.targetId)
      if (report) {
        facts = {
          eventId: report.eventId, primaryId: null, reportReason: report.reason, targetExists: true,
          targetAwaitingDecision: targetStillAwaitingDecision(item.targetType, report.status),
          primaryUnparseable: false, auditAction: null, protectedSubject: false,
        }
      }
    }
    factsByItem.set(item.id, facts)
    if (facts.eventId) eventIds.add(facts.eventId)
    if (facts.primaryId) eventIds.add(facts.primaryId)
  }
  if (!eventIds.size) return out

  const events = await prisma.event.findMany({
    where: { id: { in: [...eventIds] } },
    select: {
      id: true, title: true, venueName: true, city: true,
      date: true, endDate: true, startsAt: true, endsAt: true,
      seriesKey: true, recurrence: true, status: true, moderationStatus: true,
      promoterId: true, organiserEditedAt: true,
      promotions: { where: { status: 'ACTIVE' }, select: { id: true }, take: 1 },
      fieldOverrides: { where: { active: true }, select: { id: true }, take: 1 },
    },
  })
  const eventById = new Map(events.map((row) => [row.id, row]))
  const protectedByEventId = new Map(events.map((row) => [row.id, isProtectedListing(row)]))

  // Guards only matter for events past on their own dates.
  const candidates = events.filter((event) => eventIsPast(event, now))
  const futureOccurrenceEventIds = new Set<string>()
  const futureSeriesKeys = new Set<string>()
  const futureIdentities = new Set<string>()
  const identityOf = (row: { title: string; venueName: string; city: string }) =>
    JSON.stringify([row.title, row.venueName, row.city])
  if (candidates.length) {
    const today = new Date(now)
    today.setUTCHours(0, 0, 0, 0)
    const seriesKeys = [...new Set(candidates.map((e) => e.seriesKey).filter((k): k is string => !!k))]
    const candidateTitles = [...new Set(candidates.map((e) => e.title))]
    const candidateCities = [...new Set(candidates.map((e) => e.city))]
    const [occurrences, siblings, identitySiblings] = await Promise.all([
      prisma.eventOccurrence.findMany({
        where: {
          eventId: { in: candidates.map((e) => e.id) },
          OR: [{ endsAt: { gte: now } }, { startsAt: { gte: now } }],
        },
        select: { eventId: true },
        distinct: ['eventId'],
      }),
      seriesKeys.length
        ? prisma.event.findMany({
          where: { seriesKey: { in: seriesKeys }, date: { gte: today } },
          select: { seriesKey: true },
          distinct: ['seriesKey'],
        })
        : [],
      // A past row's seriesKey can be null (never backfilled while it
      // was upcoming) or stale (the venue name was tidied on upcoming
      // rows only, rewriting their keys). The series identity the
      // key is built from — title + venue + city — still matches the
      // live siblings in the null case and whenever the stored venue
      // name itself was not rewritten, so check it directly. Exact
      // match only: a renamed venue with a stale key and no
      // recurrence marker can still slip through, which is why the
      // recurrence grace above is period-aware as the second guard.
      prisma.event.findMany({
        where: { title: { in: candidateTitles }, city: { in: candidateCities }, date: { gte: today } },
        select: { title: true, venueName: true, city: true },
        distinct: ['title', 'venueName', 'city'],
      }),
    ])
    for (const row of occurrences) futureOccurrenceEventIds.add(row.eventId)
    for (const row of siblings) if (row.seriesKey) futureSeriesKeys.add(row.seriesKey)
    for (const row of identitySiblings) futureIdentities.add(identityOf(row))
  }

  const pastByEventId = new Map<string, boolean>()
  for (const event of events) {
    pastByEventId.set(event.id, eventIsPast(event, now, {
      hasFutureOccurrence: futureOccurrenceEventIds.has(event.id),
      hasFutureSeriesSibling:
        (!!event.seriesKey && futureSeriesKeys.has(event.seriesKey)) ||
        futureIdentities.has(identityOf(event)),
    }))
  }

  for (const item of items) {
    const facts = factsByItem.get(item.id) as ItemFacts
    if (!facts.eventId) continue
    // An item whose event row is gone fails safe to the owner, like a
    // missing target row. (Reports and audits cascade-delete with
    // their event, so this is belt-and-braces, not a live path.)
    if (!eventById.has(facts.eventId)) continue
    if (item.targetType === 'event') {
      // A held listing published or hidden since its item was raised
      // is no longer held; its item fails safe to the owner instead
      // of being hidden from the email and skipped by the sweep.
      facts.targetAwaitingDecision = targetStillAwaitingDecision(
        item.targetType,
        eventById.get(facts.eventId)?.moderationStatus ?? null,
      )
    }
    facts.protectedSubject =
      (protectedByEventId.get(facts.eventId) ?? false) ||
      (!!facts.primaryId && (protectedByEventId.get(facts.primaryId) ?? false))
    const eventPast = pastByEventId.get(facts.eventId) ?? false
    const primaryPast = facts.primaryId
      ? (eventById.has(facts.primaryId) ? (pastByEventId.get(facts.primaryId) ?? false) : null)
      : null
    if (itemIsPast(item, facts, eventPast, primaryPast, enabled)) {
      out.set(item.id, { item, eventId: facts.eventId, primaryId: facts.primaryId })
    }
  }
  if (!out.size) return out

  // Honour recent undos of expiry itself, in the shared verdict, so
  // neither the sweep nor the email guard overrides the owner.
  const undone = await prisma.opsDecision.findMany({
    where: {
      action: 'expire-past',
      undoneAt: { gte: undoneGuardSince(now) },
      targetId: { in: [...out.values()].map((info) => info.item.targetId) },
    },
    select: { targetType: true, targetId: true, undoneAt: true },
  })
  return applyUndoneGuard(out, undone, now)
}
