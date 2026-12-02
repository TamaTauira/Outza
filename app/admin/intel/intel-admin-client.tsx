'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Loader2, Play } from 'lucide-react'
import { INTEL_SOURCES, type SourceKey } from '@/lib/intel/sources'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/surface'
import {
  AdminHeader,
  AdminSection,
  AdminTableShell,
  adminRow,
  adminTd,
  adminTdNum,
  adminTh,
  adminThNum,
} from '@/components/admin/admin-ui'

type Src = { key: SourceKey; status: string; lastCheckedAt: string | null; lastSuccessAt: string | null; latestPeriod: string | null; obsCount: number; lastError: string | null; failCount: number }
type Job = { id: string; source: string; trigger: string; status: string; startedAt: string; rows: number; message: string | null }
const when = (d: string | null) => (d ? new Date(d).toLocaleString('en-AU', { timeZone: 'Australia/Sydney', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : 'never')

export function IntelAdminClient() {
  const [sources, setSources] = useState<Src[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [busy, setBusy] = useState('')
  const load = useCallback(async () => {
    try { const d = await fetch('/api/admin/intel').then((r) => r.json()); setSources(d.sources ?? []); setJobs(d.jobs ?? []) } catch (e) { console.error('[admin intel]', e) }
  }, [])
  useEffect(() => { load() }, [load])
  const run = async (source: SourceKey) => {
    setBusy(source)
    try {
      const r = await fetch('/api/admin/intel', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ source }) })
      const d = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(d?.error ?? `HTTP ${r.status}`)
      toast(`${INTEL_SOURCES[source].name}: ${d.status}${d.message ? ` (${d.message})` : ''}`)
    } catch (e) { console.error('[admin intel run]', e); toast.error(e instanceof Error ? e.message : 'Run failed') } finally { setBusy(''); load() }
  }
  const byKey = new Map(sources.map((s) => [s.key, s]))

  return (
    <main className="vp-page-top pb-10">
      <AdminHeader title="Intelligence" lede="Official public data only. Each source runs on its own schedule (checked hourly). A failed import keeps the last good data." />
      <AdminSection title="Sources">
        <AdminTableShell>
          <thead><tr><th className={adminTh}>Source</th><th className={adminTh}>Status</th><th className={adminTh}>Last success</th><th className={adminTh}>Latest data</th><th className={adminThNum}>Rows</th><th className={adminTh} /></tr></thead>
          <tbody>
            {(Object.keys(INTEL_SOURCES) as SourceKey[]).map((k) => {
              const s = byKey.get(k), d = INTEL_SOURCES[k]
              return (
                <tr key={k} className={adminRow}>
                  <td className={adminTd}><b>{d.name}</b><span className="block text-xs text-muted-foreground">{d.scheduleLabel}</span></td>
                  <td className={adminTd}>{s?.status ?? 'never_run'}{s?.lastError && <span className="block text-xs text-muted-foreground max-w-xs">{s.lastError}</span>}</td>
                  <td className={adminTd}>{when(s?.lastSuccessAt ?? null)}</td>
                  <td className={adminTd}>{s?.latestPeriod ?? '—'}</td>
                  <td className={adminTdNum}>{(s?.obsCount ?? 0).toLocaleString('en-AU')}</td>
                  <td className={`${adminTd} text-right`}><Button type="button" size="sm" variant="outline" onClick={() => run(k)} disabled={!!busy}>{busy === k ? <Loader2 className="animate-spin" /> : <Play />}Run Now</Button></td>
                </tr>
              )
            })}
          </tbody>
        </AdminTableShell>
      </AdminSection>
      <AdminSection title="Recent import jobs">
        <Surface pad="sm">
          <ul className="divide-y divide-border">
            {jobs.map((j) => <li key={j.id} className="py-2 text-sm first:pt-0 last:pb-0"><b>{INTEL_SOURCES[j.source as SourceKey]?.name ?? j.source}</b> <span className="text-muted-foreground">· {when(j.startedAt)} · {j.trigger} · {j.status}</span>{j.message && <span className="block text-xs text-muted-foreground">{j.message}</span>}</li>)}
            {!jobs.length && <li className="py-2 text-sm text-muted-foreground">No imports yet.</li>}
          </ul>
        </Surface>
      </AdminSection>
    </main>
  )
}
