import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Navbar } from '@/components/navbar'
import { loadManagedListing } from '@/lib/community'
import { CommunityManageForm } from '../manage-form'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Manage your listing', robots: { index: false, follow: false }, openGraph: { title: 'Manage your listing · VibePeep' } }

export default async function ManageListingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const listing = await loadManagedListing(token).catch(() => null)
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
          <CommunityManageForm token={token} listing={plain} />
        </div>
      </main>
    </div>
  )
}
