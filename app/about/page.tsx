import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import Link from 'next/link'
import { Page } from '@/components/layout/page'
import { PageHeader } from '@/components/layout/page-header'
import { PageShell } from '@/components/page-shell'
import { DigestCapture } from '@/components/digest-capture'
import { SocialIcon } from '@/components/site-social-icons'
import { SuggestionLink } from '@/components/suggestion-button'
import { Surface } from '@/components/ui/surface'
import { ACKNOWLEDGEMENT_OF_COUNTRY } from '@/lib/cities'
import { BRAND_TAGLINE } from '@/lib/brand'
import { pageMeta } from '@/lib/page-meta'
import { FOOTER_CITY_LINKS, SITE_DISCLAIMER } from '@/lib/site-links'

const ABOUT_LEGAL_LINKS = [
  { href: '/privacy', label: 'Privacy' },
  { href: '/terms', label: 'Terms' },
  { href: '/terms/promoters', label: 'Promoter terms' },
  { href: '/disclaimer', label: 'Disclaimer' },
  { href: '/accessibility', label: 'Accessibility' },
  { href: '/attributions', label: 'Data sources' },
  { href: '/legal/archive', label: 'Earlier versions' },
] as const
import { SITE_SOCIAL } from '@/lib/site-social'

export const metadata: Metadata = pageMeta({
  title: 'About',
  description: 'VibePeep is the friend who knows what’s on: an independent guide to events, experiences and local discoveries across Australia.',
  path: '/about',
})

const SECTIONS = [
  { id: 'about-vibepeep', title: 'About VibePeep' },
  { id: 'acknowledgement-of-country', title: 'Acknowledgement of Country' },
  { id: 'weekly-digest', title: 'Weekly digest' },
  { id: 'for-promoters', title: 'For promoters' },
  { id: 'help-and-contact', title: 'Help & contact' },
  { id: 'legal', title: 'Legal' },
  { id: 'follow-us', title: 'Follow us' },
] as const

function Section({ id, title, children }: { id: string; title?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24">
      {title ? <h2 className="font-display text-h3">{title}</h2> : null}
      <div className="mt-2 space-y-3 text-sm leading-relaxed text-muted-foreground">{children}</div>
    </section>
  )
}

function TextLink({ href, children }: { href: string; children: ReactNode }) {
  return <Link href={href} className="text-primary underline">{children}</Link>
}

/**
 * The About hub (footer slim-down, 2026-12-04): everything the slim footer
 * no longer carries lives here in anchored sections — the full
 * Acknowledgement of Country, the digest form, promoter and legal links,
 * the operator holding details and the full social set.
 */
export default function AboutPage() {
  return (
    <PageShell>
      <main className="vp-orb-safe">
        <Page className="pb-10 lg:grid lg:grid-cols-[minmax(0,42rem)_minmax(16rem,1fr)] lg:items-start lg:gap-10 xl:gap-16">
          <div className="min-w-0">
            <PageHeader
              title="About VibePeep"
              lede="VibePeep is the friend who knows what’s on: an independent listings guide. The name on the board, in emails and on invoices is VibePeep."
            />
            <div className="mt-section space-y-8">
              {/* No section heading here: the PageHeader above already titles
                  the page "About VibePeep", so this section leads with the
                  tagline instead of repeating the title. The id keeps the
                  #about-vibepeep anchor (and the On-this-page entry) working. */}
              <Section id="about-vibepeep">
                <p className="font-display text-h3 text-foreground">{BRAND_TAGLINE}</p>
                <p>We pull together gigs, markets, shows and things to do across nine Australian cities, with the time the source published. Listings come from ticketing partners, public guides and organisers who publish their own events. See <TextLink href="/how-listings-work">how listings work</TextLink>.</p>
                <p>VibePeep never sells tickets — we link to the official sellers. VibePeep does not sell tickets, run the events, or guarantee that a listing is still accurate. Confirm times, prices and access with the organiser before you go. Paid placements are labelled Sponsored.</p>
                <p>
                  {FOOTER_CITY_LINKS.map((link, i) => (
                    <span key={link.href}>
                      {i > 0 ? <span> · </span> : null}
                      <TextLink href={link.href}>{link.label}</TextLink>
                    </span>
                  ))}
                </p>
                <p>Looking for something on together, or close to home? <TextLink href="/together">Together</TextLink> and <TextLink href="/local">Local</TextLink> are in the main navigation on every page.</p>
              </Section>

              <Section id="acknowledgement-of-country" title="Acknowledgement of Country">
                <div className="flex items-start gap-3 rounded-xl border border-border bg-card/50 px-4 py-3 sm:items-center">
                  <svg className="mt-0.5 h-8 w-12 shrink-0 rounded-sm sm:mt-0" viewBox="0 0 30 20" role="img" aria-label="Australian Aboriginal flag">
                    <rect width="30" height="10" className="vp-flag-black" /><rect y="10" width="30" height="10" className="vp-flag-red" /><circle cx="15" cy="10" r="5" className="vp-flag-yellow" />
                  </svg>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    <span className="font-semibold text-foreground">Acknowledgement of Country. </span>
                    {ACKNOWLEDGEMENT_OF_COUNTRY}
                  </p>
                </div>
              </Section>

              <Section id="weekly-digest" title="Weekly digest">
                <p>One short email with the best of the weekend — gigs, markets and free things. No spam, unsubscribe anytime.</p>
                <DigestCapture />
                <div className="rounded-3xl border border-dashed border-border bg-muted/40 px-5 py-5">
                  <p className="vp-eyebrow text-muted-foreground">Sample — illustrative only</p>
                  <p className="mt-2 font-display text-h3 text-foreground">Sydney’s weekend, every Thursday. Free.</p>
                  <p className="mt-2">One short email with the best of the weekend — gigs, markets and free things. No spam, unsubscribe anytime.</p>
                  <ul className="mt-3 list-disc space-y-1 pl-5">
                    <li>The weekend’s best gigs</li>
                    <li>Markets and free things</li>
                    <li>Picks for your city</li>
                  </ul>
                  <p className="mt-3 text-xs">This sample shows the digest’s heading and shape only — it lists no real events, dates or prices.</p>
                </div>
              </Section>

              <Section id="for-promoters" title="For promoters">
                <p>Promoters can create a listing, claim one we already have, and buy a Boost, Spotlight or Headliner campaign. Promoter Pro is a 30-day pass.</p>
                <p>Details and prices are on the <TextLink href="/pricing">pricing page</TextLink> — every price is listed there. Start on the <TextLink href="/promoters">promoters page</TextLink>, and the <TextLink href="/terms/promoters">Promoter terms</TextLink> set out the deal.</p>
              </Section>

              <Section id="help-and-contact" title="Help & contact">
                <p>Get in touch via the <TextLink href="/contact">contact page</TextLink>, or check the <TextLink href="/faq">FAQ</TextLink>.</p>
                <p>VibePeep doesn’t sell tickets, so refunds sit with the ticket seller — see <TextLink href="/refunds">Refunds</TextLink> for how that works.</p>
                <ul className="list-none p-0">
                  <SuggestionLink />
                </ul>
              </Section>

              <Section id="legal" title="Legal">
                <ul className="space-y-1">
                  {ABOUT_LEGAL_LINKS.map((link) => (
                    <li key={link.href}><TextLink href={link.href}>{link.label}</TextLink></li>
                  ))}
                </ul>
                <p>Paid placements are labelled Sponsored.</p>
                <p>{SITE_DISCLAIMER}</p>
                <div className="rounded-xl border border-dashed border-border px-4 py-3">
                  <p className="font-semibold text-foreground">Operator</p>
                  <p>Legal operator name: to be added on registration</p>
                  <p>ABN: to be added on registration</p>
                  <p className="text-xs">Trading details will be published here once registered.</p>
                </div>
              </Section>

              <Section id="follow-us" title="Follow us">
                <ul className="space-y-1">
                  {SITE_SOCIAL.map((item) => (
                    <li key={item.id}>
                      <a href={item.href} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-2 text-primary underline">
                        <SocialIcon id={item.id} />
                        {item.label}
                      </a>
                    </li>
                  ))}
                </ul>
              </Section>
            </div>
          </div>
          <aside className="mt-section hidden lg:block">
            <Surface pad="lg" className="sticky top-24 text-sm" aria-label="On this page">
              <p className="vp-eyebrow text-muted-foreground">On this page</p>
              <ul className="mt-3 space-y-2">
                {SECTIONS.map((s) => (
                  <li key={s.id}><a href={`#${s.id}`} className="text-muted-foreground hover:text-foreground">{s.title}</a></li>
                ))}
              </ul>
              <p className="vp-eyebrow mt-6 text-muted-foreground">Also</p>
              <ul className="mt-3 space-y-2">
                <li><Link href="/contact" className="text-muted-foreground hover:text-foreground">Contact</Link></li>
                <li><Link href="/faq" className="text-muted-foreground hover:text-foreground">FAQ</Link></li>
                <li><Link href="/pricing" className="text-muted-foreground hover:text-foreground">Pricing</Link></li>
                <li><Link href="/refunds" className="text-muted-foreground hover:text-foreground">Refunds</Link></li>
              </ul>
            </Surface>
          </aside>
        </Page>
      </main>
    </PageShell>
  )
}
