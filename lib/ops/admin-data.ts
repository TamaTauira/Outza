import { prisma } from '@/lib/db'
import { ensureOpsTables } from '@/lib/ops/ensure'
import { loadRuleConfig } from '@/lib/ops/decide'
import { loadBotWeekSummary } from '@/lib/ops/bot-summary'
import { describeDigestItems } from '@/lib/ops/describe'
import { RULE_KEYS, type Thresholds } from '@/lib/ops/types'
import { undoAllowed } from '@/lib/ops/undo'

export const RULE_LABELS: Record<(typeof RULE_KEYS)[number], string> = {
  expired_hidden: 'Close expired listings',
  missing_coords: 'Place missing pins',
  time_conflict: 'Settle time conflicts',
  duplicate_flagged: 'Keep owner-protected duplicates',
  duplicate_review: 'Judge possible duplicates',
  held_events: 'Review held listings',
  event_reports: 'Check listing reports',
  claims: 'Decide organiser claims',
  venue_profile: 'Apply safe venue edits',
}

export type OpsDecisionRow = {
  id: string
  kind: string
  action: string
  reason: string
  confidence: number
  actor: string
  targetType: string
  targetId: string
  createdAt: string
  undoneAt: string | null
  undoable: boolean
  /** Which listing or venue the decision was about (spot-check rows only). */
  subject?: string | null
}

export type OpsQueueItem = {
  id: string
  kind: string
  summary: string
  confidence: number
  createdAt: string
  status: string
  resolvedAt: string | null
}

export type OpsPageData = {
  openDigest: number
  handledWeek: number
  undone: number
  byKind: { kind: string; count: number }[]
  decisions: OpsDecisionRow[]
  /** This week's spot-check sample of bot decisions (deterministic 5%). */
  sample: OpsDecisionRow[]
  queue: OpsQueueItem[]
  decidedItem: OpsQueueItem | null
  rules: { key: string; label: string; enabled: boolean }[]
  thresholds: Thresholds
}

const QUEUE_SHOWN = 50

export async function loadOpsPage(now = new Date(), decidedId?: string | null): Promise<OpsPageData> {
  await ensureOpsTables()
  const [openDigest, undone, grouped, decisions, config, queueRows, decidedRow, weekSummary] = await Promise.all([
    prisma.opsDigestItem.count({ where: { status: 'OPEN' } }),
    prisma.opsDecision.count({ where: { undoneAt: { not: null } } }),
    prisma.opsDecision.groupBy({ by: ['kind'], _count: { _all: true }, where: { undoneAt: null, action: { not: 'undo' } } }),
    prisma.opsDecision.findMany({ orderBy: { createdAt: 'desc' }, take: 50 }),
    loadRuleConfig(),
    prisma.opsDigestItem.findMany({ where: { status: 'OPEN' }, orderBy: { createdAt: 'asc' }, take: QUEUE_SHOWN }),
    decidedId ? prisma.opsDigestItem.findUnique({ where: { id: decidedId } }) : Promise.resolve(null),
    loadBotWeekSummary(now),
  ])
  const described = await describeDigestItems([...queueRows, ...(decidedRow ? [decidedRow] : [])])
  const queueItem = (row: (typeof queueRows)[number]): OpsQueueItem => ({
    id: row.id,
    kind: row.kind,
    summary: described.get(row.id) ?? row.summary,
    confidence: row.confidence,
    createdAt: row.createdAt.toISOString(),
    status: row.status,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
  })
  return {
    openDigest,
    // One loader, one number: the header count and the spot-check basis
    // below can never drift apart.
    handledWeek: weekSummary.total,
    undone,
    queue: queueRows.map(queueItem),
    decidedItem: decidedRow ? queueItem(decidedRow) : null,
    byKind: grouped.map((row) => ({ kind: row.kind, count: row._count._all })).sort((a, b) => b.count - a.count),
    decisions: decisions.map((row) => ({
      id: row.id,
      kind: row.kind,
      action: row.action,
      reason: row.reason,
      confidence: row.confidence,
      actor: row.actor,
      targetType: row.targetType,
      targetId: row.targetId,
      createdAt: row.createdAt.toISOString(),
      undoneAt: row.undoneAt?.toISOString() ?? null,
      undoable: row.action !== 'undo' && undoAllowed(row.createdAt, row.undoneAt, now).ok,
    })),
    rules: RULE_KEYS.map((key) => ({ key, label: RULE_LABELS[key], enabled: config.enabled[key] })),
    thresholds: config.thresholds,
    sample: weekSummary.sample.map((row) => ({
      id: row.id,
      kind: row.kind,
      action: row.action,
      reason: row.reason,
      confidence: row.confidence,
      actor: row.actor,
      targetType: row.targetType,
      targetId: row.targetId,
      createdAt: row.createdAt.toISOString(),
      undoneAt: null,
      undoable: undoAllowed(row.createdAt, null, now).ok,
      subject: row.subject,
    })),
  }
}
