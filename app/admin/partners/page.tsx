import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { listPartnerAccounts } from '@/lib/partner-data'
import { PartnersAdminClient } from './partners-admin-client'
import { AdminHeader } from '@/components/admin/admin-ui'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Source partners', robots: { index: false }, openGraph: { title: 'Source partners · VibePeep' } }

export default async function AdminPartnersPage() {
  const session = await auth()
  if (!session?.user) redirect('/login?next=/admin/partners')
  if (session.user.role !== 'ADMIN') {
    return (
      <main className="max-w-xl mx-auto px-4 py-20 text-center">
        <h1 className="font-display text-2xl font-bold mb-2">Admins only</h1>
        <p className="text-muted-foreground">Partner logins are created here, not from the public sign-up.</p>
      </main>
    )
  }
  const partners = await listPartnerAccounts()
  return (
    <main className="vp-page-top pb-10">
      <AdminHeader title="Partners" lede="A partner sees every listing stored from their source, including past and hidden rows. They cannot edit listings or see another source." />
      <div className="mt-8">
        <PartnersAdminClient initial={partners} />
      </div>
    </main>
  )
}
