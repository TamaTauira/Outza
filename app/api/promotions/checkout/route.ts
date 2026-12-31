import { NextResponse } from 'next/server'
import crypto from 'crypto'
import Stripe from 'stripe'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized, forbidden, isPromoter } from '@/lib/session'
import { PRO_PLAN, isAddon, isDuration, isTier, productName, quote, type Addon } from '@/lib/tiers'
import { activateOrder, activateProPass, isProActive } from '@/lib/promotions'
import { notifyPromotionPurchased, notifyProPurchased } from '@/lib/promotion-email'
import { unverifiedGate, ageDeclarationGate } from '@/lib/account-flow'
import { unpaidTestCheckoutAllowed } from '@/lib/checkout-gate'
import { enforcePromoterCheckout } from '@/lib/terms-accept'
import { venueRoleAllows } from '@/lib/ownership'
import { canManageVenue } from '@/lib/venue-access'

export const dynamic = 'force-dynamic'

/**
 * body: { eventId, tier, days?, addons?: string[] }  -> campaign checkout
 *    or { plan: 'PRO' }                              -> Promoter Pro (30-day pass)
 * returns { url } (Stripe Checkout) or { activated: true, testMode: true } when Stripe isn't configured.
 */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) return forbidden()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const gate = await unverifiedGate(me.id)
  if (gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
  const body = await req.json().catch(() => ({}))
  const terms = await enforcePromoterCheckout(me.id, body?.agreePromoterTerms)
  if (terms) return NextResponse.json({ error: terms.error }, { status: terms.status })
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim() || ''
  if (!secretKey && !unpaidTestCheckoutAllowed()) {
    return NextResponse.json({ error: 'Payments are not switched on yet.' }, { status: 503 })
  }
  const origin = req.headers.get('origin') || new URL(req.url).origin

  if (body?.plan === 'PRO') {
    const recent = await prisma.proPass.findFirst({
      where: { userId: me.id, createdAt: { gt: new Date(Date.now() - 90_000) }, status: { in: ['PENDING', 'ACTIVE'] } },
      select: { id: true },
    })
    if (recent) return NextResponse.json({ error: 'A Pro purchase just went through. Check billing before buying again.' }, { status: 409 })
    const pass = await prisma.proPass.create({ data: { userId: me.id, amountCents: PRO_PLAN.priceCents, paymentMode: secretKey ? 'stripe' : 'test' } })
    if (!secretKey) {
      await activateProPass(pass.id)
      await notifyProPurchased(pass.id)
      return NextResponse.json({ activated: true, testMode: true })
    }
    try {
      const session = await new Stripe(secretKey).checkout.sessions.create({
        mode: 'payment',
        customer_email: me.email || undefined,
        line_items: [{ quantity: 1, price_data: { currency: 'aud', unit_amount: PRO_PLAN.priceCents, product_data: { name: `${PRO_PLAN.name} — ${PRO_PLAN.days} days` } } }],
        metadata: { proPassId: pass.id, userId: me.id },
        success_url: `${origin}/promoter?pro=1`,
        cancel_url: `${origin}/promoter?cancelled=1`,
      })
      await prisma.proPass.update({ where: { id: pass.id }, data: { stripeSessionId: session.id } })
      return NextResponse.json({ url: session.url })
    } catch (e: any) {
      console.error('Stripe Pro checkout error:', e?.message)
      await prisma.proPass.update({ where: { id: pass.id }, data: { status: 'CANCELLED' } })
      return NextResponse.json({ error: 'Payment could not be started. Try again.' }, { status: 502 })
    }
  }

  const { eventId, tier } = body ?? {}
  const days = isDuration(Number(body?.days)) ? (Number(body.days) as 7 | 14 | 30) : 30
  const addons: Addon[] = Array.isArray(body?.addons) ? [...new Set<Addon>(body.addons.filter(isAddon))] : []
  if (!isTier(tier)) return NextResponse.json({ error: 'Choose a package' }, { status: 400 })
  const event = typeof eventId === 'string' ? await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, title: true, promoterId: true, venueId: true } }) : null
  if (!event) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
  const venueId = typeof body?.venueId === 'string' ? body.venueId : ''
  let venueReturn = ''
  if (event.promoterId !== me.id && me.role !== 'ADMIN') {
    if (tier !== 'BRONZE' || !venueId || event.venueId !== venueId) {
      return NextResponse.json({ error: 'Add this event to your dashboard first' }, { status: 403 })
    }
    const access = await canManageVenue(me.id, venueId)
    if (!access.allowed || !venueRoleAllows(access.role, 'configureAds')) {
      return NextResponse.json({ error: 'Only the venue owner can buy a Spotlight.' }, { status: 403 })
    }
    venueReturn = venueId
  }

  const user = await prisma.user.findUnique({ where: { id: me.id }, select: { proUntil: true } })
  const q = quote(tier, days, addons, isProActive(user?.proUntil))
  const orderId = crypto.randomUUID()
  const paymentMode = secretKey ? 'stripe' : 'test'
  // Duplicate block (test mode only): a product already held ACTIVE for
  // this promoter + event sits in the dashboard until it is paid for, and
  // a second activation of it would mint an overlapping duplicate — so
  // refuse the whole order here and create nothing. Every quote line is
  // checked, add-ons included. Paid checkout is untouched: a paid
  // duplicate is an extension (activation stacks it).
  // This check runs BEFORE the recency guard below on purpose (Ruthless
  // Audit v9 H1): a repeat attempt inside the recency window against a
  // campaign that is already held must be refused with this block's
  // truthful message, not the recency guard's "just purchased" line —
  // nothing was purchased, and refreshing cannot change the answer. The
  // recency guard still fires for a genuine same-checkout double-submit:
  // its rows are PENDING (a checkout still in flight) or just-paid, never
  // an ACTIVE held test campaign, so they fall through this check to it.
  if (paymentMode === 'test') {
    for (const line of q.lines) {
      const held = await prisma.promotion.findFirst({
        where: { promoterId: me.id, eventId: event.id, tier: line.key, status: 'ACTIVE', paymentMode: 'test', endsAt: { gt: new Date() } },
        select: { id: true },
      })
      if (held) {
        return NextResponse.json({
          error: isTier(line.key)
            ? `That ${productName(line.key)} campaign is already in your dashboard for this event — it goes public when you pay. It has not been added again.`
            : `The ${productName(line.key)} add-on is already in your dashboard for this event — it goes public when you pay. It has not been added again.`,
        }, { status: 409 })
      }
    }
  }
  // Recency guard (90 seconds): refuses a genuine same-checkout
  // double-submit — a PENDING row from a checkout still in flight, or a
  // row just paid for. An ACTIVE held test campaign never reaches here:
  // the duplicate block above has already refused it with the truthful
  // message, at any attempt age.
  const recentOrder = await prisma.promotion.findFirst({
    where: { promoterId: me.id, eventId: event.id, tier, createdAt: { gt: new Date(Date.now() - 90_000) }, status: { in: ['PENDING', 'ACTIVE'] } },
    select: { id: true },
  })
  if (recentOrder) return NextResponse.json({ error: 'That campaign was just purchased. Refresh before buying it again.' }, { status: 409 })
  await prisma.promotion.createMany({
    data: q.lines.map((l) => ({ eventId: event.id, promoterId: me.id, tier: l.key, days, orderId, amountCents: l.cents, currency: 'aud', paymentMode })),
  })

  // No Stripe keys yet: activate immediately in test mode (no money is taken)
  if (!secretKey) {
    const { changed, duplicates } = await activateOrder(orderId)
    if (duplicates.includes(tier)) {
      // Race backstop: the tier line was duplicate-blocked inside
      // activation (a concurrent first activation the pre-check could not
      // see). Refuse the whole order — cancel its remaining rows, send no
      // purchase email, and answer with the pre-check's truth.
      await prisma.promotion.updateMany({ where: { orderId }, data: { status: 'CANCELLED' } })
      return NextResponse.json({ error: `That ${productName(tier)} campaign is already in your dashboard for this event — it goes public when you pay. It has not been added again.` }, { status: 409 })
    }
    // A duplicate-blocked add-on line alone does not refuse the order: its
    // row is already CANCELLED by activation and the add-on from the
    // earlier order remains ACTIVE.
    if (changed.length) await notifyPromotionPurchased(changed[0], orderId)
    return NextResponse.json({ activated: true, testMode: true })
  }

  try {
    const session = await new Stripe(secretKey).checkout.sessions.create({
      mode: 'payment',
      customer_email: me.email || undefined,
      line_items: q.lines.map((l) => ({
        quantity: 1,
        price_data: { currency: 'aud', unit_amount: l.cents, product_data: { name: `${l.name} — ${days} days`, description: event.title.slice(0, 200) } },
      })),
      metadata: { orderId, eventId: event.id, tier, userId: me.id },
      success_url: venueReturn ? `${origin}/venue/${venueReturn}?paid=1&session_id={CHECKOUT_SESSION_ID}` : `${origin}/promoter?paid=1&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: venueReturn ? `${origin}/venue/${venueReturn}?cancelled=1` : `${origin}/promoter?cancelled=1`,
    })
    // stripeSessionId is unique, so store it on the package line only
    const main = await prisma.promotion.findFirst({ where: { orderId, tier }, select: { id: true } })
    if (main) await prisma.promotion.update({ where: { id: main.id }, data: { stripeSessionId: session.id } })
    return NextResponse.json({ url: session.url })
  } catch (e: any) {
    console.error('Stripe checkout error:', e?.message)
    await prisma.promotion.updateMany({ where: { orderId }, data: { status: 'CANCELLED' } })
    return NextResponse.json({ error: 'Payment could not be started. Try again.' }, { status: 502 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
