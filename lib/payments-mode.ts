/**
 * One payments state.
 * Stripe is deferred: no secret key means checkout is closed. One-off campaigns, Promoter Pro
 * and local recommendations activate without a charge and are stored as unpaid invoices.
 * Monthly plans and short boosts need a card, so they stay quote-only until a key exists.
 */
export type PaymentsMode = 'live' | 'test'

export function paymentsMode(env: Record<string, string | undefined> = process.env): PaymentsMode {
  return env.STRIPE_SECRET_KEY?.trim() ? 'live' : 'test'
}

export function cardPaymentsLive(env: Record<string, string | undefined> = process.env): boolean {
  return paymentsMode(env) === 'live'
}

/** Unpaid activation. True while checkout is closed, never when a Stripe key is set. */
export function unpaidTestCheckoutAllowed(env: Record<string, string | undefined> = process.env): boolean {
  return paymentsMode(env) === 'test'
}

/**
 * The one payments line for promoter surfaces (owner decision D3, 2026-12-02).
 * It appears exactly once per promoter surface while checkout is closed, in
 * place of every other payments-status message. Verbatim — do not reword.
 */
export const PAYMENTS_LINE = "Checkout isn't open yet — we're finishing our payments setup, so nothing is charged today."

export const PAYMENTS_COPY = {
  testBanner:
    PAYMENTS_LINE +
    ' Boost, Spotlight, Headliner, Promoter Pro and local recommendations still save to your dashboard straight away — campaigns and recommendations stay off the public site until you pay. Monthly plans and short boosts need card payments, which are not switched on yet.',
  plansOffTitle: 'Monthly plans need card payments',
  plansOffBody: 'Card payments are not switched on, so a plan can’t be started here. Request a quote. Nothing is charged.',
  boostsOffTitle: 'Short boosts need card payments',
  boostsOffBody: 'Card payments are not switched on. A quote does not charge a card and does not put the boost live.',
  campaignActivated: 'Campaign is in your dashboard — it goes public when you pay, and no card was charged.',
  proActivated: 'Promoter Pro is on — no card was charged.',
  localActivated: 'Your recommendation is in your dashboard — it goes public when you pay, and no card was charged.',
} as const

export function campaignConfirmLabel(total: string, live: boolean): string {
  return live ? `Confirm ${total} and pay` : `Activate ${total} (no charge)`
}
