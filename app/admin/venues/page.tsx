import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { VenueAdmin } from './venue-admin-client'
import { AdminHeader } from '@/components/admin/admin-ui'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Venue claims', robots: { index: false }, openGraph: { title: 'Venue claims · VibePeep' } }

export default async function AdminVenuesPage() {
  const session = await auth()
  if (!session?.user) redirect('/login?next=/admin/venues')
  if ((session.user as { role?: string }).role !== 'ADMIN') {
    return <main className="max-w-xl mx-auto px-4 py-16 text-center text-sm">Admins only.</main>
  }
  return (
    <main className="vp-page-top pb-10">
      <AdminHeader title="Venue claims" lede="A person approves these. A model score is not a decision." />
      <VenueAdmin />
    </main>
  )
}
