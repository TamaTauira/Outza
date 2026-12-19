import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { claimStripeEvent, releaseStripeEvent, type StripeEventClaimStore } from './stripe-webhook'

// F-09 (Job 10 / B-3): the Stripe webhook had no event-id dedupe — replay
// safety rested on the activation functions' status-transition guards,
// never exercised. These tests pin the Resend-pattern dedupe the route
// now uses: claim first, P2002 = duplicate (200, handlers not re-run),
// handler failure releases the claim and answers 500 so a redelivery
// processes, and no dedupe write happens before signature verification.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

type Row = { id: string; type: string }

/** An in-memory stand-in for prisma.stripeWebhookEvent with real PK semantics. */
function fakeStore() {
  const rows = new Map<string, Row>()
  const store: StripeEventClaimStore = {
    async create({ data }) {
      if (rows.has(data.id)) {
        const err = new Error('Unique constraint failed on the fields: (`id`)') as Error & { code?: string }
        err.code = 'P2002'
        throw err
      }
      rows.set(data.id, { ...data })
      return data
    },
    async delete({ where }) {
      if (!rows.delete(where.id)) {
        const err = new Error('Record to delete does not exist.') as Error & { code?: string }
        err.code = 'P2025'
        throw err
      }
      return {}
    },
  }
  return { store, rows }
}

const EVENT = { id: 'evt_1abc', type: 'checkout.session.completed' }

/**
 * The route's flow, reduced to its dedupe-relevant skeleton: claim,
 * run the handler only on a fresh claim, release + 500 on failure.
 * The wiring test below pins the real route to this order.
 */
async function deliver(store: StripeEventClaimStore, handler: () => Promise<void>) {
  let claim: Awaited<ReturnType<typeof claimStripeEvent>>
  try {
    claim = await claimStripeEvent(store, EVENT)
  } catch {
    return { status: 500 }
  }
  if (claim === 'duplicate') return { status: 200, duplicate: true }
  try {
    await handler()
  } catch {
    await releaseStripeEvent(store, EVENT.id)
    return { status: 500 }
  }
  return { status: 200 }
}

test('first delivery processes and records the event', async () => {
  const { store, rows } = fakeStore()
  let activations = 0
  const res = await deliver(store, async () => { activations++ })
  assert.equal(res.status, 200)
  assert.equal(activations, 1)
  assert.deepEqual(rows.get(EVENT.id), { id: EVENT.id, type: EVENT.type })
})

test('duplicate delivery returns 200 and does NOT re-run handlers', async () => {
  const { store } = fakeStore()
  let activations = 0
  const handler = async () => { activations++ }
  assert.equal((await deliver(store, handler)).status, 200)
  const dup = await deliver(store, handler)
  assert.equal(dup.status, 200)
  assert.equal(dup.duplicate, true)
  assert.equal(activations, 1)
})

test('a P2002 on the claim is a duplicate, never an error', async () => {
  const { store } = fakeStore()
  assert.equal(await claimStripeEvent(store, EVENT), 'claimed')
  assert.equal(await claimStripeEvent(store, EVENT), 'duplicate')
})

test('handler failure releases the dedupe row, returns 500, and a redelivery processes', async () => {
  const { store, rows } = fakeStore()
  let attempts = 0
  const flaky = async () => { attempts++; if (attempts === 1) throw new Error('db down') }
  const first = await deliver(store, flaky)
  assert.equal(first.status, 500)
  assert.equal(rows.has(EVENT.id), false)
  const second = await deliver(store, flaky)
  assert.equal(second.status, 200)
  assert.equal(attempts, 2)
  assert.equal(rows.has(EVENT.id), true)
})

test('a non-P2002 claim error propagates and nothing is processed', async () => {
  // e.g. the StripeWebhookEvent table missing at launch: fail closed.
  const broken: StripeEventClaimStore = {
    async create() { throw new Error('The table `public.StripeWebhookEvent` does not exist') },
    async delete() { return {} },
  }
  let activations = 0
  const res = await deliver(broken, async () => { activations++ })
  assert.equal(res.status, 500)
  assert.equal(activations, 0)
  await assert.rejects(claimStripeEvent(broken, EVENT), /does not exist/)
})

test('release is best-effort: a missing row does not throw', async () => {
  const { store } = fakeStore()
  await releaseStripeEvent(store, 'evt_never_claimed')
})

test('route wiring: claim sits after config + signature checks, before the handlers', () => {
  const route = read('../app/api/webhooks/stripe/route.ts')
  const unconfigured = route.indexOf('Stripe not configured')
  const construct = route.indexOf('constructEvent(body, sig, whSecret)')
  const badSig = route.indexOf('Invalid signature')
  const claim = route.indexOf('claimStripeEvent(prisma.stripeWebhookEvent, event)')
  const duplicate = route.indexOf("claim === 'duplicate'")
  const handler = route.indexOf('handleSponsorshipStripeEvent(event)')
  const activateOrder = route.indexOf('activateOrder(orderId)')
  const activatePromotion = route.indexOf('activatePromotion(promotionId)')
  const activateProPass = route.indexOf('activateProPass(proPassId)')
  const activateLocalAd = route.indexOf('activateLocalAd(localAdId)')
  const expiredBranch = route.indexOf("'checkout.session.expired'")
  const expiredUpdate = route.indexOf('updateMany', expiredBranch)
  const handlerTry = route.indexOf('try {', duplicate)
  const release = route.indexOf('releaseStripeEvent(prisma.stripeWebhookEvent, event.id)')
  const handlerError = route.indexOf("console.error('Stripe webhook handling error:'")
  for (const idx of [unconfigured, construct, badSig, claim, duplicate, handler, activateOrder, activatePromotion, activateProPass, activateLocalAd, expiredBranch, expiredUpdate, handlerTry, release]) {
    assert.notEqual(idx, -1)
  }
  // Unconfigured and bad-signature requests write NO dedupe row: both
  // 400 paths return before the claim is reached.
  assert.ok(unconfigured < claim)
  assert.ok(construct < claim)
  assert.ok(badSig < claim)
  // Duplicates short-circuit before any handler runs.
  assert.ok(claim < duplicate && duplicate < handler)
  // The duplicate short-circuit return sits before the handler try
  // block, so a duplicate delivery never enters handler code at all.
  assert.ok(duplicate < handlerTry && handlerTry < activateOrder)
  assert.ok(duplicate < activateOrder && duplicate < activatePromotion && duplicate < activateProPass && duplicate < activateLocalAd && duplicate < expiredUpdate)
  // The claim precedes EVERY handler entry point in the route, not
  // just the sponsorship handler: the checkout.session.completed
  // activation handlers and the expired branch's first updateMany.
  // Moving the claim to just before handleSponsorshipStripeEvent
  // would put it after all of these and fail these assertions.
  assert.ok(claim < activateOrder)
  assert.ok(claim < activatePromotion)
  assert.ok(claim < activateProPass)
  assert.ok(claim < activateLocalAd)
  assert.ok(claim < expiredBranch)
  assert.ok(claim < expiredUpdate)
  // The release sits inside the handler catch, after the error log and
  // before the block's 500 return.
  assert.ok(handler < handlerError && handlerError < release)
  assert.match(route, /received: true, duplicate: true/)
})

test('schema and SQL agree on the StripeWebhookEvent table', () => {
  const schema = read('../prisma/schema.prisma')
  const model = schema.match(/model StripeWebhookEvent \{[^}]*\}/)?.[0] ?? ''
  assert.match(model, /id\s+String\s+@id/)
  assert.match(model, /type\s+String/)
  assert.match(model, /createdAt\s+DateTime\s+@default\(now\(\)\)/)
  const sql = read('../prisma/sql/20261219_stripe_webhook_event.sql')
  assert.match(sql, /CREATE TABLE IF NOT EXISTS "StripeWebhookEvent"/)
  assert.match(sql, /"id" TEXT NOT NULL/)
  assert.match(sql, /"type" TEXT NOT NULL/)
  assert.match(sql, /"createdAt" TIMESTAMP\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/)
  assert.match(sql, /CONSTRAINT "StripeWebhookEvent_pkey" PRIMARY KEY \("id"\)/)
  // The launch gate is written down where the next operator will see it.
  assert.match(sql, /BEFORE any Stripe keys are set/)
  const route = read('../app/api/webhooks/stripe/route.ts')
  assert.match(route, /LAUNCH GATE: prisma\/sql\/20261219_stripe_webhook_event\.sql/)
})
