'use client'

import { useEffect, useRef, useState } from 'react'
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

const OPEN_PATHS = ['/privacy', '/how-listings-work', '/disclaimer', '/login', '/signup']

const skipKey = (uid: string) => `vp-profile-step-skip:${uid}`
const skipCountKey = (uid: string) => `vp-profile-step-skips:${uid}`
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
  const uid = session?.user?.id

  useEffect(() => {
    if (status !== 'authenticated' || !uid) { setNeeded(false); return }
    try { setSkips(Number(localStorage.getItem(skipCountKey(uid)) ?? 0) || 0) } catch {}
    let skipped = false
    try { skipped = sessionStorage.getItem(skipKey(uid)) === '1' } catch {}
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

  // The gate can present over a modal Radix dialog (the event peek, a
  // sheet). That layer listens on the document for outside pointer-downs
  // and focus moves — and the gate, rendered inline outside the layer,
  // reads as "outside" to it: the first tap on a gate field would dismiss
  // the peek the visitor just came from, and the layer's focus trap would
  // pull focus out of the gate's fields. A gate tap is not an outside
  // interaction — the gate is a modal step of its own, and the layer below
  // must sit preserved until the gate is dealt with. So while the gate is
  // up, pointer-down and focus events that land inside it stop at its
  // root and never reach the document-level listeners. (Native listeners
  // on the root element itself: React's synthetic handlers delegate from
  // the document in this app, the same node the layer listens on, where a
  // stopPropagation cannot shield it.)
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = rootRef.current
    if (!needed || !root) return
    const shield = (e: Event) => e.stopPropagation()
    root.addEventListener('pointerdown', shield)
    root.addEventListener('focusin', shield)
    return () => {
      root.removeEventListener('pointerdown', shield)
      root.removeEventListener('focusin', shield)
    }
  }, [needed, pathname])

  if (!needed || OPEN_PATHS.some((p) => pathname?.startsWith(p))) return null

  const skip = () => {
    if (uid) {
      try {
        sessionStorage.setItem(skipKey(uid), '1')
        localStorage.setItem(skipCountKey(uid), String(skips + 1))
      } catch {}
    }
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

  return (
    <div
      ref={rootRef}
      className="fixed inset-0 z-[100] pointer-events-auto bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="profile-gate-title"
    >
      <form onSubmit={save} className="w-full max-w-md rounded-2xl bg-card shadow-2xl p-6 space-y-4">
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
    </div>
  )
}
