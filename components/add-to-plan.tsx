'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Loader2, Users } from 'lucide-react'
import { toast } from 'sonner'
import { EventActionButton } from '@/components/event-action-button'
import { cn } from '@/lib/utils'

type PlanRow = { token: string; name: string; city: string | null; items: number }

/** Adds one event to an VibePeep Together plan. Anyone with the invite link can vote. */
export function AddToPlanButton({ eventId, city, className, icon = false, surface }: { eventId: string; city?: string | null; className?: string; icon?: boolean; surface?: string }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [plans, setPlans] = useState<PlanRow[]>([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [flipUp, setFlipUp] = useState(false)
  const [capH, setCapH] = useState<number | undefined>(undefined)
  const [shiftX, setShiftX] = useState(0)

  useEffect(() => {
    if (!open) return
    fetch('/api/together').then((r) => r.json()).then((d) => setPlans(d?.plans ?? [])).catch(() => setPlans([]))
  }, [open ])

  useEffect(() => {
    if (!open) return
    // The floating panel used to stay open over the content while the page
    // scrolled (E2E-44). Dismiss it the way a popover is expected to behave:
    // on scroll, on a tap anywhere else, or on Escape. The inline panel sits
    // in the page flow, so scrolling keeps it — the tap and Escape still apply.
    // Capture phase: when the panel sits inside a dialog (the event peek),
    // Escape must close only this panel, not the dialog behind it — stopping
    // propagation here keeps the dialog's own Escape handler from firing.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      setOpen(false)
    }
    const onPointer = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onScroll = (e: Event) => {
      // Focusing the panel's own name field can scroll it into view; that
      // scroll must not dismiss the panel before the user can type. Only the
      // editable field is exempt — the trigger button keeps focus after
      // opening, and exempting it would defeat scroll dismissal entirely.
      const active = document.activeElement
      if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && wrapRef.current?.contains(active)) return
      // The panel caps its height and scrolls internally when space is
      // tight (see the placement effect below); scrolling inside it is
      // using it, not scrolling past it.
      const target = e.target as Node | null
      if (target && target !== document && wrapRef.current?.contains(target)) return
      setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('pointerdown', onPointer, true)
    if (icon) window.addEventListener('scroll', onScroll, { capture: true, passive: true })
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('pointerdown', onPointer, true)
      if (icon) window.removeEventListener('scroll', onScroll, { capture: true })
    }
  }, [open, icon])

  // The icon panel hangs off its trigger with absolute positioning. It used
  // to open downward unconditionally, so from a row near the bottom of the
  // screen it ran off the viewport edge and the create form could not be
  // reached. On open — and again when the fetched plans land and the panel
  // grows — measure the room on both sides of the trigger: flip upward
  // when below does not fit but above does, and cap the height at the room
  // in the chosen direction so the panel scrolls internally rather than
  // clipping. The visible region is the viewport minus the reserves (the
  // body padding the fixed bottom nav already claims; the sticky header
  // bar), narrowed further by any ancestor that clips — the event peek's
  // dialog clips its panel at the dialog edge, not the viewport edge. The
  // board row and the Local shell lift their own clipping while the
  // picker is open (see globals.css), so they read as visible here. The
  // same measurement also nudges the panel sideways: it is anchored to
  // the wrap's right edge, so from a trigger sitting in the left half of
  // a narrow screen its fixed width would run off the left edge.
  useLayoutEffect(() => {
    if (!open || !icon) return
    const place = () => {
      const wrap = wrapRef.current
      const panel = panelRef.current
      if (!wrap || !panel) return
      const wr = wrap.getBoundingClientRect()
      const natural = panel.scrollHeight
      const bottomReserve = parseFloat(getComputedStyle(document.body).paddingBottom) || 0
      const header = document.querySelector('.vp-header-bar, header')
      const margin = 8
      let clipTop = header ? Math.max(0, header.getBoundingClientRect().bottom) : 0
      let clipBottom = window.innerHeight - bottomReserve
      let clipLeft = 0
      let clipRight = window.innerWidth
      for (let el = wrap.parentElement; el && el !== document.body; el = el.parentElement) {
        const overflowY = getComputedStyle(el).overflowY
        if (overflowY === 'hidden' || overflowY === 'clip' || overflowY === 'auto' || overflowY === 'scroll') {
          const r = el.getBoundingClientRect()
          clipTop = Math.max(clipTop, r.top)
          clipBottom = Math.min(clipBottom, r.bottom)
          const overflowX = getComputedStyle(el).overflowX
          if (overflowX === 'hidden' || overflowX === 'clip' || overflowX === 'auto' || overflowX === 'scroll') {
            clipLeft = Math.max(clipLeft, r.left)
            clipRight = Math.min(clipRight, r.right)
          }
        }
      }
      // The panel hangs 48px (top-12 / bottom-12) off the wrap, so its far
      // edge sits 48px minus the wrap's own height past the trigger — 14px
      // for the board row's 34px button, 4px for the 44px button elsewhere.
      const hang = 48 - wr.height
      const availBelow = clipBottom - margin - (wr.bottom + hang)
      const availAbove = wr.top - hang - clipTop - margin
      const up = natural > availBelow && availAbove > availBelow
      setFlipUp(up)
      const room = up ? availAbove : availBelow
      setCapH(natural > room ? Math.max(0, Math.floor(room)) : undefined)
      // Sideways: the panel's left edge sits its own width back from the
      // wrap's right edge. Measured from the wrap, never the panel, so a
      // nudge already applied cannot feed back into the next measurement.
      const panelLeft = wr.right - panel.offsetWidth
      let shift = 0
      if (panelLeft < clipLeft + margin) shift = clipLeft + margin - panelLeft
      else if (wr.right > clipRight - margin) shift = clipRight - margin - wr.right
      setShiftX(shift)
    }
    place()
    window.addEventListener('resize', place)
    return () => window.removeEventListener('resize', place)
  }, [open, icon, plans])

  const go = (token: string) => {
    setOpen(false)
    router.push(`/together/${token}`)
  }

  const addTo = async (token: string) => {
    setBusy(true)
    try {
      const res = await fetch(`/api/together/${token}/items`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ eventId, ...(surface ? { surface } : {}) }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Could not add it')
      toast.success('Added to the plan')
      go(token)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not add it')
    } finally { setBusy(false) }
  }

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const res = await fetch('/api/together', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, city: city || undefined, eventIds: [eventId], ...(surface ? { surface } : {}) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Could not create the plan')
      toast.success('Plan started')
      go(data.token)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not create the plan')
    } finally { setBusy(false) }
  }

  return (
    <div ref={wrapRef} className={cn(icon && 'relative', className)}>
      {icon ? (
        <EventActionButton icon={Users} label="Plan" ariaLabel="Add to a plan" pressed={open} onClick={() => setOpen((v) => !v)} />
      ) : (
        <button type="button" onClick={() => setOpen((v) => !v)} aria-label="Add to a plan" className="flex w-full items-center justify-center gap-2 rounded-lg border border-border py-3 font-semibold hover:bg-muted">
          <Users className="h-4 w-4" />{open ? 'Close Plan' : 'Add to a Plan'}
        </button>
      )}
      {open && (
        <div ref={panelRef} style={icon ? { overscrollBehavior: 'contain', ...(capH !== undefined ? { maxHeight: capH, overflowY: 'auto' as const } : {}), ...(shiftX ? { transform: `translateX(${shiftX}px)` } : {}) } : undefined} className={cn('rounded-lg border border-border bg-card p-3 space-y-3 shadow-lg', icon ? cn('absolute right-0 z-30 w-72', flipUp ? 'bottom-12' : 'top-12') : 'mt-3 bg-muted/40')}>
          <p className="text-sm text-muted-foreground">Shortlist it with friends. They open your link and vote. No friend list required.</p>
          {plans.map((plan) => (
            <button key={plan.token} type="button" disabled={busy} onClick={() => addTo(plan.token)} className={cn('w-full text-left rounded-md bg-card px-3 py-2 text-sm hover:bg-background', busy && 'opacity-60')}>
              <span className="font-semibold">{plan.name}</span>
              <span className="text-muted-foreground"> · {plan.items} options</span>
            </button>
          ))}
          <form onSubmit={create} className="flex flex-col sm:flex-row gap-2">
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="New plan name (optional)" aria-label="New plan name (optional)" className="flex-1 min-w-0 h-10 rounded-md border border-border bg-background px-3 text-sm" />
            <button disabled={busy} className="h-10 px-4 rounded-md bg-primary text-primary-foreground text-sm font-semibold disabled:opacity-60 inline-flex items-center justify-center gap-2">
              {busy && <Loader2 className="w-4 h-4 animate-spin" />}Start Plan
            </button>
          </form>
        </div>
      )}
    </div>
  )
}
