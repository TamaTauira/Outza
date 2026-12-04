'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { Loader2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { CITIES } from '@/lib/cities'
import { formatDate } from '@/lib/format'
import { PageHero } from '@/components/page-hero'
import { PlanningExplainer } from '@/components/planning-explainer'
import { ExampleCard, ExampleCardLatch } from '@/components/example-card'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/ui/empty-state'
import { Surface } from '@/components/ui/surface'

type PlanRow = { token: string; name: string; city: string | null; planDate: string | null; items: number; votes: number }

export function TogetherHome() {
  const router = useRouter()
  const { status } = useSession()
  const [plans, setPlans] = useState<PlanRow[] | null>(null)
  const [name, setName] = useState('')
  const [city, setCity] = useState('Sydney')
  const [planDate, setPlanDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [blankBusy, setBlankBusy] = useState(false)
  // One create at a time across both doors (the form and the empty state's
  // blank-plan button): the ref is set synchronously before the first await,
  // so a second dispatch — double-tap, key repeat, the other door — is a
  // no-op instead of a second plan.
  const creatingRef = useRef(false)

  const load = () => {
    fetch('/api/together').then((r) => r.json()).then((d) => setPlans(d?.plans ?? [])).catch(() => setPlans([]))
  }
  useEffect(() => { load() }, [])

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    if (creatingRef.current) return
    creatingRef.current = true
    setBusy(true)
    try {
      const res = await fetch('/api/together', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim() || undefined, city, planDate: planDate || undefined }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Oops, that plan didn’t land. Give it another go.')
      if (!data?.token) throw new Error('Oops, that plan didn’t land. Give it another go.')
      router.push(`/together/${data.token}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Oops, that plan didn’t land. Give it another go.')
      creatingRef.current = false
      setBusy(false)
    }
  }

  // The empty state's second door (H13): the same create flow as the form,
  // with nothing filled in — one tap and the blank plan opens. Works for
  // guests exactly as the form does (the plan is claimed by the account if
  // they sign in later). The shared lock above keeps it to one plan.
  const createBlank = async () => {
    if (creatingRef.current) return
    creatingRef.current = true
    setBlankBusy(true)
    try {
      const res = await fetch('/api/together', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Oops, that plan didn’t land. Give it another go.')
      if (!data?.token) throw new Error('Oops, that plan didn’t land. Give it another go.')
      router.push(`/together/${data.token}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Oops, that plan didn’t land. Give it another go.')
      creatingRef.current = false
      setBlankBusy(false)
    }
  }

  return (
    <main className="vp-wrap vp-page-top px-4 pb-8 sm:px-6 vp-orb-safe">
      <PageHero variant="together" slim={status === 'authenticated'} />
      <ExampleCardLatch surface="together" hasRealItem={plans !== null && plans.length > 0} />

      <div className="mt-6 grid min-w-0 items-start gap-6 lg:grid-cols-2">
      <section className="min-w-0">
        <h2 className="mb-3 font-display text-h2">Your plans</h2>
        {plans === null && <Loader2 className="w-5 h-5 animate-spin text-primary" />}
        {plans?.length === 0 && (
          <>
            <PlanningExplainer surface="together" ready={plans !== null} />
            <EmptyState
              className="mt-[var(--vp-card-gap)]"
              size="page"
              title="No crew plans yet. Who’s in?"
              lede="Start from any event’s Plan button and the plan builds itself — or start a blank one. Send one link and the group votes. Guests can join without an account."
              action={{ href: '/', label: 'Browse events' }}
              secondary={{ label: 'Start a blank plan', onClick: createBlank, disabled: busy || blankBusy, loading: blankBusy }}
            />
            {/* Audit v3 N12: the example plans collapse into the one
                dismissible example card. This block renders only while
                the member has no plans; their first real plan sets the
                page-level ExampleCardLatch above, so the card never
                returns even if the last plan is later deleted. */}
            <ExampleCard surface="together" hasRealItem={plans.length > 0} label="Example plans" invite="See how a plan looks — tap to clear">
              <ul className="space-y-2 text-sm text-muted-foreground">
                {['Saturday in Newtown · 3 options', 'Sunday with the kids · 2 options', 'Friday drinks · 4 options'].map((example) => (
                  <li key={example} className="rounded-card border border-dashed border-border bg-muted/40 px-3 py-2">{example}</li>
                ))}
              </ul>
            </ExampleCard>
          </>
        )}
        <ul className="space-y-2">
          {plans?.map((plan) => (
            <li key={plan.token}>
              <Link href={`/together/${plan.token}`} className="block rounded-hero border border-border bg-card p-5 hover:bg-muted">
                <span className="font-semibold">{plan.name}</span>
                <span className="block text-sm text-muted-foreground mt-0.5">
                  {[plan.city, plan.planDate ? formatDate(plan.planDate) : null, `${plan.items} options`, `${plan.votes} votes`].filter(Boolean).join(' · ')}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <Surface pad="lg" radius="hero" className="min-w-0 border-0">
      <h2 className="font-display text-h2">Start a blank plan</h2>
      <p className="mt-1 text-sm text-muted-foreground">Every field is optional — name it now, or when you share the link.</p>
      <form onSubmit={create} className="mt-4 space-y-3">
        <label className="block text-sm font-semibold" htmlFor="plan-name">Plan name <span className="font-normal text-muted-foreground">(optional)</span></label>
        <input id="plan-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Saturday in Newtown" className="h-control w-full rounded-control border border-border bg-background px-3 text-base" />
        <div className="grid sm:grid-cols-2 gap-3">
          <label className="block text-sm">
            <span className="font-semibold">City <span className="font-normal text-muted-foreground">(optional)</span></span>
            <select value={city} onChange={(e) => setCity(e.target.value)} className="mt-1 h-control w-full rounded-control border border-border bg-background px-3 text-base">
              {CITIES.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
          </label>
          <label className="block text-sm">
            <span className="font-semibold">Date <span className="font-normal text-muted-foreground">(optional)</span></span>
            <input type="date" value={planDate} onChange={(e) => setPlanDate(e.target.value)} className="mt-1 h-control w-full rounded-control border border-border bg-background px-3 text-base" />
          </label>
        </div>
        <Button disabled={busy || blankBusy} loading={busy}><Users className="h-4 w-4" />Rally the crew</Button>
      </form>
      </Surface>
      </div>
    </main>
  )
}
