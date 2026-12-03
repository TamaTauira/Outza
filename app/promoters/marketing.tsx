import Link from 'next/link'
import { BadgeCheck, BarChart3, Building2, CalendarPlus, Car, Compass, LineChart, Megaphone, SlidersHorizontal, Ticket, Utensils, Wine } from 'lucide-react'
import { BackToEventsLink } from '@/components/back-to-events-link'
import { ORGANISER_PLANS } from '@/lib/sponsorship'
import { LOCAL_AD, PRO_PLAN, formatAud } from '@/lib/tiers'
import { PAYMENTS_LINE } from '@/lib/payments-mode'
import { DIGITAL_SERVICE_LINE } from '@/lib/digital-service'
import { visibleTopSaved } from '@/lib/promoter-rules'
import { DashboardPreview, SampleWeeklyRecap } from './dashboard-preview'
import { HeroStage } from './hero-stage'
import { PlanInterest } from './plan-interest'
import { ctaClass, ghostOnDark, sectionPad } from './styles'

const PATHS = [
  {
    href: '#packages',
    title: 'Promote an event',
    body: 'Got something happening? Give it the visibility it deserves.',
    meta: 'Boost, Spotlight or Headliner',
    Icon: Ticket,
  },
  {
    href: '#plans',
    title: 'Grow my venue or business',
    body: 'Make your business a local favourite.',
    meta: 'Business plans',
    Icon: Building2,
  },
  {
    href: '#local',
    title: 'Advertise my business',
    body: 'Get in front of people who are already making plans.',
    meta: 'Local advertising',
    Icon: Megaphone,
  },
] as const

const STEPS = [
  { n: '01', title: 'Claim', Icon: CalendarPlus, body: 'Claim a listing already on the board, or create one free. A matching email domain is accepted straight away; otherwise we check the claim by hand.' },
  { n: '02', title: 'Boost', Icon: Megaphone, body: 'Pick Boost, Spotlight or Headliner, preview the sponsored card, and pay once. It starts as soon as payment is confirmed.' },
  { n: '03', title: 'Report', Icon: BarChart3, body: 'Results shows the day-by-day read: opens, saves, reactions, Spotlight and where people found you. Full reads unlock with a campaign or Promoter Pro. Email a recap weekly, or when you ask.' },
] as const

// One plan list only: the paid plans are ORGANISER_PLANS — the same list
// Pro & billing renders — so this page and the billing screen can never
// drift apart. The free row is the standing free tier, as on /pricing.
const PLANS = [
  { key: 'FREE', name: 'Free', monthlyCents: 0, features: ['List events for free', 'Buy a one-off boost when you want the extra eyes'] },
  ...ORGANISER_PLANS.map((plan) => ({ key: plan.id, name: plan.name, monthlyCents: plan.monthlyCents, features: [...plan.features] })),
]

export function Hero({ primaryHref, primaryLabel, showSignIn, cardsLive = false, supply }: { primaryHref: string; primaryLabel: string; showSignIn: boolean; cardsLive?: boolean; supply?: { events: number; cities: number; sources: number; updated: string | null; audience?: { browsers: number; saves: number; topSaved: { title: string; venue: string; saves: number } | null } | null } | null }) {
  const updated = supply?.updated ? new Date(supply.updated).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : null
  const topSaved = visibleTopSaved(supply?.audience?.topSaved)
  return (
    <section className="overflow-x-clip bg-[var(--vp-banner)] text-white">
      <div className={`${sectionPad} grid items-center gap-10 pb-8 sm:pb-12 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)] lg:pb-14`}>
        <div className="min-w-0">
          <BackToEventsLink className="inline-flex items-center text-sm text-white/70 underline-offset-4 hover:text-white hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
            Back to events
          </BackToEventsLink>
          <p className="mt-4 text-xs font-semibold text-[var(--vp-brand-orange)]">For promoters</p>
          <h1 className="mt-3 font-display text-display">
            Put your event in front of people planning their weekend.
          </h1>
          <p className="mt-4 max-w-xl text-lg text-white/90">List for free. Boost, Spotlight and Headliner, priced on one page. Public listings and organiser pages already sit in one place.</p>
          <p className="mt-3"><Link href="/local-ads" className="text-sm font-semibold text-[var(--vp-brand-orange)] underline underline-offset-4">Running a restaurant, bar or local business? See local ads.</Link></p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link href={primaryHref} className={ctaClass}>{primaryLabel}</Link>
            <a href="#how" className={ghostOnDark}>See how it works</a>
          </div>
          {showSignIn && (
            <p className="mt-3 text-sm text-white/75">
              Already a promoter? <Link href="/login?next=/promoter" className="font-semibold text-white underline underline-offset-4">Sign in</Link>
            </p>
          )}
          <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-sm text-white/85">
            {[
              [Ticket, 'Free event listings'],
              [SlidersHorizontal, 'Promote when you’re ready'],
              [LineChart, 'See what’s working'],
            ].map(([Icon, label]) => {
              const ItemIcon = Icon as typeof Ticket
              return (
                <li key={label as string} className="inline-flex items-center gap-2">
                  <ItemIcon className="h-4 w-4 text-[var(--vp-brand-orange)]" aria-hidden />
                  {label as string}
                </li>
              )
            })}
          </ul>
          {supply && (
            <p className="mt-6 text-sm text-white/75">
              {supply.events.toLocaleString('en-AU')} events listed · {supply.cities.toLocaleString('en-AU')} cities · {supply.sources.toLocaleString('en-AU')} sources
              {updated ? ` · updated ${updated}` : ''}
            </p>
          )}
          {supply?.audience && (
            <p className="mt-2 text-sm text-white/75">
              {supply.audience.browsers.toLocaleString('en-AU')} people browsing this week · {supply.audience.saves.toLocaleString('en-AU')} events saved
              {topSaved ? <> · Most saved: {topSaved.title} at {topSaved.venue} ({topSaved.saves.toLocaleString('en-AU')} saves)</> : null}
            </p>
          )}
        </div>
        <HeroStage />
      </div>
    </section>
  )
}

export function PathCards() {
  return (
    <section id="paths" className="scroll-mt-24 py-12 sm:py-14">
      <div className={sectionPad}>
        <h2 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">What are you here for?</h2>
        <div className="mt-6 grid items-stretch gap-[var(--vp-card-gap)] md:grid-cols-3">
          {PATHS.map((path) => (
            <a
              key={path.href}
              href={path.href}
              className="group flex min-w-0 flex-col rounded-3xl border border-border bg-card p-5 shadow-sm transition hover:-translate-y-0.5 hover:shadow-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--vp-brand-orange-ink)] motion-reduce:transform-none"
            >
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[linear-gradient(135deg,var(--vp-brand-orange-ink),var(--vp-brand-pink))] text-white">
                <path.Icon className="h-5 w-5" aria-hidden />
              </span>
              <h3 className="mt-4 font-display text-xl font-bold">{path.title}</h3>
              <p className="mt-2 flex-1 text-sm text-muted-foreground">{path.body}</p>
              <p className="mt-4 text-sm font-semibold text-[var(--vp-brand-orange-ink)]">{path.meta}</p>
            </a>
          ))}
        </div>
      </div>
    </section>
  )
}

export function HowItWorks({ cardsLive = false }: { cardsLive?: boolean }) {
  const steps = STEPS.map((step) => step.n === '02' && !cardsLive
    ? { ...step, body: 'Pick Boost, Spotlight or Headliner, preview the sponsored card, and confirm it in the dashboard. It goes live straight away.' }
    : step)
  return (
    <section id="how" className="scroll-mt-24 border-y border-border bg-card/50 py-10 sm:py-12">
      <div className={sectionPad}>
        <h2 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">How it works</h2>
        <ol className="mt-6 grid items-stretch gap-[var(--vp-card-gap)] md:grid-cols-3">
          {steps.map((step) => (
            <li key={step.n} className="min-w-0 rounded-2xl border border-border bg-card p-4 shadow-sm">
              <div className="flex items-center gap-3">
                <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--vp-banner)] font-mono text-xs font-bold text-white">{step.n}</span>
                <step.Icon className="h-5 w-5 text-[var(--vp-brand-orange-ink)]" aria-hidden />
                <h3 className="font-semibold">{step.title}</h3>
              </div>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">{step.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  )
}

export function BusinessPlans({ primaryHref, isPromoter, signedIn, cardsLive = false }: { primaryHref: string; isPromoter: boolean; signedIn: boolean; cardsLive?: boolean }) {
  return (
    <section id="plans" className="scroll-mt-24 bg-card/40 py-12 sm:py-16">
      <div className={sectionPad}>
        <p className="text-xs font-semibold text-[var(--vp-brand-orange-ink)]">Monthly · separate from one-off packages</p>
        <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">For crews who always have something on.</h2>
        <p className="mt-2 max-w-2xl text-muted-foreground">For venues, organisers and businesses that have things happening regularly.</p>
        {cardsLive
          ? <p className="mt-2 max-w-2xl font-semibold">Every paid plan starts with 30 days free.</p>
          : <p className="mt-2 max-w-2xl text-muted-foreground">Every paid plan starts with a 30-day free trial — the paid service begins when the trial ends.</p>}
        <div className="mt-8 grid items-stretch gap-[var(--vp-card-gap)] sm:grid-cols-2 xl:grid-cols-4">
          {PLANS.map((plan) => (
            <article key={plan.key} data-testid={`plan-${plan.key}`} className="flex min-w-0 flex-col rounded-3xl border border-border bg-card p-5 shadow-sm">
              <h3 className="font-display text-xl font-bold">{plan.name}</h3>
              <p className="mt-3 font-display text-4xl font-bold tabular-nums">
                {formatAud(plan.monthlyCents)}
                <span className="text-sm font-normal text-muted-foreground">{plan.monthlyCents ? ' / month' : ''}</span>
              </p>
              <p className="mt-1 text-xs font-medium text-muted-foreground">{plan.monthlyCents ? (cardsLive ? 'Monthly subscription · first 30 days free' : 'Monthly subscription') : 'No monthly fee'}</p>
              <ul className="mt-4 flex-1 space-y-2 text-sm text-muted-foreground">
                {plan.features.map((point) => <li key={point}>{point}</li>)}
              </ul>
              <div className="mt-5">
                {!plan.monthlyCents
                  ? <Link href={primaryHref} className={`${ctaClass} w-full`}>{isPromoter ? 'Go to dashboard' : 'Start free'}</Link>
                  : cardsLive
                    ? <Link href={primaryHref} className={`${ctaClass} w-full`}>Start in your dashboard</Link>
                    : <PlanInterest plan={plan.name} signedIn={signedIn} />}
              </div>
            </article>
          ))}
        </div>
        <p className="mt-5 text-sm text-muted-foreground">Subscribe from the promoter dashboard. Listing an event stays free.</p>
        <div className="mt-5 rounded-2xl border-l-4 border-[var(--vp-brand-orange-ink)] bg-[var(--vp-brand-orange-ink)]/10 px-5 py-4">
          <p className="font-semibold">We charge for reach and tools. Listing an event stays free.</p>
          <p className="mt-1 text-sm text-muted-foreground">Free listings help fill the board that brings people to VibePeep, so the basic listing never costs a cent.</p>
        </div>
      </div>
    </section>
  )
}

export function LocalAds({ href, label, heading = 'h2' }: { href: string; label: string; heading?: 'h1' | 'h2' }) {
  return (
    <section id="local" className="scroll-mt-24 py-12 sm:py-16">
      <div className={`${sectionPad} grid items-center gap-[var(--vp-card-gap)] lg:grid-cols-2`}>
        <figure className="min-w-0 rounded-3xl border border-border bg-card p-4 shadow-sm">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Event listing</p>
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-semibold">Illustrative</span>
          </div>
          <div className="mt-3 overflow-hidden rounded-2xl bg-[linear-gradient(135deg,var(--vp-banner),var(--vp-brand-orange-ink))] p-4 text-white">
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-white/80">Live music</p>
            <p className="mt-2 font-display text-2xl font-bold">Boogie Nights</p>
            <p className="mt-1 text-sm text-white/80">Sat · 9:00 pm · The Roundhouse · Sydney</p>
          </div>
          <div className="mt-3 rounded-2xl border border-dashed border-[var(--vp-brand-pink)]/40 bg-[var(--vp-brand-pink)]/5 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-black px-1.5 py-0.5 text-xs font-bold text-white">SPONSORED</span>
              <span className="text-xs font-semibold text-[var(--vp-brand-orange-ink)]">Recommended</span>
            </div>
            <p className="mt-2 font-semibold">The Late Kitchen</p>
            <p className="text-sm text-muted-foreground">Pre-show dining, a short walk from the door. Made-up example.</p>
          </div>
          <figcaption className="mt-3 text-xs text-muted-foreground">Illustrative. This event and business are not real listings.</figcaption>
        </figure>
        <div className="min-w-0">
          <p className="vp-ink-orange text-xs font-semibold">For restaurants, bars, parking and experiences</p>
          {heading === 'h1'
            ? <h1 className="mt-2 font-display text-h1 font-bold">Get recommended. Get noticed.</h1>
            : <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-4xl">Get recommended. Get noticed.</h2>}
          <p className="mt-2 text-muted-foreground">Your next customers might already be deciding where to go.</p>
          <p className="mt-4 font-display text-4xl font-bold tabular-nums" data-testid="local-price">
            {formatAud(LOCAL_AD.priceCents)}
            <span className="text-base font-normal text-muted-foreground"> per event · AUD incl. GST</span>
          </p>
          <p className="mt-3 text-sm text-muted-foreground">{LOCAL_AD.desc}</p>
          <p className="mt-3 text-sm text-muted-foreground">{DIGITAL_SERVICE_LINE}</p>
          <ul className="mt-4 flex flex-wrap gap-2 text-sm">
            {[[Utensils, 'Pre-show dining'], [Wine, 'Nearby bars'], [Car, 'Parking'], [Compass, 'Experiences']].map(([Icon, name]) => {
              const ItemIcon = Icon as typeof Car
              return <li key={name as string} className="vp-ink-orange inline-flex items-center gap-1.5 rounded-full bg-[var(--vp-brand-orange-ink)]/10 px-3 py-1 font-medium"><ItemIcon className="h-4 w-4" aria-hidden />{name as string}</li>
            })}
          </ul>
          <p className="mt-4 text-sm text-muted-foreground">The ad runs until the event ends. Up to 6 businesses per event. Sign in as a promoter, open Local recommendations in your promoter dashboard, pick the upcoming event and add your business. Always labelled Sponsored.</p>
          <p className="mt-3 text-sm text-muted-foreground">Payment asks you to tick the <Link href="/terms/promoters" className="underline underline-offset-2">Promoter &amp; Advertising Terms</Link>. Refunds, including under the Australian Consumer Law, are on the <Link href="/refunds" className="underline underline-offset-2">refunds page</Link>.</p>
          <Link href={href} className={`${ctaClass} mt-6`}>{label}</Link>
        </div>
      </div>
    </section>
  )
}

export function ProBand({ href, label }: { href: string; label: string }) {
  const otherPerks = PRO_PLAN.perks.filter((perk) => !perk.startsWith(`${PRO_PLAN.discountPct}%`))
  return (
    <section id="pro" className="scroll-mt-24 bg-[var(--vp-banner)] py-12 text-white sm:py-16">
      <div className={`${sectionPad} grid items-center gap-[var(--vp-card-gap)] lg:grid-cols-[minmax(0,1.1fr)_minmax(0,0.9fr)]`}>
        <div className="min-w-0">
          <p className="text-xs font-semibold text-[var(--vp-brand-orange)]">For people who promote more than once</p>
          <h2 className="mt-2 font-display text-3xl font-bold tracking-tight sm:text-5xl">Promote more. Save more.</h2>
          <p className="mt-4 max-w-xl text-4xl font-bold leading-tight text-brand-gradient sm:text-5xl">{PRO_PLAN.discountPct}% off</p>
          <p className="mt-2 max-w-xl text-lg text-white/85">packages, add-ons and short boosts, while the pass is active.</p>
          <ul className="mt-6 space-y-2">
            {otherPerks.map((perk) => (
              <li key={perk} className="flex gap-2 text-sm text-white/90">
                <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--vp-brand-orange)]" aria-hidden />
                {perk}
              </li>
            ))}
            <li className="flex gap-2 text-sm text-white/90">
              <BadgeCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--vp-brand-orange)]" aria-hidden />
              Extend any time. Ending it yourself does not automatically refund days already used. The refunds page has the rest.
            </li>
          </ul>
        </div>
        <div className="min-w-0 rounded-3xl border border-white/10 bg-[var(--vp-banner)] p-6 shadow-vp-lg">
          <p className="font-display text-5xl font-bold tabular-nums" data-testid="pro-price">{formatAud(PRO_PLAN.priceCents)}</p>
          <p className="mt-1 text-white/75">for {PRO_PLAN.days} days · extend any time</p>
          <p className="mt-4 text-sm text-white/80">A volume discount and the advanced tools, for people running more than one event. Views, saves and ticket clicks stay on the free account. The break-even figure is in the questions below.</p>
          <Link href={href} className={`${ctaClass} mt-6 w-full`}>{label}</Link>
        </div>
      </div>
    </section>
  )
}

export function DashboardSection() {
  return (
    <section id="dashboard" className="scroll-mt-24 py-12 sm:py-16">
      <div className={sectionPad}>
        <h2 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">Your events. Your numbers. Your next move.</h2>
        <p className="mt-2 max-w-2xl text-muted-foreground">Your listings, your campaigns, your numbers. One screen.</p>
        <div className="mt-8">
          <DashboardPreview />
        </div>
        <SampleWeeklyRecap />
      </div>
    </section>
  )
}

export function FinalCta({ href, label }: { href: string; label: string }) {
  return (
    <section className="bg-[var(--vp-banner)] py-14 text-white sm:py-16">
      <div className={`${sectionPad} text-center`}>
        <h2 className="font-display text-3xl font-bold tracking-tight sm:text-5xl">Ready to get on the radar?</h2>
        <p className="mx-auto mt-3 max-w-xl text-lg text-white/80">Your event deserves an audience. Let’s get it out there.</p>
        <Link href={href} className={`${ctaClass} mt-6`}>{label}</Link>
        <p className="mt-4 text-sm text-white/70">Free to list. Flexible promotion. No lock-in. Paid accounts agree to the <Link href="/terms/promoters" className="underline underline-offset-4">Promoter & Advertising Terms</Link>.</p>
      </div>
    </section>
  )
}

// The packages and plans sections retired into this one summary block:
// /pricing is the single commercial surface, so this page keeps the
// persuasion and points at the one place prices live. The id keeps the
// long-standing #packages anchor landing somewhere useful.
export function PricingSummary({ cardsLive = false }: { cardsLive?: boolean }) {
  return (
    <section id="packages" className="scroll-mt-24 border-y border-border bg-card/40 py-12 sm:py-16">
      <div className={sectionPad}>
        <p className="text-xs font-bold uppercase tracking-wider text-primary">Pricing</p>
        <h2 className="mt-2 font-display text-3xl font-bold">Every price, on one page.</h2>
        <p className="mt-3 max-w-2xl text-muted-foreground">
          Boost, Spotlight and Headliner campaigns, the evening and day passes, Promoter Pro,
          Local recommendation and the monthly organiser plans — each with its placement,
          price and length — are on the pricing page, at the same prices as Pro &amp; billing
          in the promoter dashboard.
        </p>
        {!cardsLive && <p className="mt-3 max-w-2xl text-sm font-medium">{PAYMENTS_LINE}</p>}
        <div className="mt-6">
          <Link href="/pricing" className={ctaClass}>See pricing</Link>
        </div>
      </div>
    </section>
  )
}
