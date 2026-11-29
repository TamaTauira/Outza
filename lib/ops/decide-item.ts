/**
 * One decision path for a digest item, shared by the weekly email links and
 * the admin Operations queue, so both apply the same payload action and
 * write the same decision row. Both paths claim the item itself first —
 * the store's conditional OPEN → decided write — so neither can apply a
 * decision the other has already claimed.
 */
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { applyOpsAction, type ApplyInput } from '@/lib/ops/apply'
import { decide } from '@/lib/ops/decide'
import { ensureOpsTables } from '@/lib/ops/ensure'
import { describeDigestItem } from '@/lib/ops/describe'
import { prismaDigestStore } from '@/lib/ops/digest-store'
import type { StoredDigestItem } from '@/lib/ops/digest-link'
import type { DigestAction } from '@/lib/ops/tokens'

export function applyInputFromPayload(payload: Record<string, unknown> | null): ApplyInput {
  const p = payload ?? {}
  return {
    auditId: typeof p.auditId === 'string' ? p.auditId : null,
    eventId: typeof p.eventId === 'string' ? p.eventId : null,
    reportId: typeof p.reportId === 'string' ? p.reportId : null,
    claimId: typeof p.claimId === 'string' ? p.claimId : null,
    claimKind: p.claimKind === 'venue' || p.claimKind === 'event' ? p.claimKind : null,
    venueId: typeof p.venueId === 'string' ? p.venueId : null,
    changeId: typeof p.changeId === 'string' ? p.changeId : null,
    field: typeof p.field === 'string' ? p.field : null,
    value: typeof p.value === 'string' ? p.value : null,
    primaryId: typeof p.primaryId === 'string' ? p.primaryId : null,
    email: typeof p.email === 'string' ? p.email : null,
    patch: p.patch && typeof p.patch === 'object' ? p.patch as Record<string, unknown> : null,
  }
}

/**
 * Applies the item's approve/decline action and records the decision.
 * The decision reason is the described (specific) summary, so Recent
 * decisions in admin names the listing too, not just the boilerplate.
 */
export async function applyDigestDecision(item: StoredDigestItem, action: DigestAction, actor: string): Promise<void> {
  const payload = item.payload ?? {}
  const name = String(action === 'approve' ? payload.approveAction : payload.declineAction)
  // Describe first (reads only), so nothing sits between the apply and the
  // decision record but the record write itself.
  const reason = await describeDigestItem({
    id: item.id,
    kind: item.kind ?? 'DIGEST',
    targetType: item.targetType ?? 'digest',
    targetId: item.targetId ?? item.id,
    summary: item.summary,
    payload: item.payload,
  }).catch(() => item.summary)
  const applied = await applyOpsAction({ ...applyInputFromPayload(payload), action: name })
  // The action has landed. If recording the decision fails now, keep the
  // outcome and log it rather than throwing: the callers would put the item
  // back to OPEN, and a second decision would apply the action twice.
  await decide({
    kind: 'DIGEST',
    targetType: typeof payload.targetType === 'string' ? payload.targetType : 'digest',
    targetId: item.id,
    action,
    reason,
    confidence: 1,
    actor,
    before: applied.before as Prisma.InputJsonValue,
    after: applied.after as Prisma.InputJsonValue,
  }).catch((err) => {
    console.error('[ops] decision applied but could not be recorded', item.id, err)
  })
}

function payloadOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/**
 * Decides one OPEN item from the admin queue. The item row is claimed first
 * (OPEN → APPROVED/DECLINED in one conditional write) so a double click, a
 * second admin, or the email link cannot apply it twice; a failed apply
 * puts the item back. Deciding here also spends the item's email tokens.
 */
export async function decideDigestItemInAdmin(itemId: string, action: DigestAction, actor: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  await ensureOpsTables()
  const store = prismaDigestStore()
  const row = await prisma.opsDigestItem.findUnique({ where: { id: itemId } })
  if (!row) return { ok: false, reason: 'That item is not on the list.' }
  if (row.status !== 'OPEN') return { ok: false, reason: 'That item was already decided.' }
  const claimed = await store.claimItem(itemId, action === 'approve' ? 'APPROVED' : 'DECLINED', new Date())
  if (!claimed) return { ok: false, reason: 'That item was already decided.' }
  const item: StoredDigestItem = {
    id: row.id,
    status: row.status,
    summary: row.summary,
    payload: payloadOf(row.payload),
    kind: row.kind,
    targetType: row.targetType,
    targetId: row.targetId,
  }
  try {
    await applyDigestDecision(item, action, actor)
  } catch (err) {
    await store.releaseItem(itemId).catch(() => {})
    throw err
  }
  // Best effort: the item is decided either way (a spent item rejects its
  // links), so a failure here must not report the decision itself as failed.
  await store.markItemTokensUsed(itemId, new Date()).catch(() => {})
  return { ok: true }
}
