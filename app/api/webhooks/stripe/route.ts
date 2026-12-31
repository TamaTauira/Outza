import { NextResponse } from 'next/server'
import Stripe from 'stripe'
import { prisma } from '@/lib/db'
import { activateOrder, activatePromotion, activateProPass } from '@/lib/promotions'
import { notifyPromotionPurchased, notifyProPurchased } from '@/lib/promotion-email'
import { activateLocalAd } from '@/lib/local-ads'
import { handleSponsorshipStripeEvent } from '@/lib/sponsorship-billing'
import { claimStripeEvent, releaseStripeEvent } from '@/lib/stripe-webhook'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  const secretKey = process.env.STRIPE_SECRET_KEY
  const whSecret = process.env.STRIPE_WEBHOOK_SECRET
  if (!secretKey || !whSecret) return NextResponse.json({ error: 'Stripe not configured' }, { status: 400 })
  const stripe = new Stripe(secretKey)
  const body = await req.text()
  const sig = req.headers.get('stripe-signature') ?? ''
  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(body, sig, whSecret)
  } catch (e: any) {
    console.error('Stripe webhook signature failed:', e?.message)
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
  }

  // F-09 (Job 10 / B-3): claim the event id BEFORE any handler runs,
  // mirroring the Resend webhook's EmailWebhookEvent dedupe. The claim
  // sits after constructEvent on purpose: an unauthenticated caller
  // must not be able to burn event ids, so the unconfigured (400) and
  // bad-signature (400) paths above stay ahead of any dedupe write.
  // A duplicate delivery answers 200 without re-running activation;
  // any other claim error answers 500 with nothing processed, so
  // Stripe retries — fail-closed, never double-processed.
  //
  // LAUNCH GATE: prisma/sql/20261219_stripe_webhook_event.sql must be
  // run against production BEFORE any Stripe keys are set. If keys
  // were set with the StripeWebhookEvent table missing, the claim
  // would throw a non-P2002 error -> 500 -> no processing (fail-closed,
  // no double-activation; payments stay dormant until then anyway,
  // since STRIPE_SECRET_KEY is absent in production today).
  let claim: Awaited<ReturnType<typeof claimStripeEvent>>
  try {
    claim = await claimStripeEvent(prisma.stripeWebhookEvent, event)
  } catch (e: any) {
    console.error('Stripe webhook dedupe claim failed:', e?.message)
    return NextResponse.json({ error: 'Handler error' }, { status: 500 })
  }
  if (claim === 'duplicate') return NextResponse.json({ received: true, duplicate: true })

  try {
    const session = event.data.object as Stripe.Checkout.Session
    const { orderId, promotionId, proPassId, localAdId } = session?.metadata ?? {}
    if (event.type === 'checkout.session.completed' && session.payment_status === 'paid' && session.metadata?.kind !== 'venue') {
      if (orderId) {
        const { changed } = await activateOrder(orderId)
        if (changed.length) await notifyPromotionPurchased(changed[0], orderId)
      } else if (promotionId) {
        // Legacy single-line checkouts
        const { changed } = await activatePromotion(promotionId)
        if (changed) await notifyPromotionPurchased(promotionId)
      } else if (proPassId) {
        if (await activateProPass(proPassId)) await notifyProPurchased(proPassId)
      } else if (localAdId) {
        await activateLocalAd(localAdId)
      }
    } else if (event.type === 'checkout.session.expired' && session.metadata?.kind !== 'venue') {
      if (orderId) await prisma.promotion.updateMany({ where: { orderId, status: 'PENDING' }, data: { status: 'CANCELLED' } })
      if (promotionId) await prisma.promotion.updateMany({ where: { id: promotionId, status: 'PENDING' }, data: { status: 'CANCELLED' } })
      if (proPassId) await prisma.proPass.updateMany({ where: { id: proPassId, status: 'PENDING' }, data: { status: 'CANCELLED' } })
      if (localAdId) await prisma.localAd.updateMany({ where: { id: localAdId, status: 'PENDING' }, data: { status: 'CANCELLED' } })
    }
    await handleSponsorshipStripeEvent(event)
  } catch (e: any) {
    console.error('Stripe webhook handling error:', e?.message)
    // Release the dedupe claim so Stripe's redelivery is processed.
    await releaseStripeEvent(prisma.stripeWebhookEvent, event.id)
    return NextResponse.json({ error: 'Handler error' }, { status: 500 })
  }
  return NextResponse.json({ received: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
