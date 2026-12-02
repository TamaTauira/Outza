'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { LOCAL_FLAG_LABEL, LOCAL_SOURCES, localCategoryLabel, fmtTime } from '@/lib/local-shared'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/surface'
import {
  AdminBadge,
  AdminEmpty,
  AdminHeader,
  AdminSection,
  AdminTableShell,
  adminRow,
  adminTd,
  adminTh,
} from '@/components/admin/admin-ui'

type L = { id: string; title: string; category: string; description: string; address: string; suburb: string; postcode: string; city: string; startDate: string; startTime: string; endTime: string; schedule: string; organiserName: string; contactEmail: string; websiteUrl: string | null; flags: string[]; reviewNote: string | null; addressVerified: boolean; reportCount: number; userId: string | null; createdAt: string }

export function LocalAdminClient() {
  const [data, setData] = useState<{ pending: L[]; recent: L[] } | null>(null)
  const load = useCallback(() => { fetch('/api/admin/local').then((r) => r.json()).then(setData).catch((e) => { console.error(e); toast.error('Could not load') }) }, [])
  useEffect(load, [load])
  const act = async (id: string, action: string) => {
    const res = await fetch('/api/admin/local', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, action }) })
    if (res.ok) { toast.success('Updated'); load() } else toast.error('Failed')
  }
  const Card = ({ l, pending }: { l: L; pending: boolean }) => (
    <Surface pad="sm" className="space-y-2">
      <p className="font-semibold">{l.title} <span className="font-normal text-muted-foreground text-sm">· {localCategoryLabel(l.category)} · {l.city}</span></p>
      <p className="text-sm text-muted-foreground">{l.address}, {l.suburb} {l.postcode} {l.addressVerified ? '✓ address checked' : '⚠ address not checked'} · {l.schedule} from {l.startDate} · {fmtTime(l.startTime)}–{fmtTime(l.endTime)}</p>
      <p className="text-sm whitespace-pre-wrap">{l.description}</p>
      <p className="text-xs text-muted-foreground">{l.organiserName} · {l.contactEmail} · {l.userId ? 'account' : 'no account'}{l.websiteUrl ? ` · ${l.websiteUrl}` : ''}{l.reportCount ? ` · ${l.reportCount} reports` : ''}</p>
      {l.flags.length > 0 && <div className="flex flex-wrap gap-1">{l.flags.map((f) => <AdminBadge key={f} tone="warn">{LOCAL_FLAG_LABEL[f] ?? f}</AdminBadge>)}</div>}
      {l.reviewNote && <p className="text-xs text-muted-foreground">{l.reviewNote}</p>}
      <div className="flex gap-2 pt-1">
        {pending && <Button type="button" size="sm" onClick={() => act(l.id, 'APPROVE')}>Approve</Button>}
        {pending && <Button type="button" size="sm" variant="outline" onClick={() => act(l.id, 'REJECT')}>Reject</Button>}
        {!pending && <Button type="button" size="sm" variant="outline" onClick={() => act(l.id, 'REMOVE')}>Take down</Button>}
      </div>
    </Surface>
  )
  return (
    <main className="vp-page-top pb-10">
      <AdminHeader title="Local" lede="Community submissions flagged by duplicate, address, spam or content checks, plus visitor reports." />
      <AdminSection title={`Waiting for review (${data?.pending.length ?? '…'})`}>
        {data && !data.pending.length && <AdminEmpty>Nothing waiting.</AdminEmpty>}
        <div className="grid items-start gap-3 xl:grid-cols-2">{data?.pending.map((l) => <Card key={l.id} l={l} pending />)}</div>
      </AdminSection>
      <AdminSection title="Recently live">
        <div className="grid items-start gap-3 xl:grid-cols-2">{data?.recent.map((l) => <Card key={l.id} l={l} pending={false} />)}</div>
      </AdminSection>
      <AdminSection title="Inventory sources" lede="None of these is imported. Each needs a partnership, licence or approved reuse first; never bulk-copy listings or photos.">
        <AdminTableShell>
          <thead><tr><th className={adminTh}>Source</th><th className={adminTh}>Best for</th><th className={adminTh}>Status</th></tr></thead>
          <tbody>
            {LOCAL_SOURCES.map((s) => (
              <tr key={s.name} className={adminRow}>
                <td className={`${adminTd} font-semibold`}>{s.name}</td>
                <td className={`${adminTd} text-muted-foreground`}>{s.bestFor}</td>
                <td className={adminTd}>{s.status}</td>
              </tr>
            ))}
          </tbody>
        </AdminTableShell>
      </AdminSection>
    </main>
  )
}
