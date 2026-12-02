'use client'

import { useEffect, useState } from 'react'
import { Surface } from '@/components/ui/surface'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { AdminEmpty, AdminHeader, AdminSection, AdminStat } from '@/components/admin/admin-ui'
import type { OpsPageData } from '@/lib/ops/admin-data'
import type { Thresholds } from '@/lib/ops/types'

const when = (iso: string) => new Date(iso).toLocaleString('en-AU', {
  timeZone: 'Australia/Sydney',
  day: 'numeric',
  month: 'short',
  hour: 'numeric',
  minute: '2-digit',
})

const THRESHOLD_FIELDS: { key: keyof Thresholds; label: string; hint: string }[] = [
  { key: 'duplicateLink', label: 'Link duplicates at', hint: 'Similarity at or above this links the row.' },
  { key: 'duplicateDismiss', label: 'Dismiss duplicates at', hint: 'Similarity at or below this leaves both public.' },
  { key: 'timeConflict', label: 'Time conflict confidence', hint: 'Below this, the item waits for Monday.' },
  { key: 'heldApprove', label: 'Publish a held listing at', hint: 'Model confidence required to show an ordinary listing.' },
]

export function OpsAdminClient() {
  const [data, setData] = useState<OpsPageData | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [thresholds, setThresholds] = useState<Thresholds | null>(null)

  useEffect(() => {
    let cancel = false
    const decided = new URLSearchParams(window.location.search).get('decided')
    const url = decided ? `/api/admin/ops?decided=${encodeURIComponent(decided)}` : '/api/admin/ops'
    fetch(url).then(async (res) => {
      const json = await res.json().catch(() => null)
      if (!res.ok) throw new Error(json?.error ?? 'Could not load')
      return json as OpsPageData
    }).then((page) => {
      if (cancel) return
      setData(page)
      setThresholds(page.thresholds)
    }).catch((err) => {
      if (!cancel) setError(err instanceof Error ? err.message : 'Could not load')
    })
    return () => { cancel = true }
  }, [])

  async function post(body: Record<string, unknown>, key: string) {
    setBusy(key)
    setError('')
    try {
      const res = await fetch('/api/admin/ops', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Could not save')
      if (json.page) {
        setData(json.page)
        setThresholds(json.page.thresholds)
        // Keep the address bar pointing at the latest decided item, so a
        // reload shows that one — not the item the owner arrived on.
        if (body.action === 'decide' && typeof body.id === 'string') {
          const url = new URL(window.location.href)
          url.searchParams.set('decided', body.id)
          window.history.replaceState(null, '', url)
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save')
    } finally {
      setBusy(null)
    }
  }

  return (
    <main className="vp-page-top pb-16">
      <AdminHeader
        title="Operations"
        lede="Bots decide the clear cases and write down why. You get one email on Monday at 9:00 am AEDT when something is left. Every decision can be undone for 30 days. Nothing is deleted."
      />

      {error ? <p className="mt-6 text-sm text-destructive" role="alert">{error}</p> : null}
      {!data || !thresholds ? (
        <p className="mt-10 text-sm text-muted-foreground">{error ? '' : 'Loading decisions.'}</p>
      ) : (
      <>
      <section className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-3" aria-label="This week">
        <AdminStat label="Waiting on you" value={data.openDigest.toLocaleString('en-AU')} />
        <AdminStat label="Bots handled" value={data.handledWeek.toLocaleString('en-AU')} note="Last 7 days" />
        <AdminStat label="Undone" value={data.undone.toLocaleString('en-AU')} note="All time" />
      </section>

      <AdminSection
        title="Waiting on you"
        lede={<>Oldest first. Deciding here does exactly what the email buttons do, and the item leaves the list.
          {data.openDigest > data.queue.length ? ` Showing the oldest ${data.queue.length} of ${data.openDigest.toLocaleString('en-AU')}.` : ''}</>}
      >
        {data.decidedItem && data.decidedItem.status !== 'OPEN' ? (
          <Surface tone="muted">
            <p className="text-sm font-semibold">
              {data.decidedItem.status === 'APPROVED' ? '✓ Approved' : '✕ Declined'}
            </p>
            <p className="mt-1 whitespace-pre-wrap text-sm leading-snug">{data.decidedItem.summary}</p>
            {data.decidedItem.resolvedAt ? (
              <p className="mt-1 text-xs text-muted-foreground tabular-nums">Decided {when(data.decidedItem.resolvedAt)} AEDT · undo it from Recent decisions below</p>
            ) : null}
          </Surface>
        ) : null}
        {data.queue.length === 0 ? (
          <AdminEmpty>Nothing is waiting. The next Monday email only goes out when something is left for you.</AdminEmpty>
        ) : (
          <ul className="divide-y divide-border">
            {data.queue.map((item) => (
              <li key={item.id} className="py-4">
                <p className="whitespace-pre-wrap text-sm leading-snug">{item.summary}</p>
                <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                  {item.kind.replace(/_/g, ' ').toLowerCase()} · queued {when(item.createdAt)} AEDT · {Math.round(item.confidence * 100)}% sure
                </p>
                <div className="mt-3 flex gap-2">
                  <Button
                    type="button"
                    disabled={busy === item.id}
                    onClick={() => post({ action: 'decide', id: item.id, decision: 'approve' }, item.id)}
                  >
                    Approve
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={busy === item.id}
                    onClick={() => post({ action: 'decide', id: item.id, decision: 'decline' }, item.id)}
                  >
                    Decline
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </AdminSection>

      {data.sample.length > 0 && (
        <AdminSection
          title="Spot-check"
          lede="A random sample of this week's bot decisions, drawn the same way as the sample in the Monday email. If one looks wrong, undo it."
        >
          <ul className="divide-y divide-border">
            {data.sample.map((row) => (
              <li key={row.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  {row.subject ? <p className="text-sm font-semibold leading-snug">{row.subject}</p> : null}
                  <p className="text-sm leading-snug">{row.reason}</p>
                  <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                    {when(row.createdAt)} AEDT · {row.kind.replace(/_/g, ' ').toLowerCase()} · {row.action} · {Math.round(row.confidence * 100)}%
                  </p>
                </div>
                {row.undoable ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy === row.id}
                    onClick={() => post({ action: 'undo', id: row.id }, row.id)}
                    className="shrink-0"
                  >
                    Undo
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </AdminSection>
      )}

      <div className="grid items-start gap-x-10 xl:grid-cols-2">
        <AdminSection title="Rules" lede="On by default. Turning one off leaves those items for the Monday email.">
          <Surface className="divide-y divide-border px-0 py-0">
            {data.rules.map((rule) => (
              <div key={rule.key} className="flex items-center justify-between gap-4 px-4 py-3.5 sm:px-5">
                <span className="text-sm">{rule.label}</span>
                <Switch
                  checked={rule.enabled}
                  disabled={busy === rule.key}
                  aria-label={rule.label}
                  onCheckedChange={(enabled) => post({ action: 'settings', key: rule.key, enabled }, rule.key)}
                />
              </div>
            ))}
          </Surface>
        </AdminSection>

        <AdminSection title="Confidence">
          <Surface className="space-y-5">
            {THRESHOLD_FIELDS.map((field) => (
              <label key={field.key} className="block">
                <span className="text-sm">{field.label}</span>
                <span className="mt-0.5 block text-sm text-muted-foreground">{field.hint}</span>
                <input
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  inputMode="decimal"
                  value={thresholds[field.key]}
                  onChange={(event) => setThresholds({ ...thresholds, [field.key]: Number(event.target.value) })}
                  className="mt-2 h-11 w-28 rounded-xl border border-border bg-background px-3 text-base tabular-nums"
                />
              </label>
            ))}
            <Button
              type="button"
              disabled={busy === 'thresholds'}
              onClick={() => post({ action: 'settings', key: 'thresholds', thresholds }, 'thresholds')}
            >
              Save thresholds
            </Button>
          </Surface>
        </AdminSection>
      </div>

      {data.byKind.length > 0 && (
        <AdminSection title="By kind">
          <ul className="flex flex-wrap gap-2">
            {data.byKind.map((row) => (
              <li key={row.kind} className="rounded-full border border-border px-3 py-1.5 text-sm tabular-nums">
                {row.kind.replace(/_/g, ' ').toLowerCase()} · {row.count}
              </li>
            ))}
          </ul>
        </AdminSection>
      )}

      <AdminSection title="Recent decisions" lede="The latest 50. Undo puts the listing back the way it was.">
        {data.decisions.length === 0 ? (
          <AdminEmpty>No decisions yet. The next quality run will start on new items only. The older backlog stays in the dry-run report.</AdminEmpty>
        ) : (
          <ul className="divide-y divide-border">
            {data.decisions.map((row) => (
              <li key={row.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <p className="text-sm leading-snug">{row.reason}</p>
                  <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                    {when(row.createdAt)} AEDT · {row.actor} · {Math.round(row.confidence * 100)}% · {row.action}
                    {row.undoneAt ? ' · undone' : ''}
                  </p>
                </div>
                {row.undoable ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy === row.id}
                    onClick={() => post({ action: 'undo', id: row.id }, row.id)}
                    className="shrink-0"
                  >
                    Undo
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </AdminSection>
      </>
      )}
    </main>
  )
}
