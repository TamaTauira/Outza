'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Loader2, MousePointerClick, Eye, Store } from 'lucide-react'
import { LOCAL_AD, formatAud } from '@/lib/tiers'
import { PAYMENTS_LINE } from '@/lib/payments-mode'
import { kindLabel } from '@/lib/local-ads-shared'
import { LocalAdBuyPanel } from '@/components/local-ad-buy-form'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

type Ad = { id: string; kind: string; businessName: string; blurb: string; status: string; amountCents: number; paymentMode: string; endsAt: string | null; views: number; clicks: number; createdAt: string; event: { id: string; title: string; date: string; venueName: string } }
const fmt = (d?: string | null) => (d ? new Date(d).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Australia/Sydney' }) : '')

export function LocalAdsTab({ cardsLive }: { cardsLive: boolean }) {
  const [ads, setAds] = useState<Ad[] | null>(null)
  const [cancelAd, setCancelAd] = useState<Ad | null>(null)
  const load = () => {
    fetch('/api/local-ads/mine')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((d) => setAds(d.ads ?? []))
      .catch((e) => { console.error('Failed to load local ads:', e); setAds([]) })
  }
  useEffect(() => { load() }, [])
  const doCancel = async (ad: Ad) => {
    const res = await fetch(`/api/local-ads/${ad.id}`, { method: 'DELETE' })
    if (!res.ok) { toast.error('Could not cancel that ad'); return }
    toast.success('Recommendation cancelled')
    load()
  }

  return (
    <div className="vp-stack">
      <section className="rounded-xl bg-card border border-border p-5 shadow-sm">
        <div className="flex items-start gap-4">
          <span className="w-10 h-10 rounded-lg bg-primary/15 text-primary flex items-center justify-center shrink-0"><Store className="w-5 h-5" /></span>
          <div>
            <h2 className="font-display text-xl font-bold">Local recommendation · {formatAud(LOCAL_AD.priceCents)} per event</h2>
            <p className="text-sm text-muted-foreground mt-1">Restaurants, bars, parking providers and experience operators can appear as a “Recommended” pick beneath any upcoming event — like a pre-show dinner near a theatre. It runs until the event ends and is labelled Sponsored. Paying asks you to tick the <Link href="/terms/promoters" className="underline">Promoter Terms</Link>. <Link href="/refunds" className="underline">Refunds</Link> include the Australian Consumer Law.</p>
            <ol className="mt-3 text-sm space-y-1 list-decimal list-inside text-muted-foreground">
              <li>Search for the event your customers are heading to in <span className="font-medium text-foreground">Add a recommendation</span> below.</li>
              <li>Pick Dinner, Bar, Parking, Experience or Service and add your details.</li>
              <li>{cardsLive ? `Pay ${formatAud(LOCAL_AD.priceCents)} — it goes live beneath that event straight away.` : `Save it to your dashboard now — it goes public when you pay. ${PAYMENTS_LINE}`}</li>
            </ol>
          </div>
        </div>
      </section>

      <section className="rounded-xl bg-card border border-border p-5 shadow-sm">
        <h3 className="font-semibold">Add a recommendation</h3>
        <p className="text-sm text-muted-foreground mt-1 mb-4">One recommendation beneath one upcoming event, {formatAud(LOCAL_AD.priceCents)} one-off. It runs until the event ends and is labelled Sponsored.</p>
        <LocalAdBuyPanel onDone={load} />
      </section>

      <section className="rounded-xl bg-card border border-border shadow-sm overflow-hidden">
        <h3 className="font-semibold px-5 pt-5">Your recommendations</h3>
        {ads === null ? <div className="py-10 flex justify-center"><Loader2 className="w-5 h-5 animate-spin text-primary" /></div>
          : !ads.length ? <p className="px-5 py-6 text-sm text-muted-foreground">None yet. Add your first one with the form above.</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[720px] mt-3">
                <thead className="text-left text-xs text-muted-foreground border-b border-border">
                  <tr><th className="px-5 py-2">Business</th><th className="px-3 py-2">Event</th><th className="px-3 py-2">Status</th><th className="px-3 py-2 text-right"><Eye className="w-3.5 h-3.5 inline" /> Views</th><th className="px-3 py-2 text-right"><MousePointerClick className="w-3.5 h-3.5 inline" /> Clicks</th><th className="px-5 py-2 text-right">Paid</th></tr>
                </thead>
                <tbody>
                  {ads.map((a) => {
                    const running = a.status === 'ACTIVE' && !!a.endsAt && new Date(a.endsAt) > new Date()
                    const live = running && a.paymentMode !== 'test'
                    const held = running && a.paymentMode === 'test'
                    return (
                      <tr key={a.id} className="border-b border-border/60 last:border-0">
                        <td className="px-5 py-3"><p className="font-medium">{a.businessName}</p><p className="text-xs text-muted-foreground">{kindLabel(a.kind)}</p></td>
                        <td className="px-3 py-3"><Link href={`/events/${a.event.id}`} className="hover:text-primary underline-offset-2 hover:underline">{a.event.title}</Link><p className="text-xs text-muted-foreground">{fmt(a.event.date)} · {a.event.venueName}</p></td>
                        <td className="px-3 py-3">{live ? <span className="text-emerald-700 dark:text-emerald-400 font-medium">Live until {fmt(a.endsAt)}</span> : held ? <span className="text-amber-700 dark:text-amber-400">In your dashboard — not public yet</span> : a.status === 'PENDING' ? <span className="text-amber-700 dark:text-amber-400">Awaiting payment</span> : <span className="text-muted-foreground">Ended</span>}</td>
                        <td className="px-3 py-3 text-right tabular-nums">{a.views.toLocaleString('en-AU')}</td>
                        <td className="px-3 py-3 text-right tabular-nums">{a.clicks.toLocaleString('en-AU')}</td>
                        <td className="px-5 py-3 text-right tabular-nums">{formatAud(a.amountCents)}{a.paymentMode === 'test' && <span className="block text-xs text-muted-foreground">no charge</span>}{(live || held) && <button type="button" onClick={() => setCancelAd(a)} className="block ml-auto mt-1 text-xs text-muted-foreground underline">Cancel</button>}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
      </section>
      <AlertDialog open={cancelAd !== null} onOpenChange={(open) => { if (!open) setCancelAd(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel “{cancelAd?.businessName}”?</AlertDialogTitle>
            <AlertDialogDescription>It leaves the event page. Cancelling it yourself does not automatically refund {cancelAd ? formatAud(cancelAd.amountCents) : ''}. The refunds page covers the other cases.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (cancelAd) { const ad = cancelAd; setCancelAd(null); void doCancel(ad) } }}>Cancel ad</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
