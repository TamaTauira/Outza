import { prisma } from '@/lib/db'
import { BOOKKEEPING_ACTIONS, sampled } from '@/lib/ops/sample'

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
}

export type BotWeekSummary = {
  /** Bot decisions in the last 7 days, bookkeeping rows excluded. */
  total: number
  byKind: { kind: string; label: string; count: number }[]
  /** The deterministic 5% spot-check sample of the same population. */
  sample: BotDecisionSample[]
}

/**
 * The week's bot decisions, shared by the Monday digest and the admin
 * page so both quote the same numbers and the same spot-check sample.
 * Undone decisions are excluded: they were already reviewed by the act
 * of undoing them.
 */
export async function loadBotWeekSummary(now = new Date()): Promise<BotWeekSummary> {
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
  const rows = await prisma.opsDecision.findMany({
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
  return {
    total: rows.length,
    byKind: [...counts.entries()]
      .map(([kind, count]) => ({ kind, label: botKindLabel(kind), count }))
      .sort((a, b) => b.count - a.count),
    sample: sampled(rows),
  }
}
