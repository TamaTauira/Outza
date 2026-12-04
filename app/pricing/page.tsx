import type { Metadata } from 'next'
import Link from 'next/link'
import { Check } from 'lucide-react'
import { auth } from '@/auth'
import { PromoterSalesHeader } from '@/components/promoter-sales-header'
import { BOOSTS, ORGANISER_PLANS } from '@/lib/sponsorship'
import { ADDONS, DURATIONS, LOCAL_AD, PRO_PLAN, TIERS, formatAud, tierAltDays } from '@/lib/tiers'
import { DIGITAL_SERVICE_LINE } from '@/lib/digital-service'
import { PAYMENTS_COPY, PAYMENTS_LINE, cardPaymentsLive } from '@/lib/payments-mode'
import { pageMeta } from '@/lib/page-meta'
import { supplySnapshot } from '@/app/promoters/supply'
import { audienceProofLine } from '@/lib/promoter-rules'
import { sampleSponsoredBlockHtml } from '@/lib/newsletter/sponsored-preview'

export const metadata: Metadata = pageMeta({
  title: 'Pricing',
  path: '/pricing',
  description: 'Boost, Spotlight, Headliner, Promoter Pro and monthly organiser plans. Prices in AUD, GST included. Listing an event stays free.',
})

export default async function PricingPage() {
  const cardsLive = cardPaymentsLive()
  const audienceLine = audienceProofLine((await supplySnapshot())?.audience)
  const session = await auth()
  const role = (session?.user as { role?: string } | undefined)?.role
  const isPromoter = role === 'PROMOTER' || role === 'ADMIN'
  const signedIn = !!session?.user
  const claimHref = isPromoter || signedIn ? '/promoter' : '/signup?role=promoter'

  const PACKAGE_SLUG: Record<string, string> = { SILVER: 'boost', BRONZE: 'spotlight', GOLD: 'headliner' }

  // CTA labels name the action the card starts (audit v2), never "See".
  const TIER_CTA: Record<string, string> = { SILVER: 'Boost this event', BRONZE: 'Spotlight this event', GOLD: 'Headline this event' }

  // The Featured row order (P8, restated as outcomes in audit v3 B04):
  // Headliner on top, Spotlight above Boost, Boost in the event's city.
  // The first-viewport price rows, the cards and the compare table all
  // read in this order, top placement first. Copy names what the buyer
  // gets and where it appears — never the mechanics behind the order.
  const ROW_OUTCOME: Record<string, string> = { GOLD: "Top of your city's Featured row", BRONZE: 'Featured row, above Boost', SILVER: 'Featured row in your city' }
  // Extra campaign lengths named in each first-viewport price row, after
  // the headline length, come from tierAltDays in lib/tiers (the billing
  // config): every length the config prices, so no tier's ladder can omit
  // a price — a page-local list named none for Headliner (audit v6 N1).
  // Every price renders from TIERS, never from a hard-coded figure.
  const orderedTiers = [...TIERS].sort((a, b) => ['GOLD', 'BRONZE', 'SILVER'].indexOf(a.key) - ['GOLD', 'BRONZE', 'SILVER'].indexOf(b.key))

  // One plan list for the monthly group: the standing Free tier first,
  // then ORGANISER_PLANS — the same list Pro & billing renders.
  const PLANS = [
    { id: 'FREE', name: 'Free', monthlyCents: 0, features: ['List events for free', 'Buy a one-off boost when you want the extra eyes'] },
    ...ORGANISER_PLANS,
  ]

  // A priced card's CTA starts that package's flow, at the same destinations
  // the promoters page's package cards use: a promoter lands in the dashboard
  // Promote tab with the package and the card's displayed length preselected;
  // anyone else goes through promoter sign-up carrying that destination in
  // `next`, so the choice survives joining.
  const tierHref = (t: (typeof TIERS)[number]) => {
    const slug = PACKAGE_SLUG[t.key] ?? 'boost'
    const dest = `/promoter?tab=promote&package=${slug}&duration=${t.headlineDays}`
    return isPromoter || signedIn ? dest : `/signup?role=promoter&package=${slug}&duration=${t.headlineDays}&next=${encodeURIComponent(dest)}`
  }
  return (
    <div className="min-h-screen bg-background">
      <PromoterSalesHeader accountHref={claimHref} />
      <main className="vp-wrap vp-page-top px-4 pb-16 sm:px-6">
        <h1 className="font-display text-h1-marketing">What promotion costs</h1>
        {!cardsLive && <p className="mt-3 max-w-2xl text-sm font-medium">{PAYMENTS_LINE}</p>}
        <div className="mt-5 space-y-2">
          {orderedTiers.map((t) => {
            const altDays = tierAltDays(t)
            return (
              <div key={t.key} className="rounded-2xl border border-border bg-card px-4 py-3">
                <p className="text-base leading-snug"><span className="font-display font-bold">{t.name}</span> — {formatAud(t.prices[t.headlineDays])} / {t.headlineDays} days{altDays.length > 0 && <> (also {altDays.map((d) => `${formatAud(t.prices[d])} / ${d} days`).join(', ')})</>} · {ROW_OUTCOME[t.key]}</p>
              </div>
            )
          })}
          <div className="rounded-2xl border border-border bg-card px-4 py-3">
            <p className="text-base leading-snug"><span className="font-display font-bold">{PRO_PLAN.name}</span> — {formatAud(PRO_PLAN.priceCents)} / {PRO_PLAN.days} days · {PRO_PLAN.discountPct}% off campaigns, add-ons and short boosts while it is active</p>
          </div>
        </div>
        <p className="mt-5 max-w-2xl text-muted-foreground">All prices are AUD and include GST. Listing an event is free. Campaigns are a one-off payment for that event, at the same prices on the promoter page and in checkout. Monthly organiser plans are further down — a subscription, not a one-off campaign.</p>
        {audienceLine && <p className="mt-3 max-w-2xl text-muted-foreground">{audienceLine}</p>}

        <h2 className="mt-10 font-display text-h2">Promote one event</h2>
        <p className="mt-3 max-w-2xl text-muted-foreground">One-off campaigns · one payment per event · every placement labelled Sponsored. Headliner sits at the top of your city’s Featured row, Spotlight sits above Boost, and Boost sits in your city’s Featured row.</p>

        <div className="mt-8 grid gap-5 md:grid-cols-3">
          {orderedTiers.map((t) => (
            <div key={t.key} className={`relative flex flex-col rounded-2xl border bg-card p-6 shadow-sm ${t.key === 'BRONZE' ? 'border-primary ring-2 ring-primary/30' : 'border-border'}`}>
              {t.key === 'BRONZE' && <span className="absolute -top-3 left-6 rounded-full bg-primary px-2.5 py-0.5 text-xs font-bold text-primary-foreground">Start here</span>}
              <span className="mb-4 flex justify-center rounded-full border border-border px-3 py-1 text-xs font-bold uppercase tracking-wider text-muted-foreground">{ROW_OUTCOME[t.key]}</span>
              <span className="h-1.5 w-12 rounded-full" style={{ backgroundColor: t.color }} />
              <p className="mt-4 font-display text-xl font-bold">{t.name}</p>
              <p className="text-sm text-muted-foreground">{t.tagline}</p>
              <p className="mt-4 text-4xl font-bold">{formatAud(t.prices[t.headlineDays])}<span className="text-sm font-normal text-muted-foreground"> / {t.headlineDays} days</span></p>
              <ul className="mt-5 flex-1 space-y-2">{t.perks.map((p) => <li key={p} className="flex gap-2 text-sm"><Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />{p}</li>)}</ul>
              <Link href={tierHref(t)} className={`mt-6 flex h-11 items-center justify-center rounded-md text-sm font-semibold ${t.key === 'BRONZE' ? 'bg-primary text-primary-foreground' : 'border border-border hover:bg-muted'}`}>{TIER_CTA[t.key]}</Link>
            </div>
          ))}
        </div>
        <p className="mt-4 text-sm text-muted-foreground">{DIGITAL_SERVICE_LINE}</p>

        <h2 className="mt-12 font-display text-h2">More ways to promote</h2>
        <p className="mt-3 max-w-2xl text-muted-foreground">Shorter, smaller placements for a single event — the Featured row above is the main offer.</p>

        <h3 id="compare" className="mt-8 scroll-mt-24 font-display text-xl font-bold">Compare campaign lengths</h3>
        <div className="mt-4 grid gap-3 md:hidden">
          {orderedTiers.map((t) => (
            <article key={t.key} className="rounded-2xl border border-border bg-card p-4">
              <h3 className="font-semibold">{t.name}</h3>
              <ul className="mt-2 space-y-1 text-sm">
                {DURATIONS.map((d) => <li key={d.days} className="flex justify-between gap-3"><span className="text-muted-foreground">{d.label}</span><span className="font-medium tabular-nums">{formatAud(t.prices[d.days])}</span></li>)}
              </ul>
              <p className="mt-2 text-sm text-muted-foreground">{t.key === 'GOLD' ? 'Top of your city’s Featured row' : t.key === 'BRONZE' ? 'Featured row, above Boost' : 'Featured row in your city'}</p>
            </article>
          ))}
        </div>
        <div className="mt-4 hidden overflow-x-auto rounded-xl border border-border md:block">
          <table className="w-full min-w-[32rem] text-left text-sm">
            <thead className="bg-muted/60 font-mono text-xs uppercase tracking-wide text-muted-foreground">
              <tr>
                <th className="px-4 py-3 font-medium">Package</th>
                {DURATIONS.map((d) => <th key={d.days} className="px-4 py-3 font-medium">{d.label}</th>)}
                <th className="px-4 py-3 font-medium">Where it shows</th>
              </tr>
            </thead>
            <tbody>
              {orderedTiers.map((t) => (
                <tr key={t.key} className="border-t border-border">
                  <th className="px-4 py-3 font-semibold">{t.name}</th>
                  {DURATIONS.map((d) => <td key={d.days} className="px-4 py-3 font-mono">{formatAud(t.prices[d.days])}</td>)}
                  <td className="px-4 py-3 text-muted-foreground">{t.key === 'GOLD' ? 'Top of your city’s Featured row' : t.key === 'BRONZE' ? 'Featured row, above Boost' : 'Featured row in your city'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h3 className="mt-10 font-display text-xl font-bold">Add-ons for a campaign</h3>
        <p className="mt-3 max-w-2xl text-muted-foreground">Optional extras bought alongside a Boost, Spotlight or Headliner campaign. An add-on runs for the same length as the campaign it is added to, at the price for that length.</p>
        <div className="mt-6 grid gap-5 md:grid-cols-2">
          {ADDONS.map((addon) => (
            <article key={addon.key} className="rounded-2xl border border-border bg-card p-6 shadow-sm">
              <h3 className="font-display text-xl font-bold">{addon.name}</h3>
              <p className="mt-2 text-sm text-muted-foreground">{addon.desc}</p>
              <ul className="mt-4 space-y-1 text-sm">
                {DURATIONS.map((d) => <li key={d.days} className="flex justify-between gap-3"><span className="text-muted-foreground">{d.label}</span><span className="font-medium tabular-nums">{formatAud(addon.prices[d.days])}</span></li>)}
              </ul>
            </article>
          ))}
        </div>

        <div className="mt-6 rounded-2xl border border-dashed border-border bg-card p-6 shadow-sm">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">Sample — the Newsletter boost slot, as the digest email renders it</p>
          <div className="mt-4 overflow-x-auto" dangerouslySetInnerHTML={{ __html: sampleSponsoredBlockHtml() }} />
          <p className="mt-4 max-w-2xl text-sm text-muted-foreground">How the slot works: each subscriber’s digest carries up to two paid slots in its “From a promoter” section, in the middle or at the end of the email. Newsletter boosts are placed before Headliner events. If your boost isn’t shown in one issue, it ranks ahead of boosts that were shown last time in the next one — soonest event first — but no slot is guaranteed. Headliner events are eligible only when their date falls inside the issue’s window. Each subscriber’s digest is built for them individually: your event can appear only for a subscriber in your event’s city who saved your event, follows its venue or promoter, or chose its category. In the campaign builder, a panel shows your own event under the same heading and Sponsored labelling.</p>
        </div>

        <h3 className="mt-10 font-display text-xl font-bold">Passes — when it’s last minute</h3>
        <p className="mt-3 max-w-2xl text-muted-foreground">One-off · your event as a Sponsored card in Coming up next in its city. They do not replace the Featured row.</p>
        <div className="mt-6 grid gap-5 md:grid-cols-2">
          {Object.values(BOOSTS).map((boost) => (
            <article key={boost.id} className="rounded-2xl border border-border bg-card p-6 shadow-sm">
              <h3 className="font-display text-xl font-bold">{boost.name}</h3>
              <p className="mt-3 text-3xl font-bold tabular-nums">{formatAud(boost.priceCents)}<span className="text-sm font-normal text-muted-foreground"> · up to {boost.maxMinutes / 60} hours</span></p>
              <p className="mt-3 text-sm text-muted-foreground">Your event in Coming up next in its city, labelled Sponsored, until the end you pick or the impression cap.</p>
            </article>
          ))}
        </div>

        <h3 className="mt-10 font-display text-xl font-bold">Extras for one event</h3>
        <div className="mt-6 grid gap-5 md:grid-cols-2">
          <article className="rounded-2xl border border-border bg-card p-6 shadow-sm">
            <h3 className="font-display text-xl font-bold">{PRO_PLAN.name}</h3>
            <p className="mt-3 text-3xl font-bold tabular-nums">{formatAud(PRO_PLAN.priceCents)}<span className="text-sm font-normal text-muted-foreground"> / {PRO_PLAN.days} days</span></p>
            <p className="mt-3 text-sm text-muted-foreground">{PRO_PLAN.discountPct}% off campaigns bought while it is active. Ending it yourself does not automatically refund days already used. The refund policy still applies.</p>
          </article>
          <article className="rounded-2xl border border-border bg-card p-6 shadow-sm">
            <h3 className="font-display text-xl font-bold">Local recommendation</h3>
            <p className="mt-2 text-sm text-muted-foreground">Your place as the &ldquo;Recommended&rdquo; pick beneath an event, until that event ends.</p>
            <p className="mt-3 text-3xl font-bold tabular-nums">{formatAud(LOCAL_AD.priceCents)}</p>
            <p className="mt-3 text-sm text-muted-foreground">Runs until the event ends. One per event. Cancelling it yourself takes it off the page and does not automatically refund a spot that ran. See the refund policy.</p>
          </article>
        </div>

        <p className="mt-6 text-sm text-muted-foreground">Placements are labelled Sponsored. Headliner stays in the event’s city. {ADDONS.find((addon) => addon.key === 'FRONTROW')?.name} is the add-on that can show in every city. GST is included in every price above.</p>

        <h2 className="mt-12 font-display text-h2">Monthly organiser plans</h2>
        <p className="mt-3 max-w-2xl text-muted-foreground">For organisers with something on all the time. These are the same plans, at the same prices, as Pro &amp; billing in the promoter dashboard. They are separate from {PRO_PLAN.name} above: that is a one-off {PRO_PLAN.days} days pass, not a subscription.</p>
        {!cardsLive && <p className="mt-3 max-w-2xl text-muted-foreground">{PAYMENTS_COPY.plansNotOnSale}</p>}
        <div className="mt-6 grid gap-5 md:grid-cols-2 xl:grid-cols-4">
          {PLANS.map((plan) => (
            <div key={plan.id} className="flex flex-col rounded-2xl border border-border bg-card p-6 shadow-sm">
              <span className="mb-4 flex rounded-full bg-primary px-3 py-1 text-xs font-bold uppercase tracking-wider text-primary-foreground">Subscription</span>
              <p className="font-display text-xl font-bold">{plan.name}</p>
              <p className="mt-4 text-4xl font-bold">{formatAud(plan.monthlyCents)}{plan.monthlyCents > 0 && <span className="text-sm font-normal text-muted-foreground"> / month</span>}</p>
              {plan.monthlyCents === 0
                ? <p className="mt-1 text-sm text-muted-foreground">No monthly fee</p>
                : !cardsLive && <p className="mt-1 text-sm text-muted-foreground">Not on sale yet</p>}
              <ul className="mt-5 flex-1 space-y-2">{plan.features.map((f) => <li key={f} className="flex gap-2 text-sm"><Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />{f}</li>)}</ul>
            </div>
          ))}
        </div>
        <p className="mt-4 text-sm text-muted-foreground">Plans are started, switched and cancelled from Pro &amp; billing in the promoter dashboard.</p>
        <p className="mt-6 text-sm"><Link href="/promoters" className="text-primary underline">Promoter packages and add-ons</Link><span className="text-muted-foreground"> · </span><Link href="/terms/promoters" className="text-primary underline">Promoter & Advertising Terms</Link><span className="text-muted-foreground"> · </span><Link href="/refunds" className="text-primary underline">Refunds</Link></p>
      </main>
    </div>
  )
}
