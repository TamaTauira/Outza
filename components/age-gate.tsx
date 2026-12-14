'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { signOut, useSession } from 'next-auth/react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ProfileFields } from '@/components/profile-fields'
import { MIN_AGE, parseBirthYear, visibleAboutErrors } from '@/lib/profile-shared'
import { safeNextPath } from '@/lib/safe-next'

/**
 * The mandatory age step (Children's Code P0, P0-PLAN §1.2/§1.4).
 *
 * An account with no birth year on record is unascertained: until it
 * declares one, it gets child-grade handling everywhere (no digest,
 * no profiling, no audience recording) — and this gate is how it
 * declares. Unlike the post-join "Make it yours" card on the account
 * page, this step has no skip and no dismissal: the need is derived
 * from the account, and only a saved year ends it.
 *
 * The guard below is the route guard: a signed-in event-goer or
 * promoter whose session reports ageState 'unascertained' is sent to
 * /age-check from any page, carrying the page they were headed for.
 * The legal pages stay open — a person must be able to read what
 * they are agreeing to — as do the auth doors and the age step
 * itself. Operator-side roles (PARTNER, ADMIN) are not consumer
 * doors and are never gated. The server page at /age-check makes the
 * same check against the account row, so the gate does not rest on
 * this client redirect alone; and every protective gate keys off the
 * stored year server-side, so a session that never renders this
 * component is still child-grade everywhere it matters.
 */
const OPEN_PATHS = ['/age-check', '/login', '/signup', '/terms', '/privacy', '/disclaimer', '/legal', '/refunds', '/unsubscribe', '/digest/confirm', '/verify-email']

export function AgeGateGuard() {
  const { data, status } = useSession()
  const pathname = usePathname()
  const router = useRouter()
  const bouncedFrom = useRef<string | null>(null)

  useEffect(() => {
    if (!pathname) return
    // Arriving at the age step re-arms the guard: the bounce ref only
    // suppresses a duplicate redirect while the navigation it started
    // is still in flight. Without the reset, one Back press to a
    // previously bounced page would leave that page ungated for the
    // life of the mount (red review H3).
    if (pathname === '/age-check') { bouncedFrom.current = null; return }
    if (status !== 'authenticated') return
    const user = data?.user
    if (!user || user.ageState !== 'unascertained') return
    if (user.role !== 'CONSUMER' && user.role !== 'PROMOTER') return
    if (OPEN_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))) return
    if (bouncedFrom.current === pathname) return
    bouncedFrom.current = pathname
    router.replace(`/age-check?next=${encodeURIComponent(pathname)}`)
  }, [data, status, pathname, router])

  return null
}

export function AgeGateForm() {
  return (
    <Suspense fallback={null}>
      <AgeGateFormInner />
    </Suspense>
  )
}

function AgeGateFormInner() {
  const params = useSearchParams()
  const router = useRouter()
  const { update } = useSession()
  const [birthYear, setBirthYear] = useState('')
  const [yearTouched, setYearTouched] = useState(false)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  // Set when the declaration was under 15: the server has deleted
  // the shell account, the session is ended here, and this message
  // is the end state — there is no form left to fix.
  const [closed, setClosed] = useState('')
  const yearError = visibleAboutErrors(birthYear, '', { yearTouched }).yearError
  const next = safeNextPath(params.get('next'), '/')

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    const p = parseBirthYear(birthYear)
    // An under-15 declaration must REACH the server: the gate branch
    // in PATCH /api/me is what hard-deletes the shell account and
    // returns the accountClosed refusal. If the only problem with a
    // plausible four-digit year is the age floor itself, send it and
    // let the server decide — stopping here would leave the shell in
    // place behind a client-side message (red review C1). Every other
    // parse failure (not a year, absurd year) is a form error and
    // stays client-side.
    const plausibleYear = /^\d{4}$/.test(birthYear.trim()) ? Number(birthYear.trim()) : null
    const ageFloorOnly = p.year == null && plausibleYear != null
      && p.error === `You need to be ${MIN_AGE} or older to use VibePeep`
    if ((p.error || p.year == null) && !ageFloorOnly) { setYearTouched(true); setError(p.error ?? 'Enter the year you were born'); return }
    const declaredYear = p.year ?? plausibleYear
    if (declaredYear == null) { setYearTouched(true); setError('Enter the year you were born'); return }
    setSaving(true)
    try {
      // A Google sign-up's digest answer rides the vp-auth-digest
      // cookie until activation (auth.ts no longer enrols at
      // creation): an affirmative '1' is applied with the year, in
      // the same write, so the tick takes effect exactly when the
      // account activates — never before.
      const digestTick = typeof document !== 'undefined' && document.cookie.split('; ').some((c) => c === 'vp-auth-digest=1')
      const res = await fetch('/api/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ birthYear: declaredYear, ...(digestTick ? { emailOptIn: true } : {}) }),
      })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) {
        if (d?.accountClosed) {
          // The shell is gone; its digest tick must not outlive it in
          // this browser (delta red review M1).
          document.cookie = 'vp-auth-digest=; Path=/; Max-Age=0'
          document.cookie = 'vp-auth-role=; Path=/; Max-Age=0'
          await signOut({ redirect: false }).catch(() => {})
          setClosed(typeof d.error === 'string' ? d.error : 'You need to be 15 or older to use VibePeep')
          return
        }
        setError(typeof d?.error === 'string' ? d.error : 'Couldn’t save that. Please give it another go.')
        return
      }
      document.cookie = 'vp-auth-digest=; Path=/; Max-Age=0'
      document.cookie = 'vp-auth-role=; Path=/; Max-Age=0'
      // Refresh the session so the new age state is what the guard
      // (and every client gate) sees, then carry on to the page the
      // person was headed for.
      await update().catch(() => {})
      router.replace(next)
    } catch (err) {
      console.error('Age step save failed:', err)
      setError('Couldn’t save that. Please give it another go.')
    } finally {
      setSaving(false)
    }
  }

  if (closed) {
    return (
      <div className="space-y-4">
        <div>
          <h1 className="font-display text-2xl font-bold">You’re not quite old enough yet</h1>
          <p className="text-sm text-muted-foreground mt-1">{closed}. VibePeep accounts are for people aged 15 and over, so we haven’t kept the account. You’re welcome back the year you turn 15.</p>
        </div>
        <Button type="button" className="w-full h-11" onClick={() => router.replace('/')}>Back to browsing</Button>
      </div>
    )
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div>
        <h1 className="font-display text-2xl font-bold">One quick thing</h1>
        <p className="text-sm text-muted-foreground mt-1">
          VibePeep is for people aged 15 and over, so we ask everyone for the year they were born — never the day —
          whichever way they joined. Under-18s get extra privacy protections, and until we know your year we treat
          your account as under-18.
        </p>
      </div>
      <ProfileFields
        idPrefix="age-step"
        birthYear={birthYear}
        homePostcode=""
        onBirthYear={setBirthYear}
        onPostcode={() => {}}
        hidePostcode
        yearError={yearError}
        onBirthYearBlur={() => setYearTouched(true)}
      />
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <Button type="submit" className="w-full h-11" disabled={saving}>
        {saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save and continue
      </Button>
    </form>
  )
}
