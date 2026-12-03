'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Loader2, Search } from 'lucide-react'
import { LOCAL_AD, formatAud } from '@/lib/tiers'
import { PAYMENTS_LINE } from '@/lib/payments-mode'
import { LIMITS, LOCAL_AD_KINDS, localAdSlotVisibility, normaliseAddress, normaliseBlurb, normaliseBusinessName, serialiseLocalAdUrl, type LocalAdKind } from '@/lib/local-ads-shared'
import { cn } from '@/lib/utils'
import { PromoterTermsCheck } from '@/components/promoter-terms-check'

const field = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm'

/**
 * The Local recommendation purchase form — restored verbatim from the
 * event-page component (B09 fix round, red Attack 2). H4(e) removed the
 * pitch from consumer EVENT pages, but the deleted form was the only UI
 * caller of /api/local-ads/checkout, so the promoter purchase flow died
 * with it while the dashboard and /promoters still pointed promoters at
 * the deleted button. The form's home is now the promoter surface: the
 * dashboard's Local recommendations tab renders LocalAdBuyPanel (event
 * search + this form). Field counting is exactly the deleted form's:
 * every field counted with the shared normalisers the server uses, no
 * maxLength anywhere, over-limit is an alert + disabled submit.
 */
export function LocalAdBuyForm({ eventId, eventTitle, onDone }: { eventId: string; eventTitle: string; onDone?: () => void }) {
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ kind: 'DINING' as LocalAdKind, businessName: '', blurb: '', address: '', url: '' })
  const [agreePromoterTerms, setAgreePromoterTerms] = useState(false)
  const [testMode, setTestMode] = useState(true)
  const [slotsLeft, setSlotsLeft] = useState<number | null>(null)
  const [youHaveOne, setYouHaveOne] = useState(false)

  useEffect(() => {
    let live = true
    fetch(`/api/local-ads?eventId=${encodeURIComponent(eventId)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => {
        if (!live) return
        setSlotsLeft(d.slotsLeft ?? 0)
        setYouHaveOne(!!d.youHaveOne)
        if (typeof d.testMode === 'boolean') setTestMode(d.testMode)
      })
      .catch((e) => { console.error('Failed to load local ad slots:', e); if (live) setSlotsLeft(0) })
    return () => { live = false }
  }, [eventId])

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!agreePromoterTerms) { toast.error('Tick that you agree to the Promoter Terms.'); return }
    const blurbLength = normaliseBlurb(form.blurb).length
    if (blurbLength < 10 || blurbLength > LIMITS.blurb) { toast.error(`Description must be 10–${LIMITS.blurb} characters`); return }
    const nameLength = normaliseBusinessName(form.businessName).length
    if (nameLength < 2 || nameLength > LIMITS.businessName) { toast.error(`Business name must be 2–${LIMITS.businessName} characters`); return }
    const urlSerialised = serialiseLocalAdUrl(form.url)
    if (urlSerialised !== null && urlSerialised.length > LIMITS.url) { toast.error(`Website or booking link must be ${LIMITS.url} characters or fewer`); return }
    if (normaliseAddress(form.address).length > LIMITS.address) { toast.error(`Address must be ${LIMITS.address} characters or fewer`); return }
    setBusy(true)
    try {
      const res = await fetch('/api/local-ads/checkout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...form, eventId, agreePromoterTerms: true }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error ?? 'Checkout failed')
      if (d.url) { window.location.href = d.url; return }
      toast.success(d.testMode ? 'Your recommendation is on — nothing was charged today.' : 'Your recommendation is live.')
      setForm({ kind: 'DINING', businessName: '', blurb: '', address: '', url: '' })
      setAgreePromoterTerms(false)
      onDone?.()
    } catch (err) {
      console.error('Local ad checkout failed:', err)
      toast.error(err instanceof Error ? err.message : 'Checkout failed')
    } finally { setBusy(false) }
  }

  const slot = localAdSlotVisibility({ adCount: 0, slotsLeft: slotsLeft ?? 0, youHaveOne })
  const blurbOver = normaliseBlurb(form.blurb).length > LIMITS.blurb
  const nameLength = normaliseBusinessName(form.businessName).length
  const nameOver = nameLength > LIMITS.businessName
  const nameUnder = nameLength > 0 && nameLength < 2
  const urlSerialised = serialiseLocalAdUrl(form.url)
  const urlLength = urlSerialised !== null ? urlSerialised.length : form.url.trim().length
  const urlOver = urlSerialised !== null ? urlSerialised.length > LIMITS.url : form.url.trim().length > LIMITS.url
  const addressLength = normaliseAddress(form.address).length
  const addressOver = addressLength > LIMITS.address
  const anyOver = blurbOver || nameOver || nameUnder || urlOver || addressOver

  if (slotsLeft === null) return <div className="py-6 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-primary" /></div>
  if (youHaveOne) return <p className="text-sm text-muted-foreground">Your recommendation is already live beneath “{eventTitle}” — it’s in your list below.</p>
  if (!slot.showBuyButton) return <p className="text-sm text-muted-foreground">No recommendation slots are left beneath “{eventTitle}” — pick another event.</p>

  return (
    <form onSubmit={submit} className="rounded-xl bg-card border border-primary/40 p-5 shadow-sm space-y-4">
      <div>
        <p className="font-semibold">Recommend your business beneath “{eventTitle}”</p>
        <p className="text-xs text-muted-foreground mt-0.5">{formatAud(LOCAL_AD.priceCents)} one-off, AUD incl. GST. Runs until the event ends and is labelled Sponsored.{testMode ? ` ${PAYMENTS_LINE}` : ''}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {LOCAL_AD_KINDS.map((k) => (
          <button type="button" key={k.key} onClick={() => setForm({ ...form, kind: k.key })} title={k.hint}
            className={cn('px-3 py-1.5 rounded-full text-sm border transition-colors', form.kind === k.key ? 'bg-primary text-primary-foreground border-primary' : 'border-border hover:bg-muted')}>{k.label}</button>
        ))}
      </div>
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="text-sm">Business name <span className={nameOver || nameUnder ? 'text-destructive' : 'text-muted-foreground'}>({nameLength}/{LIMITS.businessName})</span><input required aria-invalid={nameOver || nameUnder || undefined} aria-describedby={nameOver || nameUnder ? 'local-ad-name-alert' : undefined} className={field} value={form.businessName} onChange={(e) => setForm({ ...form, businessName: e.target.value })} placeholder="e.g. Bella Trattoria" /></label>
        <label className="text-sm">Website or booking link <span className={urlOver ? 'text-destructive' : 'text-muted-foreground'}>({urlLength}/{LIMITS.url})</span><input required aria-invalid={urlOver || undefined} aria-describedby={urlOver ? 'local-ad-url-alert' : undefined} className={field} value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} placeholder="bellatrattoria.com.au/book" /></label>
      </div>
      {(nameOver || nameUnder) && <p id="local-ad-name-alert" className="text-sm text-destructive" role="alert">Business name must be 2–{LIMITS.businessName} characters</p>}
      {urlOver && <p id="local-ad-url-alert" className="text-sm text-destructive" role="alert">Website or booking link must be {LIMITS.url} characters or fewer</p>}
      <label className="text-sm block">Short description <span className={blurbOver ? 'text-destructive' : 'text-muted-foreground'}>({normaliseBlurb(form.blurb).length}/{LIMITS.blurb})</span>
        <textarea required minLength={10} rows={2} aria-invalid={blurbOver || undefined} aria-describedby={blurbOver ? 'local-ad-blurb-alert' : undefined} className={field} value={form.blurb} onChange={(e) => setForm({ ...form, blurb: e.target.value })} placeholder="Pre-show set menu, 5 minutes’ walk from the venue." />
      </label>
      {blurbOver && <p id="local-ad-blurb-alert" className="text-sm text-destructive" role="alert">Description must be 10–{LIMITS.blurb} characters</p>}
      <label className="text-sm block">Address <span className="text-muted-foreground">(optional)</span> <span className={addressOver ? 'text-destructive' : 'text-muted-foreground'}>({addressLength}/{LIMITS.address})</span><input aria-invalid={addressOver || undefined} aria-describedby={addressOver ? 'local-ad-address-alert' : undefined} className={field} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} placeholder="12 Example St, Sydney" /></label>
      {addressOver && <p id="local-ad-address-alert" className="text-sm text-destructive" role="alert">Address must be {LIMITS.address} characters or fewer</p>}
      <p className="text-xs text-muted-foreground">Only describe what you actually offer. Listings that are misleading or unrelated to the event may be removed. See our <Link href="/disclaimer" className="underline">disclaimer</Link>.</p>
      <PromoterTermsCheck id="local-ad-promoter-terms" checked={agreePromoterTerms} onChange={setAgreePromoterTerms} />
      <button disabled={busy || anyOver} className="h-11 px-5 rounded-md bg-primary text-primary-foreground font-semibold text-sm inline-flex items-center gap-2 disabled:opacity-60">
        {busy && <Loader2 className="w-4 h-4 animate-spin" />}{testMode ? `Activate ${formatAud(LOCAL_AD.priceCents)}` : `Pay ${formatAud(LOCAL_AD.priceCents)} and go live`}
      </button>
    </form>
  )
}

type PickEvent = { id: string; title: string; date: string; venueName?: string | null; suburb?: string | null; city?: string | null }

/** Event picker + purchase form: the promoter buy door for Local recommendations. */
export function LocalAdBuyPanel({ onDone }: { onDone?: () => void }) {
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<PickEvent[]>([])
  const [searching, setSearching] = useState(false)
  const [picked, setPicked] = useState<PickEvent | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const search = useCallback((q: string) => {
    if (timer.current) clearTimeout(timer.current)
    if (q.trim().length < 2) { setResults([]); setSearching(false); return }
    setSearching(true)
    timer.current = setTimeout(() => {
      fetch(`/api/events?search=${encodeURIComponent(q.trim())}&limit=8`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((d) => setResults((d.events ?? []).map((e: any) => ({ id: e.id, title: e.title, date: e.date, venueName: e.venueName, suburb: e.suburb, city: e.city }))))
        .catch((e) => { console.error('Event search failed:', e); setResults([]) })
        .finally(() => setSearching(false))
    }, 250)
  }, [])

  const fmtDate = (d: string) => new Date(d).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })

  return (
    <div className="space-y-4">
      <div>
        <label className="text-sm font-medium" htmlFor="local-ad-event-search">Which event are your customers heading to?</label>
        <div className="relative mt-1.5">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <input id="local-ad-event-search" className={cn(field, 'pl-9')} value={query} onChange={(e) => { setQuery(e.target.value); search(e.target.value) }} placeholder="Search upcoming events — try a show, a team or a venue" />
        </div>
        {searching && <p className="text-xs text-muted-foreground mt-1.5">Searching…</p>}
        {!picked && results.length > 0 && (
          <ul className="mt-2 divide-y divide-border rounded-xl border border-border overflow-hidden">
            {results.map((e) => (
              <li key={e.id}>
                <button type="button" onClick={() => setPicked(e)} className="w-full text-left px-4 py-3 hover:bg-muted/60">
                  <span className="block font-medium text-sm">{e.title}</span>
                  <span className="block text-xs text-muted-foreground mt-0.5">{fmtDate(e.date)}{e.venueName ? ` · ${e.venueName}` : ''}{e.suburb ? ` · ${e.suburb}` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {!picked && query.trim().length >= 2 && !searching && results.length === 0 && (
          <p className="text-xs text-muted-foreground mt-1.5">No upcoming events match that — try different words.</p>
        )}
      </div>
      {picked && (
        <div className="space-y-3">
          <p className="text-sm">Event: <span className="font-medium">{picked.title}</span> <span className="text-muted-foreground">· {fmtDate(picked.date)}</span>{' '}
            <button type="button" onClick={() => setPicked(null)} className="text-primary underline underline-offset-2">Change event</button>
          </p>
          <LocalAdBuyForm key={picked.id} eventId={picked.id} eventTitle={picked.title} onDone={onDone} />
        </div>
      )}
    </div>
  )
}
