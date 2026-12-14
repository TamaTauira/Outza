'use client'

import { Suspense, useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { establishSession } from '@/lib/establish-session'
import { requestedNext, safeNextPath } from '@/lib/safe-next'
import { Building2, Loader2 } from 'lucide-react'
import { PRO_PLAN, TIERS, formatAud } from '@/lib/tiers'
import { AuthShell } from '@/components/auth-shell'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { PasswordField } from '@/components/password-field'
import { Button } from '@/components/ui/button'
import { GoogleButton } from '@/components/google-button'

/**
 * One login door. Nobody classifies themselves before the fields any more:
 * the role is resolved from the account after sign-in, and promoters and
 * partners land on their surfaces from there. The packages panel and the
 * partner note only appear for visitors who arrived through those doors.
 */
function LoginForm({ promoterEntry, partnerEntry }: { promoterEntry: boolean; partnerEntry: boolean }) {
  const router = useRouter()
  const params = useSearchParams()
  const requested = requestedNext(params.get('next'), params.get('callbackUrl'))
  const [showPartner, setShowPartner] = useState(partnerEntry)
  const next = safeNextPath(requested, showPartner ? '/partners' : promoterEntry ? '/promoter' : '/')
  // Door-switching keeps the context too (audit v2 C2): switching from
  // sign-in to promoter sign-up carries an explicit safe `next` along.
  const explicitNext = safeNextPath(requested, '')
  const [email, setEmail] = useState(() => params.get('email') ?? '')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const created = params.get('created') === '1'
  // Auth.js sends a refused Google sign-in back to this door with
  // ?error=OAuthAccountNotLinked (dangerous email-match linking is off,
  // so a Google identity never silently merges into a password
  // account). Name that case plainly; every other auth error stays
  // generic. A visitor who is somehow still signed in hit the other
  // refusal — the identity belongs to a different account — so the
  // wording follows the session, not just the code.
  const authError = params.get('error')
  const [doorNotice, setDoorNotice] = useState('')
  useEffect(() => {
    if (!authError) return
    if (authError !== 'OAuthAccountNotLinked') { setDoorNotice('Something went wrong while signing in. Please try again.'); return }
    let live = true
    fetch('/api/auth/session')
      .then((res) => { if (!res.ok) throw new Error('session check failed'); return res.json() })
      .then((session) => {
        if (!live) return
        setDoorNotice(session?.user
          ? 'That Google account is already connected to a different VibePeep account. Nothing has changed. This browser is still signed in — if that isn’t you, sign out first, then try again.'
          : 'That Google email already has a VibePeep account that signs in with a password. Sign in with your email and password below — afterwards you can connect Google in your account settings, and sign in either way.')
      })
      .catch(() => { if (live) setDoorNotice('Something went wrong while signing in. Please try again.') })
    return () => { live = false }
  }, [authError])

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setLoading(true)
    const ok = await Promise.race([
      establishSession(email.trim().toLowerCase(), password),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 12000)),
    ])
    setLoading(false)
    if (!ok) { setError('That email or password didn’t match. If you don’t have an account yet, create one first.'); return }
    const session = await fetch('/api/auth/session').then((res) => res.json()).catch(() => null)
    const role = session?.user?.role
    const promoterSafe = !!requested && (requested.startsWith('/promoter') || requested.startsWith('/venue') || requested.startsWith('/events/') || requested.startsWith('/contact') || requested.startsWith('/admin'))
    if (role === 'PROMOTER' || role === 'ADMIN') { router.replace(promoterSafe ? requested! : '/promoter'); return }
    if (role === 'PARTNER') { router.replace(requested?.startsWith('/partners') ? requested : '/partners'); return }
    router.replace(next)
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {showPartner && (
        <div className="rounded-xl border border-primary bg-primary/10 p-3 ring-1 ring-primary">
          <Building2 className="mb-1.5 h-5 w-5 text-primary" />
          <div className="text-sm font-semibold">Source partner</div>
          <div className="text-xs text-muted-foreground">Read-only numbers for your listings</div>
          <button type="button" className="vp-hit-link mt-[-6px] text-sm font-medium text-primary hover:underline" onClick={() => setShowPartner(false)}>Event-goer or promoter sign in</button>
        </div>
      )}
      {showPartner ? null : promoterEntry ? (
        <GoogleButton redirectTo={next} intent="PROMOTER" label="Promoter sign in with Google" />
      ) : (
        <GoogleButton redirectTo={next} />
      )}
      <div className="space-y-1.5">
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-11" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="password">Password</Label>
        <PasswordField id="password" name="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} className="h-11" />
        <p className="text-right text-sm"><Link href="/forgot-password" className="inline-block min-h-11 py-1.5 -mb-1 leading-7 text-primary font-medium hover:underline">Forgot password</Link></p>
      </div>
      {created && !error && !doorNotice && <p className="text-sm text-foreground" role="status">You’re in. Sign in with the email and password you just picked, and peek at your inbox to verify the address.</p>}
      {params.get('reset') === '1' && !error && !doorNotice && <p className="text-sm text-foreground" role="status">Password updated. Sign in with the new one.</p>}
      {doorNotice && !error && <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{doorNotice}</p>}
      {error && <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive" role="alert">{error}</p>}
      <Button type="submit" className="w-full h-11" disabled={loading}>
        {loading && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Sign in
      </Button>

      {showPartner ? (
        <p className="text-sm text-muted-foreground text-center">Partner logins are created by VibePeep. There is no public sign-up.</p>
      ) : promoterEntry ? (
        <div className="rounded-xl border border-border bg-muted/40 p-4">
          <p className="text-sm font-semibold">Promotion packages</p>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {TIERS.map((t) => (
              <div key={t.key} className="rounded-lg bg-background border border-border p-2 text-center">
                <span className="block h-1 w-6 mx-auto rounded-full mb-1.5" style={{ backgroundColor: t.color }} />
                <p className="text-xs font-semibold">{t.name}</p>
                <p className="text-xs text-muted-foreground">{formatAud(t.prices[t.headlineDays])} / {t.headlineDays} days</p>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">Plus boosts and {PRO_PLAN.name} ({PRO_PLAN.discountPct}% off everything).</p>
          <div className="mt-3 flex flex-wrap gap-x-4 gap-y-3.5 text-sm">
            <Link href="/promoters" className="vp-hit-link text-primary font-medium hover:underline">See packages & pricing</Link>
            <Link href={explicitNext ? `/signup?role=promoter&next=${encodeURIComponent(explicitNext)}` : '/signup?role=promoter'} className="vp-hit-link text-primary font-medium hover:underline">Create a promoter account</Link>
          </div>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground text-center">
          New here? <Link href={`/signup${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} className="vp-hit-link text-primary font-medium hover:underline">Create an account</Link>
        </p>
      )}
      {!showPartner && (
        <p className="text-center text-sm text-muted-foreground">
          Listing partner? <button type="button" className="font-medium text-foreground underline underline-offset-4 hover:underline" onClick={() => setShowPartner(true)}>Sign in here</button>
        </p>
      )}
    </form>
  )
}

function LoginScreen() {
  const params = useSearchParams()
  const requested = requestedNext(params.get('next'), params.get('callbackUrl'))
  const partnerEntry = params.get('as') === 'partner' || requested?.startsWith('/partners')
  const promoterEntry = params.get('as') === 'promoter' || !!requested?.startsWith('/promoter') || !!requested?.startsWith('/venue')
  return (
    <AuthShell aside={promoterEntry ? 'promoter' : partnerEntry ? 'none' : 'consumer'} title="Welcome back" subtitle="Sign in to pick up your saves, plans and reminders.">
      <LoginForm promoterEntry={!!promoterEntry} partnerEntry={!!partnerEntry} />
    </AuthShell>
  )
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}><LoginScreen /></Suspense>
  )
}
