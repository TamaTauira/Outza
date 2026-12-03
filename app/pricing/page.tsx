import type { Metadata } from 'next'
import Link from 'next/link'
import { Check } from 'lucide-react'
import { auth } from '@/auth'
import { PromoterSalesHeader } from '@/components/promoter-sales-header'
import { BOOSTS, ORGANISER_PLANS } from '@/lib/sponsorship'
import { ADDONS, DURATIONS, LOCAL_AD, PRO_PLAN, TIERS, formatAud } from '@/lib/tiers'
import { DIGITAL_SERVICE_LINE } from '@/lib/digital-service'
import { PAYMENTS_LINE, cardPaymentsLive } from '@/lib/payments-mode'
import { pageMeta } from '@/lib/page-meta'

export const metadata: Metadata = pageMeta({
  title: 'Pricing',
  description:
    'What VibePeep promotion costs. Every promotion product, at the same prices as Pro & billing.',
  path: '/pricing',
})

// Display names for the stored PACKAGE_SLUG values (see lib/packages.ts).
// The legacy slug names were retired with the tiers: SILVER buys Boost,
// BRONZE buys Spotlight, GOLD buys Headliner.
const PACKAGE_SLUG: Record<string, string> = {
  SILVER: 'boost',
  BRONZE: 'spotlight',
  GOLD: 'headliner',
}

// CTA labels are the verb form of each tier's name ("Headline this event"
// for the Headliner tier); the card heading keeps the tier name itself.
const TIER_CTA: Record<string, string> = {
  SILVER: 'Boost this event',
  BRONZE: 'Spotlight this event',
  GOLD: 'Headline this event',
}

// The Featured row is a ladder: Headliner sits on top, Spotlight above
// Boost, Boost in the event's city. Cards, the ladder strip and the
// compare table all read in this order, top rung first.
const LADDER: Record<string, { rung: string; strip: string }> = {
  GOLD: { rung: 'FEATURED ROW · RUNG 1 OF 3 — TOP', strip: 'TOP OF THE FEATURED ROW' },
  BRONZE: { rung: 'FEATURED ROW · RUNG 2 OF 3', strip: 'FEATURED ROW · ABOVE BOOST' },
  SILVER: { rung: 'FEATURED ROW · RUNG 3 OF 3', strip: 'FEATURED ROW IN YOUR CITY' },
}
const ladderTiers = [...TIERS].sort(
  (a, b) => Object.keys(LADDER).indexOf(a.key) - Object.keys(LADDER).indexOf(b.key),
)

// One plan list for the monthly group: the Free tier first, then the same
// ORGANISER_PLANS the billing screen (Pro & billing) and /promoters render.
const PLANS = [
  {
    key: 'FREE',
    name: 'Free',
    monthlyCents: 0,
    features: ['List events for free', 'Buy a one-off boost when you want the extra eyes'],
  },
  ...ORGANISER_PLANS,
]

function tierHref(promoter: boolean, key: string, headlineDays: number) {
  const slug = PACKAGE_SLUG[key]
  const pack = `package=${slug}&duration=${headlineDays}`
  // A signed-in promoter goes straight to the in-dashboard promote flow —
  // no second sign-in. Anyone else signs up first and lands in the same
  // promote flow with the same package preselected.
  return promoter
    ? `/promoter?tab=promote&${pack}`
    : `/signup?role=promoter&next=${encodeURIComponent(`/promoter?tab=promote&${pack}`)}`
}

export default async function PricingPage() {
  const session = await auth()
  const promoter = Boolean(session?.user?.promoter)
  const cardsLive = cardPaymentsLive()
  const claimHref = promoter
    ? '/promoter?tab=promote'
    : `/signup?role=promoter&next=${encodeURIComponent('/promoter?tab=promote')}`
  const claimLabel = 'List an event'

  return (
    <div className="min-h-dvh bg-background text-foreground">
      <PromoterSalesHeader session={session} accountHref={claimHref} accountLabel="List an event" />
      <main className="vp-wrap vp-page-top px-4 pb-28 sm:px-6">
        <h1 className="font-display text-3xl font-bold">What promotion costs</h1>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          Listing is free, forever. This page is the whole commercial story: the campaigns, the
          passes, the one-off extras and the monthly organiser plans, at the same prices as Pro
          &amp; billing in the promoter dashboard. Monthly organiser plans are further down — a
          subscription, not a one-off campaign.
        </p>
        {!cardsLive && (
          <p className="mt-3 max-w-2xl text-sm font-medium text-foreground">{PAYMENTS_LINE}</p>
        )}

        {/* Group 1 — one-off campaigns, top rung first. */}
        <h2 className="mt-10 font-display text-2xl font-bold">Promote one event</h2>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          One-off campaigns · one payment per event · every placement labelled Sponsored. The
          Featured row is a ladder — each rung sits above the one below it.
        </p>
        <div className="mt-6 space-y-3">
          {ladderTiers.map((tier) => (
            <div
              key={tier.key}
              className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-card px-5 py-4"
            >
              <span className="font-display text-lg font-bold">{tier.name}</span>
              <span className="text-right text-xs font-bold uppercase tracking-wider text-muted-foreground">
                {LADDER[tier.key].strip}
              </span>
            </div>
          ))}
        </div>
        <div className="mt-8 grid gap-6 md:grid-cols-3">
          {ladderTiers.map((tier) => (
            <article
              key={tier.key}
              className={`relative flex flex-col rounded-3xl border bg-card p-6 shadow-sm ${
                tier.highlight ? 'border-primary ring-2 ring-primary/60' : 'border-border'
              }`}
            >
              {tier.badge && (
                <span className="absolute -top-3 left-6 rounded-full bg-primary px-3 py-1 text-xs font-bold text-primary-foreground">
                  {tier.badge}
                </span>
              )}
              <span className="mb-4 flex justify-center rounded-full border border-border px-3 py-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                {LADDER[tier.key].rung}
              </span>
              <span
                aria-hidden
                className="h-1.5 w-10 rounded-full"
                style={{ backgroundColor: tier.colour }}
              />
              <h3 className="mt-4 font-display text-xl font-bold">{tier.name}</h3>
              <p className="mt-1 text-sm text-muted-foreground">{tier.blurb}</p>
              <p className="mt-4 text-4xl font-bold tabular-nums">
                {formatAud(tier.prices[tier.headlineDays])}
                <span className="text-sm font-normal text-muted-foreground">
                  {' '}
                  / {tier.headlineDays} days
                </span>
              </p>
              <ul className="mt-5 flex-1 space-y-2 text-sm">
                {tier.features.map((feature) => (
                  <li key={feature} className="flex gap-2">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
              <Link
                href={tierHref(promoter, tier.key, tier.headlineDays)}
                className="mt-6 inline-flex min-h-11 items-center justify-center rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
              >
                {TIER_CTA[tier.key]}
              </Link>
            </article>
          ))}
        </div>
        <p className="mt-4 max-w-2xl text-sm text-muted-foreground">{DIGITAL_SERVICE_LINE}</p>

        <h2 className="mt-12 font-display text-2xl font-bold">Compare campaign lengths</h2>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          Longer campaigns cost less per day. Pick a length when you start — you can see the
          saving before you pay.
        </p>
        {/* Mobile: one card per campaign — the table below is desktop-only. */}
        <div className="mt-6 space-y-4 md:hidden">
          {ladderTiers.map((tier) => (
            <article key={tier.key} className="rounded-2xl border border-border bg-card p-4">
              <h3 className="font-display text-base font-bold">
                {tier.name} · {tier.perWeek}
              </h3>
              <dl className="mt-3 space-y-2 text-sm">
                {DURATIONS.map((days) => (
                  <div key={days} className="flex items-baseline justify-between gap-3">
                    <dt className="text-muted-foreground">{days} days</dt>
                    <dd className="font-semibold tabular-nums">
                      {formatAud(tier.prices[days])}
                      {days !== tier.headlineDays && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          {formatAud(Math.round(tier.prices[days] / days))} / day
                        </span>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </article>
          ))}
        </div>
        <div className="mt-6 hidden overflow-x-auto md:block">
          <table className="w-full min-w-[640px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th scope="col" className="py-3 pr-4 font-medium">
                  Campaign
                </th>
                {DURATIONS.map((days) => (
                  <th key={days} scope="col" className="py-3 pr-4 font-medium">
                    {days} days
                  </th>
                ))}
                <th scope="col" className="py-3 font-medium">
                  Where it shows
                </th>
              </tr>
            </thead>
            <tbody>
              {ladderTiers.map((tier) => (
                <tr key={tier.key} className="border-b border-border align-top">
                  <th scope="row" className="py-3 pr-4 font-semibold">
                    {tier.name}
                    <span className="block text-xs font-normal text-muted-foreground">
                      {tier.perWeek}
                    </span>
                  </th>
                  {DURATIONS.map((days) => (
                    <td key={days} className="py-3 pr-4 tabular-nums">
                      {formatAud(tier.prices[days])}
                      {days !== tier.headlineDays && (
                        <span className="block text-xs text-muted-foreground">
                          {formatAud(Math.round(tier.prices[days] / days))} / day
                        </span>
                      )}
                    </td>
                  ))}
                  <td className="max-w-56 py-3 text-muted-foreground">{tier.where}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Group 2 — the passes, for when the event is close. */}
        <h2 className="mt-12 font-display text-2xl font-bold">Passes — when it&rsquo;s last minute</h2>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          One-off · a Sponsored card in Coming up next for that city. They do not replace the
          Featured row.
        </p>
        <div className="mt-6 grid gap-6 md:grid-cols-2">
          {Object.values(BOOSTS).map((boost) => (
            <article
              key={boost.key}
              className="rounded-3xl border border-border bg-card p-6 shadow-sm"
            >
              <h3 className="font-display text-xl font-bold">{boost.name}</h3>
              <p className="mt-3 text-3xl font-bold tabular-nums">
                {formatAud(boost.priceCents)}
                <span className="text-sm font-normal text-muted-foreground">
                  {' '}
                  · up to {boost.maxMinutes / 60} hours
                </span>
              </p>
              <p className="mt-3 text-sm text-muted-foreground">
                Coming up next in the event&rsquo;s city, labelled Sponsored, until the end you
                pick or the impression cap.
              </p>
            </article>
          ))}
        </div>

        {/* Group 3 — one-off extras for a single event. */}
        <h2 className="mt-12 font-display text-2xl font-bold">Extras for one event</h2>
        <div className="mt-6 grid gap-6 md:grid-cols-2">
          <article className="rounded-3xl border border-border bg-card p-6 shadow-sm">
            <h3 className="font-display text-xl font-bold">{PRO_PLAN.name}</h3>
            <p className="mt-3 text-3xl font-bold tabular-nums">
              {formatAud(PRO_PLAN.priceCents)}
              <span className="text-sm font-normal text-muted-foreground">
                {' '}
                / {PRO_PLAN.days} days
              </span>
            </p>
            <p className="mt-3 text-sm text-muted-foreground">
              {PRO_PLAN.discountPercent}% off campaigns bought while it is active. Ending it
              yourself does not automatically refund days already used. The refund policy still
              applies.
            </p>
          </article>
          <article className="rounded-3xl border border-border bg-card p-6 shadow-sm">
            <h3 className="font-display text-xl font-bold">Local recommendation</h3>
            <p className="mt-2 text-sm text-muted-foreground">
              The &ldquo;Recommended&rdquo; pick beneath an event — the same product sold as Local
              ads, under this one name.
            </p>
            <p className="mt-3 text-3xl font-bold tabular-nums">{formatAud(LOCAL_AD.priceCents)}</p>
            <p className="mt-3 text-sm text-muted-foreground">
              Runs until the event ends. One per event. Cancelling it yourself takes it off the
              page and does not automatically refund a spot that ran. See the refund policy.
            </p>
          </article>
        </div>
        <p className="mt-6 max-w-2xl text-muted-foreground">
          Placements are labelled Sponsored. Headliner stays in the event&rsquo;s city. Front-row
          placement is the add-on that can show in every city. GST is included in every price
          above.
        </p>

        {/* Group 4 — the monthly subscriptions, Free tier included. */}
        <h2 className="mt-12 font-display text-2xl font-bold">Monthly organiser plans</h2>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          For organisers with something on all the time. These are the same plans, at the same
          prices, as Pro &amp; billing in the promoter dashboard. They are separate from Promoter
          Pro above: that is a one-off {PRO_PLAN.days} days pass, not a subscription.
        </p>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          Every plan starts with a 30-day free trial — the paid service begins when the trial
          ends.
        </p>
        <div className="mt-6 grid gap-6 md:grid-cols-2 xl:grid-cols-4">
          {PLANS.map((plan) => (
            <article
              key={plan.key}
              className="flex flex-col rounded-3xl border border-border bg-card p-6 shadow-sm"
            >
              {plan.monthlyCents > 0 && (
                <span className="mb-4 flex rounded-full bg-primary px-3 py-1 text-xs font-bold uppercase tracking-wider text-primary-foreground">
                  Subscription
                </span>
              )}
              <h3 className="font-display text-xl font-bold">{plan.name}</h3>
              <p className="mt-3 text-4xl font-bold tabular-nums">
                {formatAud(plan.monthlyCents)}
                {plan.monthlyCents > 0 && (
                  <span className="text-sm font-normal text-muted-foreground"> / month</span>
                )}
              </p>
              {plan.monthlyCents === 0 ? (
                <p className="mt-1 text-sm text-muted-foreground">No monthly fee</p>
              ) : (
                cardsLive && (
                  <p className="mt-1 text-sm text-muted-foreground">First 30 days free</p>
                )
              )}
              <ul className="mt-5 flex-1 space-y-2 text-sm">
                {plan.features.map((feature) => (
                  <li key={feature} className="flex gap-2">
                    <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
        <p className="mt-4 max-w-2xl text-sm text-muted-foreground">
          Plans are started, switched and cancelled from Pro &amp; billing in the promoter
          dashboard. The Free plan is where every organiser starts — no card, no trial clock.
        </p>

        <p className="mt-10 max-w-2xl text-sm text-muted-foreground">
          Every campaign, pass and add-on above is a promotion product — none of them changes
          your free listing. See the{' '}
          <Link href="/promoters" className="font-medium text-foreground underline underline-offset-4">
            promoter packages and add-ons
          </Link>
          , the{' '}
          <Link
            href="/promoter-terms"
            className="font-medium text-foreground underline underline-offset-4"
          >
            Promoter &amp; Advertising Terms
          </Link>{' '}
          and{' '}
          <Link href="/refunds" className="font-medium text-foreground underline underline-offset-4">
            Refunds
          </Link>
          .
        </p>
      </main>
      <div className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 backdrop-blur">
        <div className="vp-wrap flex items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <p className="text-sm font-medium">List for free — pay only when you promote.</p>
          <Link
            href={claimHref}
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-full bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground"
          >
            {claimLabel}
          </Link>
        </div>
      </div>
    </div>
  )
}
