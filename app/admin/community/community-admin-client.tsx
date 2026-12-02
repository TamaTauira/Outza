'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/surface'
import {
  AdminEmpty,
  AdminSection,
  AdminStat,
  AdminTableShell,
  adminRow,
  adminTd,
  adminTdNum,
  adminTh,
  adminThNum,
} from '@/components/admin/admin-ui'

type Snapshot = {
  perSuburb: { city: string; suburb: string | null; category: string | null; count: number }[]
  submitted: number
  approved: number
  approvedRate: number | null
  organic30d: number
  queue: {
    id: string
    title: string
    suburb: string | null
    city: string
    communityKey: string | null
    approvalState: string | null
    submissionState: string | null
    communityFlags: string[]
    status: string
    contactEmail: string | null
    createdAt: string
    _count: { reports: number }
    communityAudits: { id: string; action: string; detail: string | null; createdAt: string }[]
  }[]
}

export function CommunityAdminClient() {
  const [data, setData] = useState<Snapshot | null>(null)
  const load = () => fetch('/api/admin/community').then((r) => r.json()).then(setData).catch(() => toast.error('Could not load the queue'))
  useEffect(() => { load() }, [])
  const act = async (id: string, action: 'approve' | 'reject' | 'remove') => {
    const note = action === 'remove' ? 'Removed from public pages. Audit kept.' : null
    const res = await fetch('/api/admin/community', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, action, note }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { toast.error(json.error ?? 'Could not update'); return }
    toast.success(action === 'remove' ? 'Removed. The listing and its history are still in the database.' : 'Updated')
    load()
  }
  if (!data) return <p className="mt-8 text-sm text-muted-foreground">Loading the queue…</p>
  const rate = data.approvedRate == null ? '—' : `${Math.round(data.approvedRate * 100)}%`
  return (
    <div>
      <section className="mt-8 grid gap-3 sm:grid-cols-3" aria-label="Community totals">
        <AdminStat label="Approved / submitted" value={`${data.approved} / ${data.submitted}`} note={`${rate} approved`} />
        <AdminStat label="Organic entrances, 30 days" value={data.organic30d} />
        <AdminStat label="Suburbs with a live listing" value={data.perSuburb.length} />
      </section>
      <AdminSection title="Live listings by suburb">
        {data.perSuburb.length === 0 ? (
          <AdminEmpty>No approved community listings yet.</AdminEmpty>
        ) : (
          <AdminTableShell>
            <thead><tr><th className={adminThNum}>Listings</th><th className={adminTh}>Category</th><th className={adminTh}>Suburb</th><th className={adminTh}>City</th></tr></thead>
            <tbody>
              {data.perSuburb.slice(0, 30).map((row) => (
                <tr key={`${row.city}-${row.suburb}-${row.category}`} className={adminRow}>
                  <td className={adminTdNum}>{row.count}</td>
                  <td className={adminTd}>{row.category}</td>
                  <td className={adminTd}>{row.suburb || 'Suburb not set'}</td>
                  <td className={adminTd}>{row.city}</td>
                </tr>
              ))}
            </tbody>
          </AdminTableShell>
        )}
      </AdminSection>
      <AdminSection title="Waiting on a person">
        {data.queue.length === 0 ? (
          <AdminEmpty>Queue is clear.</AdminEmpty>
        ) : (
          <div className="grid items-start gap-3 xl:grid-cols-2">
            {data.queue.map((row) => (
              <Surface key={row.id} pad="sm">
                <h3 className="font-semibold">{row.title}</h3>
                <p className="text-sm text-muted-foreground">{row.communityKey} · {row.suburb}, {row.city} · {row.approvalState} · {row.submissionState} · {row._count.reports} reports</p>
                <p className="text-sm text-muted-foreground">Flags: {row.communityFlags.length ? row.communityFlags.join(', ') : 'none'} · {row.contactEmail}</p>
                <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                  {row.communityAudits.map((a) => <li key={a.id}>{a.action}{a.detail ? ` — ${a.detail}` : ''}</li>)}
                </ul>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button type="button" onClick={() => act(row.id, 'approve')}>Approve</Button>
                  <Button type="button" variant="outline" onClick={() => act(row.id, 'reject')}>Reject</Button>
                  <Button type="button" variant="outline" onClick={() => act(row.id, 'remove')}>Remove</Button>
                </div>
              </Surface>
            ))}
          </div>
        )}
      </AdminSection>
    </div>
  )
}
