import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { BackToEventsLink } from '@/components/back-to-events-link'
import { PageShell } from '@/components/page-shell'
import { LegalStamp } from '@/components/legal-stamp'

import { pageMeta } from '@/lib/page-meta'

export const metadata = pageMeta({
  title: 'Privacy policy',
  description: 'What VibePeep collects, why, and the choices you have.',
  path: '/privacy',
})

const SECTIONS: { title: string; body: string[]; id?: string }[] = [
  { title: 'What we collect', body: [
    'Account details you give us: your name, email address and, if you sign in with Google, the basic profile Google shares (name, email, picture).',
    'Event-goer profile: your name, email address and the year you were born. We ask everyone for their birth year when they join, whichever way they sign up: VibePeep is for people aged 15 and over, and we use the year to give under-18s extra privacy protections. You can also add your home postcode if you choose to. We do not ask for or keep your full date of birth.',
    'Your preferences: home city, preferred cities and categories, and your email newsletter settings (on/off and frequency).',
    'Your vibe (optional): if you choose to answer them, your usual vibe, a one-line vibe bio, who you go out with, when you go out, typical spend, how far you travel, how you get there, how far ahead you plan and how often you go out. You can change or clear these at any time in your account.',
    'What you do on VibePeep: events you save or mark as going, and, when you’re signed in, the events you view, share, add to your itinerary or tap through to tickets. Also the promoters you follow and friend connections you create.',
    'A random id in a first-party cookie, so we can count monthly visitors and whether a search led to an event. It is not your name or email, and we don’t use a third-party tracker for it.',
    'Newsletter interactions, if you leave “Store my email opens and clicks, and use my clicks to rank my picks” on: which links in our emails you click, and whether an email appears to have been opened (via a small image). Open data is approximate because many email apps block or pre-load images. When that setting is off, the email has no open image and the links are not logged for personalisation. Campaign tags on a link can still show an organiser that the visit came from VibePeep. Unsubscribe clicks are still recorded so we can turn the mail off.',
    'Promoters: business details and the events and promotions you create and purchase.',
    'Reports and claims: if you report incorrect event details we store your report and, if you give it, your email so we can reply. If you claim a listing we store your organisation, role and the evidence you provide so we can check the claim.',
  ] },
  { title: 'How we use it', body: [
    'To run your account and show you events in your city.',
    'To personalise the newsletter for adults: we rank events using stated interests and vibe answers, the events you save or attend, and the newsletter links you click. If the youngest age your birth year allows is under 18, we do not use your vibe answers, browsing or clicks to profile or rank what you see.',
    'To measure and improve the newsletter (for example, which sections and subject lines get clicked), using aggregated statistics.',
    'To keep the service secure and working properly.',
  ] },
  { title: 'Organiser analytics', body: [
    'Organisers see totals for their events: page views, Get tickets and More info clicks, saves, reactions, “going” counts, shares, itinerary and plan adds, calendar exports, and clicks on their own sponsored placements. They can see which broad areas and search words led people to a listing, once a group is large enough to hide any one person. They never receive your name, email, exact address or individual activity. Venue managers do not see another organiser’s spend. We don’t sell personal information, and we don’t use third-party trackers. The full list is on How listings work.',
  ] },
  { id: 'audience', title: 'Audience insights for organisers', body: [
    'We ask event-goers for a year of birth so we can confirm you’re old enough to use VibePeep (15+). We store only that year. Age checks use the youngest age that year could be, so we never treat you as older than you might be. Your home postcode is optional.',
    'People whose birth year means they might still be under 18 are left out of organiser insights and of newsletter profiling. They can still use VibePeep, save events and follow what they choose.',
    'Organisers only ever see grouped percentages for adults who engaged with their events on VibePeep, such as age bands (for example “25–34”), broad home areas (for example “Eastern suburbs”), other event categories those people like, and how far ahead they plan. Optional vibe answers from adults (never a vibe bio) may be counted the same grouped way.',
    'They never see your year of birth, postcode, address, name or email, and they can’t see what any one person did.',
    'Any group with fewer than 10 people is hidden, and percentages are worked out only from the groups that are shown, so a small group can’t be worked out by subtraction.',
    'These insights come from saves, “going”, ticket taps, shares, itinerary adds and views on VibePeep. VibePeep doesn’t sell tickets, so this is interest data, not a list of ticket buyers.',
    'You can update your year of birth or postcode, or remove your postcode, in your account settings. If you delete your account, your profile and activity stop counting towards these insights.',
    'If our best-effort location check (the country on the connection, not a precise address) places a sign-up in the EU, the EEA or the UK, and the birth year means the person might be under 16, we decline the account. That check can miss a country when the network does not say where it is.',
  ] },
  { title: 'Email marketing', body: [
    'We only send the newsletter if you tick the box to ask for it. The box always starts unticked — at signup, and anywhere else we offer the newsletter — and every issue has a one-click unsubscribe. You can also turn it off any time in your account settings. Every email identifies VibePeep and includes a working one-click unsubscribe, which we action straight away, in line with the Spam Act 2003 (Cth).',
  ] },
  { title: 'Payments', body: [
    'Promotion purchases are processed by Stripe. Card details go directly to Stripe and are never stored on VibePeep; we keep only the order record (what was bought, the amount and its status). Prices are shown in Australian dollars.',
  ] },
  { title: 'Sponsored content', body: [
    'Some events and recommendations are paid placements from organisers or local businesses. They are always labelled “Sponsored” or “Featured”. We don’t share your personal details with advertisers.',
  ] },
  { title: 'Who else is involved', body: [
    'We use service providers to host the website, store data, deliver emails and generate short editorial descriptions of events. If you choose Google sign-in, Google processes that sign-in.',
    'When you click through to a ticket or organiser website, that site’s own privacy policy applies. Links from our emails carry campaign tags so organisers can see the visit came from VibePeep; they don’t include your email address.',
  ] },
  { title: 'Your choices', body: [
    'You can update your year of birth and home postcode (or remove your postcode) in your account settings.',
    'You can change your city, interests and email frequency, or turn the newsletter off, at any time in your account settings.',
    'You can turn off “Store my email opens and clicks, and use my clicks to rank my picks” in your account’s email settings. Australia password signups start with it on. Signups from the EU, the EEA, the UK, or where the country is unknown, start with it off. A Google signup starts off, because that path does not see the country header. Accounts that already existed before this choice was stored stay on, because no country was saved for them.',
    'Every newsletter includes a one-click unsubscribe link. The optional weekly promoter recap has its own unsubscribe link, which does not turn the newsletter off.',
    'You can remove saved events, going status and follows at any time.',
    'Creating an account records that you have seen the current terms, this privacy policy and the disclaimer. A later material change is shown in the product. We record the new version when you accept it. We do not treat continued browsing as a fresh agreement.',
  ] },
  { title: 'Your rights under Australian privacy law', body: [
    'We aim to handle personal information in line with the Australian Privacy Principles in the Privacy Act 1988 (Cth).',
    'You can ask to access or correct the personal information we hold about you, or ask us to delete your account, using the feedback button on the site. We’ll respond within 30 days.',
    'Some of our service providers (hosting, email and payments) may store data outside Australia, for example in the United States.',
    'If you’re unhappy with how we handled a privacy concern, you can complain to the Office of the Australian Information Commissioner (oaic.gov.au).',
  ] },
]

export default function PrivacyPage() {
  return (
    <PageShell>
    <main className="vp-wrap vp-page-top px-4 pb-12 sm:px-6">
      <BackToEventsLink className="inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="w-4 h-4" /> Back to events</BackToEventsLink>
      <h1 className="mt-6 font-display text-h1">Privacy policy</h1>
      <LegalStamp doc="privacy" />
      <p className="mt-3 text-muted-foreground">VibePeep is an independent events guide. This page explains, in plain English, what we collect and why.</p>
      <div className="mt-10 grid items-start gap-5 lg:grid-cols-2">
        {SECTIONS.map((s) => (
          <section key={s.title} id={s.id} className="rounded-2xl bg-card shadow-sm p-6 scroll-mt-24">
            <h2 className="font-display text-xl font-bold">{s.title}</h2>
            <ul className="mt-3 space-y-2 text-sm leading-relaxed text-muted-foreground list-disc pl-5">
              {s.body.map((b) => <li key={b}>{b}</li>)}
            </ul>
          </section>
        ))}
      </div>
      <p className="mt-10 text-xs text-muted-foreground">See also <Link href="/how-listings-work" className="underline underline-offset-2">how listings work</Link> and our <Link href="/disclaimer" className="underline underline-offset-2">disclaimer</Link>.</p>
    </main>
    </PageShell>
  )
}
