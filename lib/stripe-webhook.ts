/**
 * F-09 (Security Hardening Phase 2, Job 10 / B-3): Stripe webhook
 * event-id dedupe, mirroring the Resend webhook's proven pattern
 * (app/api/webhooks/resend/route.ts + the EmailWebhookEvent table).
 *
 * The Stripe route claims the event id in StripeWebhookEvent BEFORE
 * running any handler: a unique-violation (P2002) means Stripe has
 * already delivered this event and it was processed, so the route
 * answers 200 without re-running activation. If handling fails, the
 * route releases the claim (releaseStripeEvent) and answers 500, so
 * Stripe's redelivery is claimed and processed afresh. Any other
 * claim error propagates: nothing is processed and the route answers
 * 500, so the provider retries — fail-closed, never double-processed.
 *
 * The claim happens only AFTER constructEvent has verified the
 * signature, so an unauthenticated caller cannot burn event ids.
 */

/** The slice of the Prisma delegate this module needs (prisma.stripeWebhookEvent). */
export interface StripeEventClaimStore {
  create(args: { data: { id: string; type: string } }): Promise<unknown>
  delete(args: { where: { id: string } }): Promise<unknown>
}

export type StripeEventClaim = 'claimed' | 'duplicate'

/**
 * Claim a Stripe event id for processing. Returns 'duplicate' when the
 * id is already recorded (Prisma P2002 unique violation); rethrows any
 * other error so the caller can fail closed with a 500.
 */
export async function claimStripeEvent(
  store: StripeEventClaimStore,
  event: { id: string; type: string },
): Promise<StripeEventClaim> {
  try {
    await store.create({ data: { id: event.id, type: event.type } })
    return 'claimed'
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') return 'duplicate'
    throw err
  }
}

/**
 * Release a claim after a handler failure so the provider's redelivery
 * is processed. Best-effort: a failed release must not mask the
 * original handler error, so errors are swallowed here.
 */
export async function releaseStripeEvent(store: StripeEventClaimStore, id: string): Promise<void> {
  await store.delete({ where: { id } }).catch(() => {})
}
