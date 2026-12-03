'use client'

import { useEffect, useRef, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { usePathname } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { signOutAndRedirect } from '@/lib/sign-out'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { ProfileFields } from '@/components/profile-fields'
import { boardDisplayName, CITIES } from '@/lib/cities'
import { isPostcode, parseBirthYear } from '@/lib/profile-shared'
import { armReconnect, createReconnectRetry, readJson } from '@/lib/client-fetch'
import { firstHomeStayActive, isGateDismissed, markGateDismissed, noteRoute, shouldPresentGate } from '@/lib/profile-gate-logic'

const OPEN_PATHS = ['/privacy', '/how-listings-work', '/disclaimer', '/login', '/signup']

const skipCountKey = (uid: string) => `vp-profile-step-skips:${uid}`
const safeSessionStorage = () => { try { return sessionStorage } catch { return null } }
/** Skips are bounded: after this many, the step stops offering one and the
 * year must be supplied (or the visitor signs out) — the age check behind
 * the year cannot be put off forever. */
const MAX_SKIPS = 3

/**
 * The post-join step (D2): home city, birth year and postcode are asked
 * after the account exists, not at the door. The step is skippable — it
 * steps aside for the rest of the session and asks again on a later visit,
 * and the same fields live in Your account — but the skips are bounded
 * (MAX_SKIPS): a birth year stays required to finish, so event-goers
 * without one (e.g. Google sign-ups, older accounts) are asked until
 * it's collected.
 *
 * Presentation is deliberately narrow (C6): the step may only appear
 * at a natural break — the member's first stay on the home page this
 * session, with no other layer open — never over a page the member
 * is acting on, and never on a later return home; a skip dismisses
 * it for the rest of the session. The rules live in
 * lib/profile-gate-logic.ts; this component only wires them to the
 * session, the route and the DOM.
 */
export function ProfileGate() {
  const { data: session, status } = useSession() || {}
  const pathname = usePathname()
  const [needed, setNeeded] = useState(false)
  const [birthYear, setBirthYear] = useState('')
  const [homePostcode, setHomePostcode] = useState('')
  const [homeCity, setHomeCity] = useState('Sydney')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [skips, setSkips] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const [otherLayerOpen, setOtherLayerOpen] = useState(false)
  // Whether the member is still in their first home stay of the
  // session. The stay itself is tracked in module scope in
  // lib/profile-gate-logic.ts (it must survive this component's
  // remounts); this state only mirrors it so route changes re-render
  // the presentation decision. Seeded from the mount route, then
  // updated by the route effect below.
  const [firstStay, setFirstStay] = useState(() => { noteRoute(pathname); return firstHomeStayActive() })
  const formRef = useRef<HTMLFormElement>(null)

  // Radix layers are mount-ordered: the last-mounted modal layer is the
  // interactive one. The gate lives in the root providers and persists
  // across soft navigations, so history navigation can mount a layer
  // AFTER it — going Back or Forward to an event URL mounts the
  // intercepting-route peek under the already-displayed gate, and the
  // peek would take the top-layer slot (the gate's fields would lose
  // focus to its trap and its dismissal would take the peek with it).
  // So on any route change, the gate re-mounts its layer last —
  // deferred past the navigation's own commit, so every layer the
  // navigation mounted has registered first. The form's state lives in
  // this component, above the dialog root, so the re-mount loses
  // nothing.
  const [layerEpoch, setLayerEpoch] = useState(0)
  const mountedPathname = useRef(pathname)
  useEffect(() => {
    if (mountedPathname.current === pathname) return
    const t = setTimeout(() => {
      mountedPathname.current = pathname
      setLayerEpoch((n) => n + 1)
    }, 0)
    return () => clearTimeout(t)
  }, [pathname])

  // Feed every route into the first-home-stay tracker: arriving home
  // for the first time this session opens the stay, leaving home
  // closes it for good, and a later return home can never re-open
  // it — so the gate can only ever present during that first stay.
  useEffect(() => {
    noteRoute(pathname)
    setFirstStay(firstHomeStayActive())
  }, [pathname])

  const uid = session?.user?.id

  useEffect(() => {
    if (status !== 'authenticated' || !uid) { setNeeded(false); return }
    try { setSkips(Number(localStorage.getItem(skipCountKey(uid)) ?? 0) || 0) } catch {}
    const skipped = isGateDismissed(uid, safeSessionStorage())
    setDismissed(skipped)
    if (skipped) { setNeeded(false); return }
    let live = true
    const retry = createReconnectRetry()
    const load = () => {
      readJson<{ user?: { role?: string; birthYear?: unknown; homePostcode?: string; homeCity?: string } }>('/api/me').then((result) => {
        if (!live) return
        if (!result.ok) {
          if (result.reason === 'network') armReconnect(retry, () => { if (live) load() })
          else if (result.reason !== 'abort') console.error('Profile check failed:', result.status)
          return
        }
        const u = result.data?.user
        if (!u) return
        setNeeded(u.role === 'CONSUMER' && !u.birthYear)
        if (u.homePostcode) setHomePostcode(u.homePostcode)
        if (u.homeCity) setHomeCity(u.homeCity)
      })
    }
    load()
    return () => { live = false; retry.stop() }
  }, [status, uid])

  // While the gate is waiting for its natural break, watch for another
  // layer (the event peek, a sheet, the header city picker's listbox)
  // opening on the home page: the gate must not present over it — as
  // the top modal layer it would pause the layer beneath and eat its
  // taps (C6). The gate's own layer is excluded by its label, so
  // presenting does not trip the watch and un-present the gate.
  useEffect(() => {
    if (!needed || dismissed || pathname !== '/' || !firstStay) { setOtherLayerOpen(false); return }
    const check = () => {
      setOtherLayerOpen(!!document.querySelector('[role="dialog"]:not([aria-label="Make it yours"]), [role="alertdialog"], [role="listbox"]'))
    }
    check()
    const observer = new MutationObserver(check)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [needed, dismissed, pathname, firstStay])

  if (!shouldPresentGate({ needed, dismissed, pathname, firstStay, otherLayerOpen }) || OPEN_PATHS.some((p) => pathname?.startsWith(p))) return null

  const skip = () => {
    if (uid) {
      markGateDismissed(uid, safeSessionStorage())
      try { localStorage.setItem(skipCountKey(uid), String(skips + 1)) } catch {}
    }
    setDismissed(true)
    setNeeded(false)
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    const p = parseBirthYear(birthYear)
    if (p.error) { setError(p.error); return }
    if (homePostcode && !isPostcode(homePostcode)) { setError('Please use a 4-digit postcode.'); return }
    setSaving(true)
    try {
      const res = await fetch('/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ birthYear, homePostcode, homeCity }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) { setError(d?.error ?? 'Couldn’t save that. Please give it another go.'); return }
      setNeeded(false); toast.success('Sorted. Now go take a peep.')
    } catch (err) { console.error('Profile save failed:', err); setError('Couldn’t save that. Please give it another go.') } finally { setSaving(false) }
  }

  // The gate presents as a modal Radix dialog — the same primitive as the
  // event peek and the sheets. It only ever presents at a natural break
  // (the first home stay of the session, with no other layer open — see
  // the presentation rules in lib/profile-gate-logic.ts), so when it appears it is the
  // only layer in the stack: nothing the member was doing is paused
  // beneath it, and no tap aimed elsewhere can land on it. As a layer
  // of its own, the gate hit-tests and holds focus correctly. Rendered
  // inline (as it originally was), it sat outside every layer: a modal
  // dialog beneath it sets pointer-events: none on <body> and
  // re-enables only its own layer, so the gate painted on top but every
  // tap fell through to the dialog underneath, and the dialog's focus
  // trap (a capture-phase document listener) pulled focus out of the
  // gate's fields.
  // (The layer machinery enables only the topmost modal layer, so the
  // Content also carries an inline pointer-events override: the gate
  // must stay hit-testable even if a layer ever mounts after it.)
  // Visuals are unchanged: same backdrop, same centred card, no
  // animations. The gate still closes only via its own buttons, so
  // escape and outside interactions are suppressed, and open-autofocus
  // lands on the form itself rather than ringing the first field.
  return (
    <DialogPrimitive.Root key={layerEpoch} open onOpenChange={() => {}}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-sm" />
        <DialogPrimitive.Content
          className="fixed inset-0 z-[100] flex items-center justify-center p-4"
          style={{ pointerEvents: 'auto' }}
          aria-label="Make it yours"
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => { e.preventDefault(); formRef.current?.focus() }}
          onEscapeKeyDown={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
        >
          <form ref={formRef} tabIndex={-1} onSubmit={save} className="w-full max-w-md rounded-2xl bg-card shadow-2xl p-6 space-y-4 outline-none">
        <div>
          <h2 id="profile-gate-title" className="font-display text-2xl font-bold">Make it yours</h2>
          <p className="text-sm text-muted-foreground mt-1">Tell us your home city and the year you were born — never the day — and we&rsquo;ll personalise your picks. You can also add them later in Your account.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="gate-city">Home city</Label>
          <select id="gate-city" value={homeCity} onChange={(e) => setHomeCity(e.target.value)}
            className="w-full h-11 rounded-md border border-input bg-background px-3 text-sm">
            {CITIES.map((c) => <option key={c.name} value={c.name}>{boardDisplayName(c.name)}</option>)}
          </select>
        </div>
        <ProfileFields idPrefix="gate" birthYear={birthYear} homePostcode={homePostcode} onBirthYear={setBirthYear} onPostcode={setHomePostcode} />
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <Button type="submit" className="w-full h-11" disabled={saving}>{saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save and Continue</Button>
        {skips < MAX_SKIPS ? (
          <button type="button" onClick={skip} className="w-full text-sm font-medium text-muted-foreground hover:text-foreground">Skip for now</button>
        ) : (
          <button type="button" onClick={() => void signOutAndRedirect('/')} className="w-full text-xs text-muted-foreground hover:text-foreground">Sign out instead</button>
        )}
          </form>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
