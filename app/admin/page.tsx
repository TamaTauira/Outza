import Link from 'next/link'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { TrustCount } from '@/components/admin-nav'
import { AdminHeader } from '@/components/admin/admin-ui'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Admin', robots: { index: false }, openGraph: { title: 'Admin · VibePeep' } }

const CARDS = [
  { href: '/admin/metrics', title: 'Metrics', body: 'Who’s coming back, whether listings hold up, and what each paying business is worth.' },
  { href: '/admin/trust', title: 'Trust & listings', body: 'Reports, organiser claims, and quality flags waiting on you.' },
  { href: '/admin/ops', title: 'Operations', body: 'Bot decisions waiting on you, spot-checks, rules and confidence thresholds.' },
  { href: '/admin/venues', title: 'Venue claims', body: 'Venue claims, disputes, and identity changes. A person decides.' },
  { href: '/admin/local', title: 'Local', body: 'Community listings to approve.' },
  { href: '/admin/community', title: 'Community hub', body: 'Neighbourhood submissions, removals and counters. Removals keep the audit trail.' },
  { href: '/admin/newsletter', title: 'Edition emails', body: 'Preview and send The Weekender, The Daily Drop and The Big Month.' },
  { href: '/admin/emails', title: 'Emails', body: 'Every customer template, test sends and contact messages.' },
  { href: '/admin/seo', title: 'SEO', body: 'Guides, indexing, and referrals.' },
  { href: '/admin/images', title: 'Images', body: 'Artwork pipeline.' },
  { href: '/admin/intel', title: 'Intelligence', body: 'Official data sources.' },
  { href: '/admin/sources', title: 'Event sources', body: 'Source register, duplicate reviews, and ingestion alerts.' },
  { href: '/admin/partners', title: 'Source partners', body: 'Create a read-only login for a ticketing platform or other source.' },
  { href: '/admin/sponsorship', title: 'Sponsorship', body: 'Paying organisers, repeat purchase, MRR and margin.' },
]

export default async function AdminHome() {
  const session = await auth()
  if (!session?.user) redirect('/login?next=/admin')
  if ((session.user as { role?: string }).role !== 'ADMIN') {
    return (
      <main className="max-w-xl mx-auto px-4 py-20 text-center">
        <h1 className="font-display text-2xl font-bold mb-2">Admins only</h1>
        <p className="text-muted-foreground">This dashboard is for the site owner.</p>
      </main>
    )
  }
  return (
    <main className="vp-page-top pb-10">
      <AdminHeader title="Admin" lede="Owner tools. Trust & listings shows how many decisions are waiting." />
      <ul className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {CARDS.map((card) => (
          <li key={card.href}>
            <Link href={card.href} className="block h-full rounded-card border border-border bg-card p-card shadow-vp-sm hover:bg-muted">
              <span className="font-semibold inline-flex items-center gap-2">
                {card.title}
                {card.href === '/admin/trust' && <TrustCount />}
              </span>
              <span className="block text-sm text-muted-foreground mt-1">{card.body}</span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  )
}
