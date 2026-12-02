'use client'

import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/surface'
import { AdminSection } from '@/components/admin/admin-ui'

type Payload = {
  claims: Array<{ id: string; status: string; fullName: string; businessEmail: string; roleAtVenue: string | null; riskNote: string | null; evidenceReference: string | null; venue: { name: string; city: string }; user: { email: string } }>
  changes: Array<{ id: string; fieldName: string; proposedValue: string; venue: { name: string } }>
  reports: Array<{ id: string; reason: string; caution: boolean; event: { title: string; status: string }; venue: { name: string } }>
}

export function VenueAdmin() {
  const [data, setData] = useState<Payload | null>(null)
  const load = () => { fetch('/api/admin/venues').then((r) => r.json()).then(setData).catch(() => {}) }
  useEffect(() => { load() }, [])

  const act = async (body: object) => {
    const res = await fetch('/api/admin/venues', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    if (!res.ok) { toast.error('Could not save that'); return }
    load()
  }

  if (!data) return <p className="mt-8 text-sm text-muted-foreground">Loading…</p>
  return (
    <div className="grid items-start gap-x-6 xl:grid-cols-3">
      <AdminSection title="Claims and disputes">
        {!data.claims.length && <p className="text-sm text-muted-foreground">None waiting.</p>}
        <div className="space-y-3">
          {data.claims.map((claim) => (
            <Surface key={claim.id} pad="sm" className="min-w-0 text-sm">
              <p className="font-medium">{claim.venue.name}, {claim.venue.city}</p>
              <p className="break-words">{claim.fullName} · {claim.businessEmail} · {claim.status}</p>
              {claim.roleAtVenue && <p className="break-words text-muted-foreground">{claim.roleAtVenue}</p>}
              {claim.riskNote && <p className="break-words text-muted-foreground">{claim.riskNote}</p>}
              <div className="mt-3 flex gap-2">
                <Button type="button" size="sm" onClick={() => act({ kind: 'claim', id: claim.id, action: 'approve' })}>Approve</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => act({ kind: 'claim', id: claim.id, action: 'reject' })}>Reject</Button>
              </div>
            </Surface>
          ))}
        </div>
      </AdminSection>
      <AdminSection title="Identity changes">
        {!data.changes.length && <p className="text-sm text-muted-foreground">None waiting.</p>}
        <div className="space-y-3">
          {data.changes.map((change) => (
            <Surface key={change.id} pad="sm" className="text-sm">
              <p>{change.venue.name} · {change.fieldName}</p>
              <p className="text-muted-foreground break-words">{change.proposedValue}</p>
              <div className="mt-3 flex gap-2">
                <Button type="button" size="sm" onClick={() => act({ kind: 'change', id: change.id, action: 'approve' })}>Apply</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => act({ kind: 'change', id: change.id, action: 'reject' })}>Reject</Button>
              </div>
            </Surface>
          ))}
        </div>
      </AdminSection>
      <AdminSection title="Event reports from venues">
        {!data.reports.length && <p className="text-sm text-muted-foreground">None waiting.</p>}
        <div className="space-y-3">
          {data.reports.map((report) => (
            <Surface key={report.id} pad="sm" className="min-w-0 text-sm">
              <p className="break-words">{report.venue.name} reported {report.event.title}</p>
              <p className="break-words text-muted-foreground">{report.reason} · listing status {report.event.status}{report.caution ? ' · caution on the public page' : ''}</p>
              <div className="mt-3 flex gap-2">
                <Button type="button" size="sm" onClick={() => act({ kind: 'report', id: report.id, action: 'resolve' })}>Resolve</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => act({ kind: 'report', id: report.id, action: 'dismiss' })}>Dismiss</Button>
              </div>
            </Surface>
          ))}
        </div>
      </AdminSection>
    </div>
  )
}
