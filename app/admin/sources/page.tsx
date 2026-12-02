import Link from 'next/link'
import { redirect } from 'next/navigation'
import { auth } from '@/auth'
import { prisma } from '@/lib/prisma'
import { DUPLICATE_THRESHOLDS } from '@/lib/event-identity'
import { SOURCE_REGISTER, type RegisterStatus } from '@/lib/sources/register'
import { Surface } from '@/components/ui/surface'
import { AdminHeader, AdminSection, AdminTableShell, adminRow, adminTd, adminTh } from '@/components/admin/admin-ui'

export const dynamic = 'force-dynamic'
export const metadata = { title: 'Event sources', robots: { index: false }, openGraph: { title: 'Event sources · VibePeep' } }

const STATUS_LABEL: Record<RegisterStatus, string> = {
  integrated: 'Integrated',
  partial: 'Partially integrated',
  queued: 'Queued',
  recommended: 'Recommended',
  permission: 'Needs permission',
  unsuitable: 'Not suitable',
}

export default async function AdminSourcesPage() {
  const session = await auth()
  if (!session?.user) redirect('/login?next=/admin/sources')
  if ((session.user as { role?: string }).role !== 'ADMIN') {
    return (
      <main className="max-w-xl mx-auto px-4 py-20 text-center">
        <h1 className="font-display text-2xl font-bold mb-2">Admins only</h1>
        <p className="text-muted-foreground">Source health is for the site owner.</p>
      </main>
    )
  }

  let freshness: { upcoming: number; stale: number; conflicts: number; lastRefresh: string | null } | null = null
  try {
    const today = new Date()
    today.setUTCHours(0, 0, 0, 0)
    const staleBefore = new Date(Date.now() - 14 * 86400000)
    const [upcoming, stale, conflicts, lastRefresh] = await Promise.all([
      prisma.event.count({ where: { date: { gte: today }, duplicateOfId: null, deletedAt: null, status: 'SCHEDULED' } }),
      prisma.event.count({
        where: {
          date: { gte: today },
          duplicateOfId: null,
          deletedAt: null,
          status: 'SCHEDULED',
          OR: [{ lastVerifiedAt: null }, { lastVerifiedAt: { lt: staleBefore } }],
        },
      }),
      prisma.event.count({ where: { duplicateOfId: null, deletedAt: null, materialConflict: { not: null } } }),
      prisma.refreshLog.findFirst({ where: { status: 'completed' }, orderBy: { endedAt: 'desc' }, select: { endedAt: true } }),
    ])
    freshness = { upcoming, stale, conflicts, lastRefresh: lastRefresh?.endedAt?.toISOString() ?? null }
  } catch {
    freshness = null
  }

  let alerts: { id: string; kind: string; source: string; detail: string | null; createdAt: Date }[] = []
  let reviews: { id: string; action: string; detail: string | null; createdAt: Date }[] = []
  let alertNote: string | null = null
  try {
    const [alertRows, reviewRows] = await Promise.all([
      prisma.dataQualityAlert.findMany({ orderBy: { createdAt: 'desc' }, take: 40 }),
      prisma.qualityAudit.findMany({
        where: { action: { in: ['DUPLICATE_MERGED', 'DUPLICATE_FLAGGED', 'DUPLICATE_REVIEW', 'TIME_CONFLICT'] } },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: { id: true, action: true, detail: true, createdAt: true },
      }),
    ])
    alerts = alertRows
    reviews = reviewRows
  } catch {
    alertNote = 'Quality alerts appear after prisma/sql/20261103_source_identity.sql is applied. The register below does not need that migration.'
  }

  return (
    <main className="vp-page-top pb-10">
      <AdminHeader
        title="Sources"
        lede={<>Duplicate links need a score of {DUPLICATE_THRESHOLDS.auto} with a strong id, or {DUPLICATE_THRESHOLDS.corroborate} with a second agreeing fact. An empty feed raises an alert and does not delete listings.</>}
      />

      <AdminSection title="Freshness">
        <Surface>
        {!freshness && <p className="text-sm text-muted-foreground">Freshness counts could not be loaded.</p>}
        {freshness && (
          <ul className="space-y-1 text-sm text-muted-foreground">
            <li>Last finished refresh: {freshness.lastRefresh ?? 'none stored'}. Refreshes are periodic, not live.</li>
            <li>{freshness.stale.toLocaleString('en-AU')} of {freshness.upcoming.toLocaleString('en-AU')} upcoming scheduled listings have not been re-checked in 14 days.</li>
            <li>{freshness.conflicts.toLocaleString('en-AU')} listings have a source disagreement waiting on review.</li>
            <li>An empty or failed feed does not cancel listings that are already stored.</li>
          </ul>
        )}
        </Surface>
      </AdminSection>

      <div className="grid items-start gap-x-6 xl:grid-cols-2">
      <AdminSection title="Alerts">
        <Surface>
        {alertNote && <p className="text-sm text-muted-foreground">{alertNote}</p>}
        {!alertNote && alerts.length === 0 && <p className="text-sm text-muted-foreground">No data-quality alerts stored.</p>}
        {alerts.length > 0 && (
          <ul className="space-y-3">
            {alerts.map((row) => (
              <li key={row.id} className="text-sm">
                <p className="font-medium">{row.source} · {row.kind}</p>
                <p className="text-muted-foreground">{row.detail}</p>
                <p className="text-xs text-muted-foreground">{row.createdAt.toISOString()}</p>
              </li>
            ))}
          </ul>
        )}
        </Surface>
      </AdminSection>

      <AdminSection title="Recent duplicate decisions">
        <Surface>
        {reviews.length === 0 && <p className="text-sm text-muted-foreground">None in the latest quality audits.</p>}
        {reviews.length > 0 && (
          <ul className="space-y-3">
            {reviews.map((row) => (
              <li key={row.id} className="text-sm">
                <p className="font-medium">{row.action}</p>
                <p className="text-muted-foreground">{row.detail}</p>
              </li>
            ))}
          </ul>
        )}
        </Surface>
      </AdminSection>
      </div>

      <AdminSection title="Source register">
        <AdminTableShell>
          <caption className="sr-only">National event source register</caption>
          <thead>
            <tr>
              <th scope="col" className={adminTh}>Source</th>
              <th scope="col" className={adminTh}>Status</th>
              <th scope="col" className={adminTh}>Decision</th>
              <th scope="col" className={adminTh}>Why</th>
            </tr>
          </thead>
          <tbody>
            {SOURCE_REGISTER.map((row) => (
              <tr key={row.id} className={adminRow}>
                <th scope="row" className={`${adminTd} font-medium`}>
                  <Link href={row.website} className="underline" rel="noreferrer">{row.name}</Link>
                  <span className="block font-normal text-muted-foreground">{row.coverage}</span>
                </th>
                <td className={adminTd}>{STATUS_LABEL[row.status]}</td>
                <td className={adminTd}>{row.decision}</td>
                <td className={`${adminTd} text-muted-foreground`}>{row.reason}</td>
              </tr>
            ))}
          </tbody>
        </AdminTableShell>
      </AdminSection>
    </main>
  )
}
