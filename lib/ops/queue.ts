import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { ensureOpsTables } from '@/lib/ops/ensure'
import { duplicatePrimaryId, sameDuplicatePair } from '@/lib/trust-queue'
import { timeConflictDigestSuppression } from '@/lib/ops/rules'

export async function markDigestItem(targetType: string, targetId: string, status: 'HANDLED' | 'OPEN' | 'QUEUED'): Promise<void> {
  await ensureOpsTables()
  await prisma.opsDigestItem.updateMany({
    where: { targetType, targetId, status: { in: ['QUEUED', 'OPEN'] } },
    data: { status, resolvedAt: status === 'HANDLED' ? new Date() : null },
  })
}

export async function upsertDigestItem(input: {
  kind: string
  targetType: string
  targetId: string
  summary: string
  confidence: number
  status: 'QUEUED' | 'OPEN' | 'HANDLED' | 'APPROVED' | 'DECLINED'
  payload?: Prisma.InputJsonValue
}): Promise<void> {
  await ensureOpsTables()
  const open = await prisma.opsDigestItem.findFirst({
    where: { targetType: input.targetType, targetId: input.targetId, status: { in: ['QUEUED', 'OPEN'] } },
    select: { id: true },
  })
  const data = {
    kind: input.kind.slice(0, 80),
    summary: input.summary.slice(0, 2000),
    confidence: input.confidence,
    status: input.status,
    payload: input.payload,
    resolvedAt: input.status === 'QUEUED' || input.status === 'OPEN' ? null : new Date(),
  }
  if (open) {
    await prisma.opsDigestItem.update({ where: { id: open.id }, data })
    return
  }
  try {
    await prisma.opsDigestItem.create({
      data: { ...data, targetType: input.targetType.slice(0, 80), targetId: input.targetId.slice(0, 80) },
    })
  } catch (err) {
    if ((err as { code?: string }).code !== 'P2002') throw err
  }
}

/**
 * True when an OPEN digest item already waits for the same duplicate pair
 * under a different audit row. The pair is matched unordered: a later pass
 * can flag the same two listings from the other side (flagged and kept
 * swap places when the ranking changes), and the owner only needs the
 * pair once. Best-effort: within a run the resolver is sequential, so a
 * second row of the pair always sees the first row's item; two resolver
 * runs overlapping in time could both pass this check and mint one extra
 * item between them — one more copy of a pair the owner is already
 * deciding, never a wrong pair.
 */
export async function openDigestItemExistsForPair(input: {
  eventId: string
  primaryId: string
  exceptTargetId: string
}): Promise<boolean> {
  await ensureOpsTables()
  const rows = await prisma.qualityAudit.findMany({
    where: {
      id: { not: input.exceptTargetId },
      action: { in: ['DUPLICATE_REVIEW', 'DUPLICATE_FLAGGED'] },
      eventId: { in: [input.eventId, input.primaryId] },
    },
    select: { id: true, eventId: true, detail: true },
  })
  const pairRowIds = rows
    .filter((row) => {
      const other = duplicatePrimaryId(row.detail)
      if (!other || !row.eventId) return false
      return sameDuplicatePair(
        { eventId: row.eventId, primaryId: other },
        { eventId: input.eventId, primaryId: input.primaryId },
      )
    })
    .map((row) => row.id)
  if (!pairRowIds.length) return false
  const item = await prisma.opsDigestItem.findFirst({
    where: { targetType: 'quality_audit', targetId: { in: pairRowIds }, status: { in: ['QUEUED', 'OPEN'] } },
    select: { id: true },
  })
  return !!item
}

/**
 * The digest item for a listing held for review, written at hold time
 * (the way Local queues its PENDING listings) rather than left for the
 * resolver to mint: the item exists from the moment of the hold, so a
 * held listing can never be stranded by the resolver's live-since gate
 * or a future rule change. The resolver still judges the held listing
 * itself in its held-events phase and marks this item HANDLED when it
 * acts; if it routes the listing to the owner instead, its own upsert
 * refreshes this same item (one open item per target). The payload
 * carries the held-event decision actions from birth, so the item is
 * decidable whenever it surfaces: approve publishes, decline keeps
 * hidden.
 */
export async function queueHeldEventItem(input: { eventId: string; summary: string }): Promise<void> {
  try {
    await upsertDigestItem({
      kind: 'HELD_EVENT',
      targetType: 'event',
      targetId: input.eventId,
      summary: input.summary,
      confidence: 0,
      status: 'QUEUED',
      payload: { eventId: input.eventId, approveAction: 'publish', declineAction: 'keep-hidden' },
    })
  } catch (err) {
    console.error('[ops] held-event queue write failed', err instanceof Error ? err.message : err)
  }
}

/** Replaces a one-by-one trust email. Disputes and payments still email separately. */
export async function queueTrustItem(input: {
  kind: string
  targetType: string
  targetId: string
  summary: string
}): Promise<void> {
  try {
    await upsertDigestItem({ ...input, confidence: 0, status: 'QUEUED' })
  } catch (err) {
    console.error('[ops] queue write failed', err instanceof Error ? err.message : err)
  }
}

/** Load the TIME_CONFLICT digest items that could suppress a new
 *  one for this event and apply timeConflictDigestSuppression. */
export async function timeConflictDigestAlreadyHandled(input: {
  eventId: string
  identity: string
  exceptTargetId: string
  now?: Date
}): Promise<'skip-self' | 'close-sibling' | null> {
  await ensureOpsTables()
  const now = input.now ?? new Date()
  const cutoff = new Date(now.getTime() - 30 * 86_400_000)
  const items = await prisma.opsDigestItem.findMany({
    where: {
      kind: 'TIME_CONFLICT',
      targetType: 'quality_audit',
      OR: [
        { status: { in: ['QUEUED', 'OPEN'] } },
        { createdAt: { gte: cutoff } },
        { resolvedAt: { gte: cutoff } },
      ],
    },
    select: { targetId: true, status: true, createdAt: true, resolvedAt: true, payload: true },
    orderBy: { createdAt: 'desc' },
    take: 500,
  })
  return timeConflictDigestSuppression(items, { ...input, now })
}
