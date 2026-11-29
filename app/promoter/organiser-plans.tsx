'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { ORGANISER_PLANS, type PlanId } from '@/lib/sponsorship'
import { formatAud } from '@/lib/tiers'
import { PAYMENTS_COPY } from '@/lib/payments-mode'
import { PromoterTermsCheck } from '@/components/promoter-terms-check'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'

type Plan = (typeof ORGANISER_PLANS)[number] & { priceConfigured?: boolean }
type Current = {
  id: string
  name: string
  status: string
  amountCents: number
  cancelAtPeriodEnd: boolean
  pendingPlanId: string | null
  pendingPlanAt: string | null
  currentPeriodEnd: string | null
}
type Charge = { id: string; amountCents: number; status: string; createdAt: string; hostedUrl?: string | null }

const field = 'h-control w-full rounded-control border border-border bg-background px-3 text-base'

export function OrganiserPlans({ cardsLive = false }: { cardsLive?: boolean }) {
  const [plans, setPlans] = useState<Plan[]>([...ORGANISER_PLANS])
  const [current, setCurrent] = useState<Current | null>(null)
  const [charges, setCharges] = useState<Charge[]>([])
  const [subsOn, setSubsOn] = useState<boolean | null>(cardsLive ? null : false)
  const [refund, setRefund] = useState({ eligible: false, reason: '' })
  const [consent, setConsent] = useState(false)
  const [agreePromoterTerms, setAgreePromoterTerms] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [confirmRefund, setConfirmRefund] = useState(false)
  const [email, setEmail] = useState('')
  const [note, setNote] = useState('')
  const [quotePlan, setQuotePlan] = useState<PlanId>('LOCAL_PRO')
  const [trialConsent, setTrialConsent] = useState('The first 30 days are free. After that the plan price is charged in AUD, then the same amount each month until you cancel. Cancel before the free month ends and you will not be charged.')

  const load = async () => {
    const data = await fetch('/api/promoter/subscription').then((r) => r.json()).catch(() => null)
    if (!data) return
    if (data.plans) setPlans(data.plans)
    setCurrent(data.plan ?? null)
    setCharges(data.charges ?? [])
    if (typeof data.subscriptionsEnabled === 'boolean') setSubsOn(data.subscriptionsEnabled)
    if (data.refund) setRefund(data.refund)
    if (typeof data.trialConsent === 'string') setTrialConsent(data.trialConsent)
  }

  useEffect(() => {
    load().catch((error) => console.error('Plan failed to load', error))
    const params = new URLSearchParams(window.location.search)
    if (params.get('plan') === '1') {
      const sessionId = params.get('session_id')
      if (sessionId) {
        fetch('/api/sponsorships/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId }) })
          .then(() => load())
          .catch((error) => console.error('Plan confirm failed', error))
      }
      toast.success('Payment received. The plan switches on once Stripe confirms the invoice.')
    }
  }, [])

  const choose = async (planId: PlanId) => {
    if (subsOn === false) { setQuotePlan(planId); toast('Card payments are not switched on. Use the quote box. Nothing is charged.'); return }
    if (!agreePromoterTerms) { toast.error('Tick that you agree to the Promoter Terms.'); return }
    if (!consent) { toast.error('Tick the box first.'); return }
    setBusy(planId)
    try {
      const res = await fetch('/api/promoter/subscription', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: current ? 'change' : 'checkout', planId, consent: true, agreePromoterTerms: true }),
      })
      const data = await res.json().catch(() => ({}))
      if (data?.payments === 'soon') { setSubsOn(false); toast('Card payments are not switched on. Nothing was charged.'); return }
      if (!res.ok) throw new Error(data?.error ?? 'Could not change the plan')
      if (data.url) { window.location.href = data.url; return }
      toast.success(data.when === 'period-end' ? 'That switch waits until the renewal date.' : data.pendingPayment ? 'Stripe needs you to finish the extra charge.' : 'Plan updated.')
      if (data.url && data.pendingPayment) window.location.href = data.url
      setConsent(false)
      load().catch(() => {})
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not change the plan')
    } finally { setBusy(null) }
  }

  const doCancel = async () => {
    if (busy) return
    setBusy('cancel')
    const res = await fetch('/api/promoter/subscription', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'cancel' }) })
    const data = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { toast.error(data?.error ?? 'Could not cancel'); return }
    toast.success('Renewal cancelled. The current period stays put.')
    load().catch(() => {})
  }

  const doRefund = async () => {
    if (busy) return
    setBusy('refund')
    const res = await fetch('/api/promoter/subscription', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'refund', consent: true }) })
    const data = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { toast.error(data?.error ?? 'Could not refund'); return }
    toast.success('Refund sent.')
    load().catch(() => {})
  }

  const quote = async () => {
    setBusy('quote')
    const res = await fetch('/api/sponsorships/quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind: 'PLAN', email, note, planId: quotePlan }),
    })
    const data = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) { toast.error(data?.error ?? 'Could not send that'); return }
    toast.success('Quote requested. Nothing was charged.')
  }

  const until = current?.currentPeriodEnd ? new Date(current.currentPeriodEnd).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' }) : null

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-sm">
      <h2 className="font-display text-xl font-bold">Monthly organiser plans</h2>
      <p className="mt-1 text-sm text-muted-foreground">These are working tools, not just a louder listing. Promoter Pro and Spotlight stay one-off charges. {subsOn === false ? PAYMENTS_COPY.plansOffBody : 'A monthly plan can start with one free month, and nothing is charged until you tick the box.'} <Link href="/refunds" className="underline">Our refunds policy</Link> covers the Australian Consumer Law.</p>
      {current && (
        <p className="mt-3 text-sm">You are on <strong>{current.name}</strong>{current.status === 'TRIALING' ? ' · free month' : ''}{until ? ` until ${until}` : ''}{current.cancelAtPeriodEnd ? ' · renewal cancelled' : ''}{current.pendingPlanId ? ` · switches to ${current.pendingPlanId.replace('_', ' ')} next period` : ''}.</p>
      )}
      {current?.status === 'TRIALING' && until && (
        <p className="mt-2 text-sm text-muted-foreground">The free month ends on {until}. Cancel before then and the first charge does not happen. After that the plan renews each month until you cancel.</p>
      )}
      <div className="vp-card-grid mt-[var(--vp-card-gap)] items-stretch lg:grid-cols-3">
        {plans.map((plan) => (
          <div key={plan.id} className={`flex h-full flex-col rounded-xl border p-4 ${current?.id === plan.id ? 'border-primary' : 'border-border'}`}>
            <p className="font-semibold">{plan.name}</p>
            <p className="mt-1 text-2xl font-bold">{formatAud(plan.monthlyCents)}<span className="text-xs font-normal text-muted-foreground"> / month</span></p>
            <ul className="mt-2 flex-1 space-y-1 text-xs text-muted-foreground">{plan.features.map((feature) => <li key={feature}>{feature}</li>)}</ul>
            {subsOn === false ? (
              <button type="button" onClick={() => { setQuotePlan(plan.id); document.getElementById('plan-quote')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }) }} className="mt-3 flex min-h-10 w-full items-center justify-center whitespace-normal rounded-md border border-border px-3 py-2 text-center text-sm font-semibold">Request a quote for {plan.name}</button>
            ) : (
              <button type="button" disabled={busy === plan.id || current?.id === plan.id} onClick={() => choose(plan.id)} className="mt-3 flex h-10 w-full items-center justify-center rounded-md bg-primary text-sm font-semibold text-primary-foreground disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100">
                {busy === plan.id && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {current?.id === plan.id ? 'Current plan' : current ? `Switch to ${plan.name}` : `Choose ${plan.name}`}
              </button>
            )}
          </div>
        ))}
      </div>
      {subsOn === false ? (
        <div id="plan-quote" className="mt-4 space-y-2 rounded-lg border border-primary/40 p-4">
          <p className="text-sm font-medium">{PAYMENTS_COPY.plansOffTitle}</p>
          <p className="text-xs text-muted-foreground">{PAYMENTS_COPY.plansOffBody}</p>
          <select value={quotePlan} onChange={(e) => setQuotePlan(e.target.value as PlanId)} className={field} aria-label="Plan to quote">
            {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
          </select>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@venue.com" className={field} aria-label="Email for the plan quote" />
          <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} placeholder="What you want the plan to do" className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
          <button type="button" onClick={quote} disabled={busy === 'quote'} className="h-11 rounded-md border border-border px-4 text-sm font-semibold">Request a quote</button>
        </div>
      ) : (
        <div className="mt-4 space-y-3">
          <PromoterTermsCheck id="plan-promoter-terms" checked={agreePromoterTerms} onChange={setAgreePromoterTerms} />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1" />
            <span>{trialConsent}</span>
          </label>
        </div>
      )}
      {current && (
        <div className="mt-4 flex flex-wrap gap-3 text-sm">
          {!current.cancelAtPeriodEnd && <button type="button" onClick={() => setConfirmCancel(true)} disabled={busy === 'cancel'} className="underline text-muted-foreground">Cancel renewal</button>}
          {refund.eligible && <button type="button" onClick={() => setConfirmRefund(true)} disabled={busy === 'refund'} className="underline text-muted-foreground">Refund this period</button>}
        </div>
      )}
      {refund.reason && <p className="mt-2 text-xs text-muted-foreground">{refund.reason}</p>}
      {!!charges.length && (
        <ul className="mt-4 divide-y divide-border text-sm">
          {charges.map((charge) => (
            <li key={charge.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{new Date(charge.createdAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })} · {charge.status}</span>
              <span className="font-semibold tabular-nums">{formatAud(charge.amountCents)}</span>
              <Link href={`/promoter/invoice/${encodeURIComponent(charge.id)}`} className="text-xs font-semibold text-primary">Invoice</Link>
            </li>
          ))}
        </ul>
      )}
      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Stop the renewal?</AlertDialogTitle>
            <AlertDialogDescription>You keep the plan until the date already paid.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={doCancel}>Cancel renewal</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmRefund} onOpenChange={setConfirmRefund}>
        <AlertDialogContent aria-describedby={undefined}>
          <AlertDialogHeader>
            <AlertDialogTitle>Refund the latest plan charge and end the plan now?</AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={doRefund}>Refund this period</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
