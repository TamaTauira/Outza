'use client'

import { useEffect, useState } from 'react'
import { Flag, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { useSession } from 'next-auth/react'
import { REPORT_REASONS } from '@/lib/trust-shared'

const field = 'h-control w-full rounded-control border border-border bg-background px-3 text-base focus:outline-none focus:ring-2 focus:ring-primary/40'

/** “Report this listing” on a VibePeep Local listing page — the same form, reasons and
 *  signed-out behaviour as “Report incorrect details” on the event page. */
export function LocalListingReportControl({ listing }: { listing: { id: string; title: string } }) {
  const { data: session } = useSession() || {}
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [report, setReport] = useState({ reason: '', details: '', email: '' })

  useEffect(() => { if (window.location.hash === '#report') setOpen(true) }, [])

  const setOpenAndHash = (next: boolean) => {
    setOpen(next)
    window.history.replaceState(null, '', next ? '#report' : window.location.pathname + window.location.search)
    if (next) setTimeout(() => document.getElementById('local-listing-report')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }), 50)
  }

  const sendReport = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!report.reason) { toast.error('Please choose what is wrong.'); return }
    setBusy(true)
    try {
      const res = await fetch(`/api/local/${listing.id}/report`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(report) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) { toast.error(d?.error ?? 'Oops, that one didn’t land. Give it another go.'); return }
      toast.success('Thanks, our team will review this listing.')
      setOpenAndHash(false)
      setReport({ reason: '', details: '', email: '' })
    } catch (err) {
      console.error(err); toast.error('Oops, that one didn’t land. Give it another go.')
    } finally { setBusy(false) }
  }

  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpenAndHash(!open)} className="shrink-0 inline-flex items-center gap-1.5 h-9 px-3 rounded-md border border-border text-sm hover:bg-muted">
        <Flag className="w-4 h-4" />{open ? 'Close' : 'Report this listing'}
      </button>
      {open && (
        <section id="local-listing-report" aria-label="Report this listing" className="w-full rounded-xl bg-card p-5 shadow-md ring-1 ring-border text-left">
          <div className="mb-3 flex items-start justify-between gap-3">
            <div>
              <h3 className="font-semibold text-base">Report this listing</h3>
              <p className="text-muted-foreground mt-1">Tell us what’s wrong with “{listing.title}”. Our team reviews every report.</p>
            </div>
            <button type="button" aria-label="Close" onClick={() => setOpenAndHash(false)} className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
          </div>
          <form onSubmit={sendReport} className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2" role="radiogroup" aria-label="What is wrong">
              {REPORT_REASONS.map((r) => (
                <label key={r.key} className={`flex items-center gap-2 rounded-md border px-3 py-2 text-sm cursor-pointer ${report.reason === r.key ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted'}`}>
                  <input type="radio" name="reason" value={r.key} checked={report.reason === r.key} onChange={() => setReport({ ...report, reason: r.key })} className="accent-primary" />{r.label}
                </label>
              ))}
            </div>
            <textarea className={field} rows={3} maxLength={2000} placeholder="What should it say? A link to the correct information helps." value={report.details} onChange={(e) => setReport({ ...report, details: e.target.value })} />
            {!session?.user && <input type="email" className={field} placeholder="Your email (optional, only if you’d like a reply)" value={report.email} onChange={(e) => setReport({ ...report, email: e.target.value })} />}
            <button type="submit" disabled={busy} className="w-full h-10 rounded-md bg-primary text-primary-foreground font-semibold hover:opacity-90 disabled:opacity-60 inline-flex items-center justify-center gap-2">
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}Send report
            </button>
          </form>
        </section>
      )}
    </>
  )
}
