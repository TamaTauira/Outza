import { cardPaymentsLive } from './payments-mode'

/**
 * Shared line for pages that sell a placement, pass or plan.
 *
 * The trial sentence is payments-mode gated (Promoter Viability B1 fix
 * round). While card payments are off, monthly plans are not on sale and
 * no plan can be confirmed, so the line must not claim a trial starts on
 * confirm — in that mode the trial sentence is omitted entirely. When
 * card payments are live the trial is still not universal: it is one per
 * account (trialAlreadyUsed in lib/sponsorship-billing.ts) and its length
 * is configurable (trialPeriodDays in lib/account-trust.ts, 1–90 days,
 * default 30), so the live wording is conditional — eligibility-gated,
 * with the length shown before the buyer confirms (the trialConsentCopy
 * copy in the plan confirm flow). DIGITAL_SERVICE_LINE is this line for
 * the current mode; render sites use it unchanged, and the pins in
 * lib/payments-mode.test.ts assert on these values, not on page sources.
 */
const DIGITAL_SERVICE_BASE =
  'These are digital services, delivered online. Nothing is shipped. A campaign, boost, Promoter Pro pass or local ad starts when payment is confirmed.'

export function digitalServiceLine(cardsLive: boolean): string {
  if (!cardsLive) return DIGITAL_SERVICE_BASE
  return (
    DIGITAL_SERVICE_BASE +
    ' If your account is eligible for a monthly plan trial, its length is shown before you confirm; the paid service starts when that trial ends, unless you cancel first.'
  )
}

export const DIGITAL_SERVICE_LINE = digitalServiceLine(cardPaymentsLive())
