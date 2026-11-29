'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSession } from 'next-auth/react'
import { toast } from 'sonner'
import { Car, Compass, ExternalLink, Loader2, MapPin, Store, Utensils, Wine, X } from 'lucide-react'
import { LOCAL_AD, formatAud } from '@/lib/tiers'
import { LIMITS, LOCAL_AD_KINDS, kindLabel, localAdSlotVisibility, normaliseAddress, normaliseBlurb, normaliseBusinessName, serialiseLocalAdUrl, type LocalAdKind } from '@/lib/local-ads-shared'
import { cn } from '@/lib/utils'
import { PromoterTermsCheck } from '@/components/promoter-terms-check'

type Ad = { id: string; kind: string; businessName: string; blurb: string; address: string | null; host: string; mine: boolean }
const ICONS: Record<string, typeof Store> = { DINING: Utensils, BAR: Wine, PARKING: Car, EXPERIENCE: Compass, SERVICE: Store }
const field = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm'

export function LocalRecommendations({ eventId, eventTitle, venue }: { eventId: string; eventTitle: string; venue: string }) {
  const { data: session } = useSession() || {}
  const role = (session?.user as { role?: string } | undefined)?.role
  const promoter = role === 'PROMOTER' || role === 'ADMIN'
  const [ads, setAds] = useState<Ad[]>([])
  const [slotsLeft, setSlotsLeft] = useState(0)
  const [youHaveOne, setYouHaveOne] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [form, setForm] = useState({ kind: 'DINING' as LocalAdKind, businessName: '', blurb: '', address: '', url: '' })
  const [agreePromoterTerms, setAgreePromoterTerms] = useState(false)
  const [testMode, setTestMode] = useState(true)

  const load = useCallback(() => {
    fetch(`/api/local-ads?eventId=${encodeURIComponent(eventId)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => { setAds(d.ads ?? []); setSlotsLeft(d.slotsLeft ?? 0); setYouHaveOne(!!d.youHaveOne); if (typeof d.testMode === 'boolean') setTestMode(d.testMode) })
      .catch((e) => console.error('Failed to load local recommendations:', e))
      .finally(() => setLoaded(true))
  }, [eventId])

  useEffect(() => {
    load()
    const p = new URLSearchParams(window.location.search).get('ad')
    if (p === 'paid') toast.success('Payment received — your recommendation is live beneath this event.')
    if (p === 'cancelled') toast('Checkout cancelled — nothing was charged')
  }, [load])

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
      toast.success(d.testMode ? 'Your recommendation is on (test mode — no card charged). The invoice is marked test.' : 'Your recommendation is live.')
      setOpen(false); setForm({ kind: 'DINING', businessName: '', blurb: '', address: '', url: '' }); load()
    } catch (err) {
      console.error('Local ad checkout failed:', err)
      toast.error(err instanceof Error ? err.message : 'Checkout failed')
    } finally { setBusy(false) }
  }

  // PRO-21: the slot renders for every audience (see localAdSlotVisibility
  // in lib/local-ads-shared). The promoter requirement lives at the point
  // of sale — the checkout API — not in this render gate.
  const slot = localAdSlotVisibility({ adCount: ads.length, slotsLeft, youHaveOne })
  const blurbOver = normaliseBlurb(form.blurb).length > LIMITS.blurb
  // Every field is counted the way the server measures it (the shared
  // normalisers in lib/local-ads-shared), and none carries a maxLength:
  // the browser cap used to stop typing at the limit with no counter and
  // no warning, silently cutting pasted text. Over-limit text now stays
  // in the field, the counter turns destructive, an alert names the
  // limit, and the submit button stays disabled until it is fixed.
  const nameLength = normaliseBusinessName(form.businessName).length
  const nameOver = nameLength > LIMITS.businessName
  const nameUnder = nameLength > 0 && nameLength < 2
  const urlSerialised = serialiseLocalAdUrl(form.url)
  const urlLength = urlSerialised !== null ? urlSerialised.length : form.url.trim().length
  const urlOver = urlSerialised !== null ? urlSerialised.length > LIMITS.url : form.url.trim().length > LIMITS.url
  const addressLength = normaliseAddress(form.address).length
  const addressOver = addressLength > LIMITS.address
  const anyOver = blurbOver || nameOver || nameUnder || urlOver || addressOver
  if (!loaded || !slot.showSection) return null
  const canBuy = slot.showBuyButton

  return (
    <section className="mt-8" aria-labelledby="local-recs">
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div>
          <h2 id="local-recs" className="font-display text-xl font-bold">Make a night of it</h2>
          <p className="text-sm text-muted-foreground">Dinner, drinks, parking and more near {venue}.</p>
        </div>
        {canBuy && !open && (
          <button onClick={() => setOpen(true)} className="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm font-semibold">Put your venue here · {formatAud(LOCAL_AD.priceCents)}</button>
        )}
      </div>

      {ads.length > 0 && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {ads.map((a) => {
            const Icon = ICONS[a.kind] ?? Store
            return (
              <a key={a.id} href={`/api/local-ads/${a.id}/go`} target="_blank" rel="sponsored noopener noreferrer" className="group rounded-xl bg-card border border-border p-5 shadow-sm hover:shadow-md transition-shadow flex flex-col">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/15 text-primary px-2.5 py-1 text-xs font-semibold"><Icon className="w-3.5 h-3.5" />Recommended · {kindLabel(a.kind)}</span>
                  <span className="text-xs uppercase tracking-wide text-muted-foreground">{a.mine ? 'Your ad' : 'Sponsored'}</span>
                </div>
                <p className="mt-3 font-semibold text-foreground group-hover:text-primary transition-colors">{a.businessName}</p>
                <p className="mt-1 text-sm text-muted-foreground flex-1">{a.blurb}</p>
                {a.address && <p className="mt-3 text-xs text-muted-foreground flex items-start gap-1"><MapPin className="w-3.5 h-3.5 shrink-0 mt-px" />{a.address}</p>}
                <p className="mt-3 text-sm font-medium text-primary inline-flex items-center gap-1">Visit {a.host || 'website'} <ExternalLink className="w-3.5 h-3.5" /></p>
              </a>
            )
          })}
        </div>
      )}

      {!ads.length && !open && (
        <div className="rounded-xl border border-dashed border-border p-6 text-sm text-muted-foreground">
          Run a restaurant, bar, car park or experience nearby? Be the first recommendation people see when they plan “{eventTitle}”.
        </div>
      )}
      {ads.length > 0 && !promoter && (
        <p className="mt-3 text-xs text-muted-foreground">Sponsored by locals nearby. <Link href="/promoters#local" className="underline">Advertise your business</Link></p>
      )}
      {ads.length > 0 && promoter && youHaveOne && <p className="mt-3 text-xs text-muted-foreground">Your ad’s live here. Tweak it in your promoter dashboard.</p>}

      {open && (
        <form onSubmit={submit} className="mt-5 rounded-xl bg-card border border-primary/40 p-5 shadow-sm space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-semibold">Recommend your business beneath “{eventTitle}”</p>
              <p className="text-xs text-muted-foreground mt-0.5">{formatAud(LOCAL_AD.priceCents)} one-off, AUD incl. GST. Runs until the event ends and is labelled Sponsored.{testMode ? ' Test mode: no card is charged, and the invoice is marked test.' : ''}</p>
            </div>
            <button type="button" onClick={() => setOpen(false)} aria-label="Close" className="p-1 rounded hover:bg-muted"><X className="w-4 h-4" /></button>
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
            {busy && <Loader2 className="w-4 h-4 animate-spin" />}{testMode ? `Activate ${formatAud(LOCAL_AD.priceCents)} (test mode, no charge)` : `Pay ${formatAud(LOCAL_AD.priceCents)} and go live`}
          </button>
        </form>
      )}
    </section>
  )
}
