'use client'

import { Suspense, useEffect, useRef, useState } from 'react'
import { usePathname, useRouter, useSearchParams } from 'next/navigation'
import { signOut, useSession } from 'next-auth/react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ProfileFields } from '@/components/profile-fields'
import { MIN_AGE, parseBirthYear, visibleAboutErrors } from '@/lib/profile-shared'
import { guardShouldRevalidate, isAgeGateOpenPath, refreshAgeStateAfterDeclaration, sessionUserNeedsAgeGate } from '@/lib/age-gate-shared'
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
  const { data, status, update } = useSession()
  const pathname = usePathname()
  const router = useRouter()
  const bouncedFrom = useRef<string | null>(null)
  // The pathname the guard has already force-revalidated to a
  // definitive answer (and the one a revalidation is in flight for).
  // The bound is once per pathname per EPISODE, not per mount: a
  // failed or empty revalidation is not recorded (see below), and
  // arriving at /age-check resets the record, re-arming the guard —
  // so A -> B -> A can revalidate, which is what keeps a
  // still-unascertained account bounced on its return. Retries only
  // ever happen on an effect re-run (session/pathname change), never
  // on a timer, so this cannot spin into a loop on its own — and
  // consecutive user-less answers are counted and bounded (N1), so
  // a persistently user-less session cannot churn session POSTs
  // either.
  const revalidatedFor = useRef<string | null>(null)
  const revalidatingFor = useRef<string | null>(null)
  // Consecutive user-less revalidation answers (the update() call
  // threw, or resolved without a user) for one pathname. A failed
  // or empty revalidation deliberately records nothing in
  // revalidatedFor, so a transient failure can be retried by a
  // later effect run — but a session that PERSISTENTLY answers
  // without a user would then re-fire a session POST on every
  // effect re-run for as long as the person sits on the page (red
  // review N1 on PR #765). This count is the bound:
  // guardShouldRevalidate refuses once it reaches
  // GUARD_MAX_USERLESS_REVALIDATIONS for the pathname. Arriving at
  // /age-check resets it with the other refs, and a revalidation
  // that returns a user never increments it.
  const userlessRevalidations = useRef<{ pathname: string; count: number } | null>(null)
  const pathnameRef = useRef<string | null>(null)

  useEffect(() => {
    pathnameRef.current = pathname
    if (!pathname) return
    // Arriving at the age step re-arms the guard: the bounce ref only
    // suppresses a duplicate redirect while the navigation it started
    // is still in flight. Without the reset, one Back press to a
    // previously bounced page would leave that page ungated for the
    // life of the mount (red review H3).
    if (pathname === '/age-check') { bouncedFrom.current = null; revalidatedFor.current = null; userlessRevalidations.current = null; return }
    if (status !== 'authenticated') return
    const user = data?.user
    if (!sessionUserNeedsAgeGate(user)) return
    if (isAgeGateOpenPath(pathname, OPEN_PATHS)) return
    if (bouncedFrom.current === pathname) return
    // The session copy of the age state can be stale: auth.ts caches
    // it in the JWT for a minute, so a declaration that has already
    // saved to the account row can still read 'unascertained' here —
    // while the /age-check server page, reading the row, forwards the
    // person straight back. Bouncing on the stale copy alone was the
    // split-brain loop (home <-> age-check, ~3 times a second). So
    // before bouncing, force a revalidation through update({}) —
    // the DATA-CARRYING form: in next-auth 5.0.0-beta.32 a bare
    // update() is a plain GET refetch that the JWT cache answers,
    // while update({}) POSTs and runs the jwt callback with trigger
    // 'update', bypassing the cache and re-reading the row (the
    // empty object cannot inject token data: auth.ts's jwt callback
    // never reads the client-supplied payload and rebuilds the
    // token from the row). Bounce only if the FRESH state is still
    // 'unascertained'. A failed revalidation proves nothing either
    // way, so it never bounces — and it is NOT recorded as done
    // (M1): only a revalidation that returns a session carrying a
    // user retires this pathname. A failed one can be retried by a
    // later effect run when the session or pathname changes (no
    // timers, no polling, so no autonomous spin), and every
    // protective gate still keys off the stored year server-side,
    // so the account stays child-grade in the meantime — the guard
    // never fails open permanently.
    if (!guardShouldRevalidate({ pathname, revalidatedPathname: revalidatedFor.current, revalidatingPathname: revalidatingFor.current, bouncedPathname: bouncedFrom.current, userlessAttempts: userlessRevalidations.current?.pathname === pathname ? userlessRevalidations.current.count : 0 })) return
    revalidatingFor.current = pathname
    const target = pathname
    void (async () => {
      let freshUser: typeof user
      try {
        const fresh = await update({})
        freshUser = fresh?.user
      } catch {
        freshUser = undefined
      }
      if (revalidatingFor.current === target) revalidatingFor.current = null
      // M1: record the pathname ONLY on a definitive answer (a
      // session with a user). Failure/empty leaves it unrecorded so
      // a later effect run may retry instead of the guard staying
      // disarmed for this pathname for the life of the mount — but
      // it is COUNTED (N1): once the user-less answers for this
      // pathname reach the bound in guardShouldRevalidate, the
      // retries stop for this episode instead of churning session
      // POSTs on every effect re-run.
      if (freshUser) revalidatedFor.current = target
      else {
        const prev = userlessRevalidations.current
        userlessRevalidations.current = { pathname: target, count: (prev?.pathname === target ? prev.count : 0) + 1 }
      }
      // The person has moved on while the revalidation was in flight:
      // the new page's own effect run owns the decision now.
      if (pathnameRef.current !== target) return
      if (!sessionUserNeedsAgeGate(freshUser)) return
      if (bouncedFrom.current === target) return
      bouncedFrom.current = target
      router.replace(`/age-check?next=${encodeURIComponent(target)}`)
    })()
  }, [data, status, pathname, router, update])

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
      // person was headed for. The refresh must be CONFIRMED, not
      // just requested: a single update whose result is never read
      // can race or fail silently, and navigating on the stale
      // 'unascertained' session let the guard bounce the person
      // straight back here while the server page (reading the saved
      // row) forwarded them on — the home <-> age-check loop. Only a
      // refreshed session reporting a settled state earns the
      // navigation; otherwise the person stays on the form, year
      // already saved, and pressing the button again re-checks.
      const refresh = await refreshAgeStateAfterDeclaration(update)
      if (refresh.outcome === 'no-session') {
        // The session is gone (destroyed or expired): pressing the
        // button again can never refresh a session that no longer
        // exists, so send the person to sign in again instead. Their
        // year is already saved, so signing back in lands them
        // straight through.
        setError('Your year is saved, but your sign-in has ended. Please sign in again to continue.')
        return
      }
      if (refresh.outcome !== 'ascertained') {
        setError('Your year is saved, but we couldn’t refresh your sign-in just yet. Please press Save and continue again.')
        return
      }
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
