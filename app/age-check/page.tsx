import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { prisma } from '@/lib/db'
import { SiteHeader } from '@/components/site-header'
import { AgeGateForm } from '@/components/age-gate'
import { pageMeta } from '@/lib/page-meta'
import { safeNextPath } from '@/lib/safe-next'

export const dynamic = 'force-dynamic'

export const metadata: Metadata = pageMeta({
  title: 'Confirm your age',
  path: '/age-check',
  index: false,
})

/**
 * The mandatory age step (Children's Code P0, P0-PLAN §1.2). The
 * check is made against the account row, not the session copy: a
 * signed-in account with no birth year gets the step; anyone else
 * (including a signed-out visitor) is sent on their way. There is
 * no skip — the AgeGateGuard in the root providers returns the
 * person here from every other page until the year is saved.
 */
export default async function AgeCheckPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const session = await auth()
  if (!session?.user?.id) redirect('/login?next=/age-check')
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { birthYear: true },
  })
  if (!user) redirect('/login')
  // Already ascertained (a stale link, or the year landed elsewhere):
  // carry on to where the person was headed, not a bare home redirect
  // (red review L3).
  if (user.birthYear != null) redirect(safeNextPath((await searchParams).next, '/'))
  return (
    <div className="min-h-screen bg-background">
      <SiteHeader />
      <main className="vp-wrap px-4 pb-16 pt-10 sm:px-6">
        <section aria-label="Confirm your age" className="mx-auto w-full max-w-md rounded-card border border-border bg-card p-card-lg shadow-vp-sm">
          <AgeGateForm />
        </section>
      </main>
    </div>
  )
}
