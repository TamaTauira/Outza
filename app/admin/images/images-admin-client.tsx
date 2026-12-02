'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { EventImage } from '@/components/event-image'
import type { ClientImage } from '@/lib/images/spec'
import { Button } from '@/components/ui/button'
import { Surface } from '@/components/ui/surface'
import {
  AdminHeader,
  AdminSection,
  AdminStat,
  AdminTableShell,
  adminInputClass,
  adminRow,
  adminTd,
  adminTdNum,
  adminTh,
  adminThNum,
} from '@/components/admin/admin-ui'

interface AdminEvent {
  id: string; title: string; date: string; source: string; imageUrl: string | null; imageLocked: boolean
  imageAsset: (ClientImage & { id: string; note: string | null; score: any; enhanced: boolean; sourceUrl: string }) | null
}
interface Stats {
  status: Record<string, number>; noImage: number; review: AdminEvent[]
  localReview?: { id: string; title: string; organiserName: string; contactEmail: string; imageAsset: { status: string; note: string | null; width: number | null } | null }[]
  totals: Record<string, number | null>
  runs: { id: string; startedAt: string; endedAt: string | null; trigger: string; processed: number; ok: number; enhanced: number; rejected: number; review: number; failed: number; cached: number; unchanged: number }[]
}

function EventRow({ ev, onChange }: { ev: AdminEvent; onChange: (e: AdminEvent) => void }) {
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const act = async (action: string, extra: Record<string, string> = {}) => {
    setBusy(true)
    try {
      const res = await fetch('/api/admin/images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, eventId: ev.id, ...extra }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(d?.error ?? 'Failed'); return }
      if (d.result) toast.success(`Result: ${d.result.outcome}${d.result.note ? ` - ${d.result.note}` : ''}`)
      else toast.success('Done')
      if (d.event) onChange(d.event)
      else if (action === 'unlock') onChange({ ...ev, imageLocked: false })
      setUrl('')
    } catch (e: any) {
      console.error(e)
      toast.error('Request failed')
    } finally { setBusy(false) }
  }
  const a = ev.imageAsset
  return (
    <div className="flex flex-col sm:flex-row gap-4 py-4">
      <div className="relative w-full sm:w-48 aspect-[4/3] rounded-xl overflow-hidden bg-muted shrink-0">
        <EventImage key={a?.id ?? 'none'} image={a} src={ev.imageUrl} kind="card" alt={ev.title} sizes="192px" compact />
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        <a href={`/events/${ev.id}`} className="font-semibold hover:underline line-clamp-1">{ev.title}</a>
        <p className="text-xs text-muted-foreground">
          {ev.date.slice(0, 10)} · {ev.source} · {a ? `${a.status}${a.width ? ` · ${a.width}×${a.height}` : ''}${a.enhanced ? ' · enhanced' : ''}` : 'not imported'}{ev.imageLocked ? ' · manually set' : ''}
        </p>
        {a?.note && <p className="text-xs text-amber-600 dark:text-amber-400">{a.note}</p>}
        {a?.score && <p className="text-xs font-mono text-muted-foreground">sharpness {a.score.sharpness ?? '-'} · blockiness {a.score.blockiness ?? '-'} · score {a.score.overall ?? '-'}{a.score.integrity ? ` · PSNR ${a.score.integrity.psnr}` : ''}</p>}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => act('regenerate')}>Re-import &amp; process</Button>
          {ev.imageLocked && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => act('unlock')}>Let source manage</Button>}
        </div>
        <div className="flex gap-2 pt-1">
          <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Official image link from the organiser" className="min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-sm" />
          <Button type="button" size="sm" disabled={busy || !url.trim()} onClick={() => act('replace', { url })}>Replace</Button>
        </div>
      </div>
    </div>
  )
}

export function ImagesAdminClient() {
  const [stats, setStats] = useState<Stats | null>(null)
  const [lookupId, setLookupId] = useState('')
  const [looked, setLooked] = useState<AdminEvent | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/images', { cache: 'no-store' })
      if (res.ok) setStats(await res.json())
      else toast.error('Could not load image stats')
    } catch (e) { console.error(e) }
  }, [])
  useEffect(() => { load() }, [load])

  const runPass = async () => {
    const res = await fetch('/api/admin/images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'run', limit: 200 }) })
    if (res.ok) toast.success('Image pass started in the background - refresh stats in a few minutes')
    else toast.error('Could not start the pass')
  }
  const lookup = async () => {
    const res = await fetch('/api/admin/images', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'lookup', eventId: lookupId }) })
    const d = await res.json().catch(() => ({}))
    if (res.ok) setLooked(d.event)
    else toast.error(d?.error ?? 'Event not found')
  }
  const updateReview = (e: AdminEvent) => setStats((s) => (s ? { ...s, review: s.review.map((r) => (r.id === e.id ? e : r)) } : s))

  const t = stats?.totals ?? {}
  return (
    <main className="vp-page-top pb-10">
      <AdminHeader
        title="Images"
        lede="Source artwork is imported at the highest available resolution, checked, upscaled only when needed and checked against the original."
        actions={<>
          <Button type="button" variant="outline" onClick={load}>Refresh stats</Button>
          <Button type="button" onClick={runPass}>Run image pass</Button>
        </>}
      />

      <section className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8" aria-label="Image status">
        {['OK', 'ENHANCED', 'LOW_RES', 'REVIEW', 'FAILED', 'PENDING'].map((k) => (
          <AdminStat key={k} label={k.replace('_', ' ')} value={stats?.status?.[k] ?? 0} />
        ))}
        <AdminStat label="No source image" value={stats?.noImage ?? 0} />
        <AdminStat label="Enhancements rejected" value={t.rejected ?? 0} note={`AI cost to date: $${(t.costUsd ?? 0).toFixed(2)}`} />
      </section>

      <AdminSection title="Find an event">
        <Surface>
          <div className="flex gap-2">
            <input value={lookupId} onChange={(e) => setLookupId(e.target.value)} placeholder="Event link or ID" className={adminInputClass} />
            <Button type="button" disabled={!lookupId.trim()} onClick={lookup}>Look up</Button>
          </div>
          {looked && <EventRow ev={looked} onChange={setLooked} />}
        </Surface>
      </AdminSection>

      <AdminSection title="Needs review" lede="Upcoming events whose source image is too small, soft or unavailable. Ask the organiser for better artwork and paste it here.">
        <Surface>
          <div className="divide-y divide-border">
            {stats?.review?.length ? stats.review.map((ev) => <EventRow key={ev.id} ev={ev} onChange={updateReview} />) : <p className="text-sm text-muted-foreground py-4">Nothing to review.</p>}
          </div>
        </Surface>
      </AdminSection>

      <AdminSection title="VibePeep Local photos to check" lede="Organiser-uploaded photos that are small, soft or couldn't be enhanced safely. The original is still shown. Email the organiser for a better image.">
        <Surface>
          <div className="divide-y divide-border">
            {stats?.localReview?.length ? stats.localReview.map((l) => (
              <div key={l.id} className="py-2 text-sm flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">{l.title}</span>
                <span className="text-xs font-mono uppercase text-muted-foreground">{l.imageAsset?.status}{l.imageAsset?.width ? ` · ${l.imageAsset.width}px` : ''}</span>
                {l.imageAsset?.note && <span className="text-xs text-muted-foreground">{l.imageAsset.note}</span>}
                <a className="text-xs text-primary underline ml-auto" href={`mailto:${l.contactEmail}?subject=${encodeURIComponent(`A better photo for ${l.title} on VibePeep Local`)}`}>Email {l.organiserName}</a>
              </div>
            )) : <p className="text-sm text-muted-foreground py-4">Nothing to check.</p>}
          </div>
        </Surface>
      </AdminSection>

      <AdminSection title="Recent runs">
        <AdminTableShell>
          <thead><tr>{['Started', 'Trigger', 'Processed', 'OK', 'Enhanced', 'Rejected', 'Review', 'Failed', 'Cached', 'Unchanged'].map((h, i) => <th key={h} className={i < 2 ? adminTh : adminThNum}>{h}</th>)}</tr></thead>
          <tbody>
            {stats?.runs?.map((r) => (
              <tr key={r.id} className={adminRow}>
                <td className={`${adminTd} whitespace-nowrap`}>{r.startedAt.slice(0, 16).replace('T', ' ')} UTC</td>
                <td className={adminTd}>{r.trigger}</td><td className={adminTdNum}>{r.processed}</td><td className={adminTdNum}>{r.ok}</td><td className={adminTdNum}>{r.enhanced}</td>
                <td className={adminTdNum}>{r.rejected}</td><td className={adminTdNum}>{r.review}</td><td className={adminTdNum}>{r.failed}</td><td className={adminTdNum}>{r.cached}</td><td className={adminTdNum}>{r.unchanged}</td>
              </tr>
            ))}
          </tbody>
        </AdminTableShell>
        {!stats?.runs?.length && <p className="mt-3 text-sm text-muted-foreground">No runs yet - one starts automatically after each event refresh.</p>}
      </AdminSection>
    </main>
  )
}
