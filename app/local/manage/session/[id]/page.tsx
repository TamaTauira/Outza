import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'
import { Navbar } from '@/components/navbar'
import { loadOwnedListing } from '@/lib/community'
import { getSessionUser } from '@/lib/session'
import { CommunityManageForm } from '../../manage-form'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Manage your listing', robots: { index: false, follow: false }, openGraph: { title: 'Manage your listing · VibePeep' } }

/**
 * The in-product manage page for a signed-in owner — the same form the
 * emailed manage link opens, reached from Your listings instead. Signed-out
 * visitors go to sign-in and come back; anyone who doesn't own the listing
 * gets the same 404 as a listing that doesn't exist.
 */
export default async function ManageOwnListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const me = await getSessionUser().catch(() => null)
  if (!me?.email) redirect(`/login?next=${encodeURIComponent(`/local/manage/session/${id}`)}`)
  const listing = await loadOwnedListing({ id: me.id, email: me.email, verified: me.verified }, id).catch(() => null)
  if (!listing) notFound()
  const plain = JSON.parse(JSON.stringify(listing))
  return (
    <div className="min-h-screen bg-background">
      <Navbar savedCount={0} />
      <main className="vp-page-top mx-auto max-w-xl px-4 pb-6 sm:px-6">
        <p className="text-sm"><Link href="/local" className="vp-hit-link text-muted-foreground">Local</Link></p>
        <h1 className="mt-2 font-display text-3xl font-bold">Your listing, your call</h1>
        <p className="mt-2 text-sm text-muted-foreground">Postpone it, cancel it, fix the details — or remove it from VibePeep altogether. Removal keeps an audit trail, just like an admin removal.</p>
        <div className="mt-6">
          <CommunityManageForm sessionEventId={id} listing={plain} />
        </div>
      </main>
    </div>
  )
}
