import type { ReactNode } from 'react'
import Link from 'next/link'
import { ChevronDown, Headphones } from 'lucide-react'
import { PRO_PLAN, formatAud } from '@/lib/tiers'
import { ctaClass, sectionPad } from './styles'

const proPayback = formatAud(Math.ceil(PRO_PLAN.priceCents / (PRO_PLAN.discountPct / 100) / 100) * 100)

export function FaqSection({ cardsLive = false }: { cardsLive?: boolean }) {
  const items: { q: string; a: ReactNode }[] = [
    {
      q: 'Is listing free?',
      a: 'Yes. Creating or claiming an event is always free. You only pay when you choose to promote it.',
    },
    {
      q: 'When does my campaign start?',
      a: cardsLive
        ? 'Straight away, as soon as payment is confirmed. If you buy again for the same event, the new time is added on to the end.'
        : 'In your dashboard, as soon as you confirm it — it stays off the public site until you pay. Buying again for the same event adds the new time on to the end.',
    },
    {
      q: 'Where does my event appear?',
      a: 'Boost, Spotlight and Headliner show in the Featured row for your event’s city. Headliner ranks above Spotlight, which ranks above Boost. Every placement is labelled Sponsored. Add-ons are chosen in checkout.',
    },
    {
      q: 'Is there a contract?',
      a: 'No lock-in. The packages are one-off payments, and Promoter Pro is a 30-day pass you can extend whenever you like. Monthly plans run month to month and can be cancelled from the dashboard.',
    },
    {
      q: 'What’s included in Promoter Pro?',
      a: `${PRO_PLAN.name} is ${formatAud(PRO_PLAN.priceCents)} for ${PRO_PLAN.days} days, and you can extend it any time. It includes ${PRO_PLAN.perks.join('; ')}. It pays for itself once you spend about ${proPayback} on promotions in a month.`,
    },
  ]

  return (
    <section id="faq" className="scroll-mt-24 py-12 sm:py-16">
      <div className={`${sectionPad} grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]`}>
        <div className="min-w-0">
          <h2 className="font-display text-h2">Questions? We’ve got you.</h2>
          <div className="mt-6 grid items-start gap-3 md:grid-cols-2">
            {items.map((item) => (
              <details key={item.q} className="group min-w-0 rounded-2xl border border-border bg-card px-4 shadow-sm">
                <summary className="cursor-pointer list-none text-left text-sm font-semibold [&::-webkit-details-marker]:hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--vp-brand-orange-ink)]">
                  <span className="flex min-h-12 items-center justify-between gap-3 py-4">
                    {item.q}
                    <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden />
                  </span>
                </summary>
                <div className="pb-4 text-sm leading-relaxed text-muted-foreground">{item.a}</div>
              </details>
            ))}
          </div>
          <p className="mt-5 text-sm text-muted-foreground">
            Refunds, guarantees and the rest of the fine print live in the{' '}
            <Link href="/terms/promoters" className="font-semibold underline underline-offset-2">Promoter &amp; Advertising Terms</Link>{' '}
            and on the <Link href="/refunds" className="font-semibold underline underline-offset-2">refunds page</Link>.
          </p>
        </div>
        <aside className="rounded-hero bg-[var(--vp-banner)] p-card-lg text-white lg:sticky lg:top-24">
          <Headphones className="h-8 w-8 text-[var(--vp-brand-orange)]" aria-hidden />
          <h3 className="mt-4 font-display text-2xl font-bold">Still have questions?</h3>
          <p className="mt-2 text-sm text-white/80">Write to us about a listing, a purchase or your account. The contact page says where that note goes.</p>
          <Link href="/contact" className={`${ctaClass} mt-6 w-full`}>Contact</Link>
        </aside>
      </div>
    </section>
  )
}
