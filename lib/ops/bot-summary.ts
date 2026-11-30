import { prisma } from '@/lib/db'
import { digestSubject, eventLine, type SubjectFacts } from '@/lib/ops/describe'
import { BOOKKEEPING_ACTIONS, sampled } from '@/lib/ops/sample'
import { duplicatePrimaryId } from '@/lib/trust-queue'

/** Plain-English labels for the bot-decision summary, by decision kind. */
export const BOT_KIND_LABELS: Record<string, string> = {
  EXPIRED_HIDDEN: 'Expired listings closed',
  MISSING_COORDS: 'Missing map pins settled',
  TIME_CONFLICT: 'Time conflicts closed (listings unchanged)',
  DUPLICATE_FLAGGED: 'Duplicate flags settled',
  DUPLICATE_REVIEW: 'Possible duplicates judged',
  HELD_EVENT: 'Held listings decided',
  EVENT_REPORT: 'Listing reports decided',
  EVENT_CLAIM: 'Listing claims decided',
  VENUE_CLAIM: 'Venue claims decided',
  VENUE_PROFILE: 'Venue edits applied',
}

export function botKindLabel(kind: string): string {
  return BOT_KIND_LABELS[kind] ?? kind.replace(/_/g, ' ').toLowerCase()
}

/** Spot-check cards are for judging, not volume: cap them like every other surface. */
export const SAMPLE_CAP = 20

export type BotDecisionSample = {
  id: string
  kind: string
  action: string
  reason: string
  confidence: number
  actor: string
  targetType: string
  targetId: string
  createdAt: Date
  /** Which listing or venue the decision was about, when it can be named. */
  subject: string | null
}

export type BotWeekSummary = {
  /** Bot decisions in the last 7 days, bookkeeping rows excluded. */
  total: number
  byKind: { kind: string; label: string; count: number }[]
  /** The deterministic 5% spot-check sample of the same population, capped. */
  sample: BotDecisionSample[]
}

type DecisionRow = Omit<BotDecisionSample, 'subject'>

/**
 * Names the listing or venue behind each sampled decision, reusing the
 * digest describer's subject builder. A spot-check the owner cannot
 * identify cannot be judged, so every surface that shows the sample
 * shows the subject too. Failures leave subjects null; the sample
 * itself is never blocked by enrichment.
 */
async function describeSample(rows: DecisionRow[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!rows.length) return out
  try {
    const auditIds = rows.filter((r) => r.targetType === 'quality_audit').map((r) => r.targetId)
    const reportIds = rows.filter((r) => r.targetType === 'event_report').map((r) => r.targetId)
    const eventClaimIds = rows.filter((r) => r.targetType === 'event_claim').map((r) => r.targetId)
    const venueClaimIds = rows.filter((r) => r.targetType === 'venue_claim').map((r) => r.targetId)
    const changeIds = rows.filter((r) => r.targetType === 'venue_profile').map((r) => r.targetId)
    const [audits, reports, eventClaims, venueClaims, changes] = await Promise.all([
      auditIds.length ? prisma.qualityAudit.findMany({ where: { id: { in: auditIds } }, select: { id: true, eventId: true, detail: true } }) : [],
      reportIds.length ? prisma.eventReport.findMany({ where: { id: { in: reportIds } }, select: { id: true, eventId: true, reason: true, details: true } }) : [],
      eventClaimIds.length ? prisma.eventClaim.findMany({ where: { id: { in: eventClaimIds } }, select: { id: true, eventId: true, orgName: true } }) : [],
      venueClaimIds.length ? prisma.venueClaimRequest.findMany({ where: { id: { in: venueClaimIds } }, select: { id: true, venueId: true, fullName: true, businessEmail: true } }) : [],
      changeIds.length ? prisma.venueProfileChange.findMany({ where: { id: { in: changeIds } }, select: { id: true, venueId: true, fieldName: true, proposedValue: true } }) : [],
    ])
    const auditById = new Map(audits.map((row) => [row.id, row]))
    const reportById = new Map(reports.map((row) => [row.id, row]))
    const eventClaimById = new Map(eventClaims.map((row) => [row.id, row]))
    const venueClaimById = new Map(venueClaims.map((row) => [row.id, row]))
    const changeById = new Map(changes.map((row) => [row.id, row]))

    const eventIds = new Set<string>()
    const venueIds = new Set<string>()
    for (const row of rows) {
      if (row.targetType === 'event') eventIds.add(row.targetId)
      const audit = auditById.get(row.targetId)
      if (audit?.eventId) eventIds.add(audit.eventId)
      const primaryId = audit ? duplicatePrimaryId(audit.detail) : null
      if (primaryId) eventIds.add(primaryId)
      const report = reportById.get(row.targetId)
      if (report) eventIds.add(report.eventId)
      const claim = eventClaimById.get(row.targetId)
      if (claim) eventIds.add(claim.eventId)
      const venueClaim = venueClaimById.get(row.targetId)
      if (venueClaim) venueIds.add(venueClaim.venueId)
      const change = changeById.get(row.targetId)
      if (change) venueIds.add(change.venueId)
    }
    const [events, venues] = await Promise.all([
      eventIds.size ? prisma.event.findMany({ where: { id: { in: [...eventIds] } }, select: { id: true, title: true, venueName: true, suburb: true, city: true, date: true, time: true } }) : [],
      venueIds.size ? prisma.venue.findMany({ where: { id: { in: [...venueIds] } }, select: { id: true, name: true, city: true } }) : [],
    ])
    const eventById = new Map(events.map((row) => [row.id, row]))
    const venueById = new Map(venues.map((row) => [row.id, row]))

    for (const row of rows) {
      try {
        const audit = auditById.get(row.targetId) ?? null
        const report = reportById.get(row.targetId) ?? null
        const claim = eventClaimById.get(row.targetId) ?? null
        const venueClaim = venueClaimById.get(row.targetId) ?? null
        const change = changeById.get(row.targetId) ?? null
        const eventId = row.targetType === 'event' ? row.targetId : audit?.eventId ?? report?.eventId ?? claim?.eventId ?? null
        const venue = change ? venueById.get(change.venueId) : venueClaim ? venueById.get(venueClaim.venueId) : null
        const primaryId = audit ? duplicatePrimaryId(audit.detail) : null
        const facts: SubjectFacts = {
          event: eventId ? eventById.get(eventId) ?? null : null,
          primary: primaryId ? eventById.get(primaryId) ?? null : null,
          report: report ? { reason: report.reason, details: report.details } : null,
          claimOrg: claim?.orgName ?? null,
          claimant: venueClaim ? `${venueClaim.fullName} (${venueClaim.businessEmail})` : null,
          venueName: venue?.name ?? null,
          venueCity: venue?.city ?? null,
          changeField: change?.fieldName ?? null,
          changeValue: change?.proposedValue ?? null,
        }
        // Kinds without a dedicated subject line (e.g. expired listings)
        // still name the listing or venue whenever one was loaded.
        const subject = digestSubject({ kind: row.kind, targetType: row.targetType }, facts)
          ?? (facts.event ? eventLine(facts.event) : facts.venueName ? `Venue: ${facts.venueName}${facts.venueCity ? `, ${facts.venueCity}` : ''}` : null)
        if (subject) out.set(row.id, subject)
      } catch {
        // One undescribable decision must not blank the rest of the sample.
      }
    }
  } catch {
    return out
  }
  return out
}

/**
 * The week's bot decisions, shared by the Monday digest and the admin
 * page so both quote the same numbers and the same spot-check sample
 * for the same week window. Undone decisions are excluded: they were
 * already reviewed by the act of undoing them. (The undo tripwire
 * measures its own 28-day population, undone decisions included, using
 * the same sample hash.)
 */
export async function loadBotWeekSummary(now = new Date()): Promise<BotWeekSummary> {
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
  const rows: DecisionRow[] = await prisma.opsDecision.findMany({
    where: {
      createdAt: { gte: weekAgo },
      undoneAt: null,
      actor: { in: ['bot:rules', 'bot:ai'] },
      action: { notIn: [...BOOKKEEPING_ACTIONS] },
    },
    orderBy: { createdAt: 'desc' },
    select: { id: true, kind: true, action: true, reason: true, confidence: true, actor: true, targetType: true, targetId: true, createdAt: true },
  })
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.kind, (counts.get(row.kind) ?? 0) + 1)
  const sampleRows = sampled(rows).slice(0, SAMPLE_CAP)
  const subjects = await describeSample(sampleRows)
  return {
    total: rows.length,
    byKind: [...counts.entries()]
      .map(([kind, count]) => ({ kind, label: botKindLabel(kind), count }))
      .sort((a, b) => b.count - a.count),
    sample: sampleRows.map((row) => ({ ...row, subject: subjects.get(row.id) ?? null })),
  }
}
