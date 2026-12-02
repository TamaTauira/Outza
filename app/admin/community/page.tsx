import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { CommunityAdminClient } from './community-admin-client'
import { AdminHeader } from '@/components/admin/admin-ui'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Community moderation', robots: { index: false }, openGraph: { title: 'Community moderation · VibePeep' } }

export default async function AdminCommunityPage() {
  const session = await auth()
  if (!session?.user) redirect('/login?next=/admin/community')
  if ((session.user as { role?: string }).role !== 'ADMIN') {
    return (
      <main className="mx-auto max-w-xl px-4 py-20 text-center">
        <h1 className="font-display text-2xl font-bold">Admins only</h1>
        <p className="text-muted-foreground">This queue is for community submissions.</p>
      </main>
    )
  }
  return (
    <main className="vp-page-top pb-10">
      <AdminHeader title="Community" lede="Removing a listing hides it and keeps the row, plus every audit note. Nothing here is hard-deleted." />
      <CommunityAdminClient />
    </main>
  )
}
