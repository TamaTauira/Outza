import { prisma } from '@/lib/db'
import { PRO_PLAN, TIER_KEYS, TIER_RANK, tierDef, type Tier } from '@/lib/tiers'

export function activePromoWhere(now = new Date()) {
  return { status: 'ACTIVE', endsAt: { gt: now }, paymentMode: { not: 'test' } }
}

/** eventId -> highest active tier (add-ons are ignored) */
export async function activeTierMap(eventIds: string[]): Promise<Record<string, Tier>> {
  const out: Record<string, Tier> = {}
  if (!eventIds.length) return out
  const rows = await prisma.promotion.findMany({
    where: { eventId: { in: eventIds }, tier: { in: TIER_KEYS }, ...activePromoWhere() },
    select: { eventId: true, tier: true },
  })
  for (const r of rows) {
    const t = r.tier as Tier
    if (!out[r.eventId] || TIER_RANK[t] > TIER_RANK[out[r.eventId]]) out[r.eventId] = t
  }
  return out
}

/**
 * Marks a promotion as paid/active for its campaign length. Idempotent.
 *
 * The read-check-write runs inside a transaction serialised by a Postgres
 * advisory lock keyed on the promotion's event + product, so activations
 * for the same event + product cannot interleave: two paid orders whose
 * webhooks land together stack in sequence instead of both extending from
 * the same prior end. Paid stacking semantics are otherwise unchanged.
 *
 * A test-mode promotion is never stacked and never duplicated: if another
 * test-mode promotion for the same promoter, event and product is already
 * ACTIVE with time left, this one is set CANCELLED instead of activated
 * and the result reports duplicate: true.
 */
export async function activatePromotion(promotionId: string, days?: number) {
  // Probe the lock key first — the row's event + product never change.
  const probe = await prisma.promotion.findUnique({ where: { id: promotionId }, select: { eventId: true, tier: true } })
  if (!probe) return { promo: null, changed: false, duplicate: false }
  const lockKey = `promotion-activation:${probe.eventId}:${probe.tier}`
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`
    const promo = await tx.promotion.findUnique({ where: { id: promotionId } })
    if (!promo) return { promo: null, changed: false, duplicate: false }
    if (promo.status === 'ACTIVE') return { promo, changed: false, duplicate: false }
    if (promo.paymentMode === 'test') {
      const held = await tx.promotion.findFirst({
        where: { promoterId: promo.promoterId, eventId: promo.eventId, tier: promo.tier, id: { not: promo.id }, status: 'ACTIVE', paymentMode: 'test', endsAt: { gt: new Date() } },
        select: { id: true },
      })
      if (held) {
        const cancelled = await tx.promotion.update({ where: { id: promo.id }, data: { status: 'CANCELLED' } })
        return { promo: cancelled, changed: false, duplicate: true }
      }
    }
    const len = days ?? promo.days ?? tierDef(promo.tier)?.days ?? 30
    // Extend from the latest active promotion of the same event & product so renewals stack
    const prior = await tx.promotion.findFirst({
      where: { eventId: promo.eventId, tier: promo.tier, id: { not: promo.id }, ...activePromoWhere() },
      orderBy: { endsAt: 'desc' },
    })
    const startsAt = prior?.endsAt && prior.endsAt > new Date() ? prior.endsAt : new Date()
    const endsAt = new Date(startsAt.getTime() + len * 86400000)
    const updated = await tx.promotion.update({
      where: { id: promo.id },
      data: { status: 'ACTIVE', startsAt: new Date(), endsAt },
    })
    return { promo: updated, changed: true, duplicate: false }
  }, { timeout: 20000 })
}

/**
 * Activates every line of a checkout order. Returns the ids that changed
 * state and the product keys whose activation was refused as a duplicate
 * of an already-active test-mode promotion (those rows are CANCELLED).
 */
export async function activateOrder(orderId: string) {
  const rows = await prisma.promotion.findMany({ where: { orderId }, select: { id: true, tier: true } })
  const changed: string[] = []
  const duplicates: string[] = []
  for (const r of rows) {
    const res = await activatePromotion(r.id)
    if (res.changed) changed.push(r.id)
    if (res.duplicate) duplicates.push(r.tier)
  }
  return { changed, duplicates }
}

export const isProActive = (proUntil?: Date | string | null) => !!proUntil && new Date(proUntil) > new Date()

/** Activates a Pro pass, stacking on any remaining Pro time. Idempotent. */
export async function activateProPass(passId: string) {
  const pass = await prisma.proPass.findUnique({ where: { id: passId }, include: { user: { select: { proUntil: true } } } })
  if (!pass || pass.status === 'ACTIVE') return false
  const from = isProActive(pass.user.proUntil) ? new Date(pass.user.proUntil!) : new Date()
  // The pass length lives in exactly one place — PRO_PLAN.days in
  // lib/tiers, the same value every price surface renders. A hard-coded
  // 30 here used to shadow it: change the plan in tiers and activation
  // would silently have kept granting the old length.
  const endsAt = new Date(from.getTime() + PRO_PLAN.days * 86400000)
  await prisma.$transaction([
    prisma.proPass.update({ where: { id: pass.id }, data: { status: 'ACTIVE', startsAt: new Date(), endsAt } }),
    prisma.user.update({ where: { id: pass.userId }, data: { proUntil: endsAt } }),
  ])
  return true
}
