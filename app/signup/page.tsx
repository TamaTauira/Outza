'use client'

import { Suspense, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { establishSession } from '@/lib/establish-session'
import { Loader2 } from 'lucide-react'
import { AuthShell } from '@/components/auth-shell'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import { boardDisplayName, CITIES } from '@/lib/cities'
import { GoogleButton } from '@/components/google-button'
import { postJoinPath, safeNextPath } from '@/lib/safe-next'
import { PasswordField } from '@/components/password-field'
import { PASSWORD_RULES } from '@/lib/passwords'
import { PromoterTermsCheck } from '@/components/promoter-terms-check'
import { SignupCollectionNotice } from '@/components/signup-collection-notice'
import { ProfileFields } from '@/components/profile-fields'
import { parseBirthYear, visibleAboutErrors } from '@/lib/profile-shared'

function SignupForm({ role }: { role: 'CONSUMER' | 'PROMOTER' }) {
  const router = useRouter()
  const params = useSearchParams()
  const [name, setName] = useState('')
  const [orgName, setOrgName] = useState('')
  // Arriving from a digest confirmation link, the address (and the city
  // the person asked for) come with the link — the digest box below is
  // the same offer either way, and it always starts unticked.
  const [email, setEmail] = useState(() => params.get('email') ?? '')
  const [password, setPassword] = useState('')
  // Children's Code P0 (P0-PLAN §1.1/§1.4): the birth year is asked
  // at the door, for both roles — VibePeep is 15+, and the year is
  // what every child-grade protection keys off. The API requires it
  // too; the check here only saves the round trip.
  const [birthYear, setBirthYear] = useState('')
  const [yearTouched, setYearTouched] = useState(false)
  const yearError = visibleAboutErrors(birthYear, '', { yearTouched }).yearError
  const [homeCity, setHomeCity] = useState('Sydney')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [loading, setLoading] = useState(false)
  const [agreePromoterTerms, setAgreePromoterTerms] = useState(false)
  // Children's Code P0: the digest box starts unticked — enrolment is an
  // affirmative tick only, never a pre-ticked default (P0-PLAN §4).
  const [digestOptIn, setDigestOptIn] = useState(false)
  const digestCity = (() => {
    const c = params.get('city')
    return c && CITIES.some((x) => x.name === c) ? c : null
  })()
  // The sign-in pivot keeps the return path, forwarded the same way the
  // session-failure path in onSubmit sends it to /login.
  const signInHref = (() => {
    const next = safeNextPath(params.get('next'), '')
    return next ? `/login?next=${encodeURIComponent(next)}` : '/login'
  })()
  // Audit v2 C2: a completed join lands back in the context that triggered
  // it — the page/save behind the join wall, carried in `next` — or home.
  // Never /account: that is a settings page, not a first reward. The same
  // destination serves the credentials submit and both Google buttons, so
  // no door drops the context.
  const destination = postJoinPath(params.get('next'), role)
  const explicitNext = safeNextPath(params.get('next'), '')

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setNotice('')
    if (role === 'PROMOTER' && !agreePromoterTerms) { setError('Tick that you agree to the Promoter Terms.'); return }
    const yearCheck = parseBirthYear(birthYear)
    if (yearCheck.error || yearCheck.year == null) { setYearTouched(true); setError(yearCheck.error ?? 'Enter the year you were born'); return }
    setLoading(true)
    try {
      const r = await fetch('/api/signup', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, email, password, role, orgName, birthYear: yearCheck.year, agreePromoterTerms: role === 'PROMOTER' ? agreePromoterTerms : undefined, ...(role === 'PROMOTER' ? { homeCity } : { digestOptIn, ...(digestCity ? { homeCity: digestCity } : {}) }) }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) { setError(data.error || 'Couldn’t create that account. Please give it another go.'); return }
      setNotice(data.verificationSent ? 'Account created. Signing you in… Check your email to verify the address.' : 'Account created. Signing you in… We couldn’t send the verification email just now. You can resend it from the banner.')
      const ok = await Promise.race([
        establishSession(email.trim().toLowerCase(), password),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 12000)),
      ])
      if (!ok) {
        setNotice('')
        setError('Account created. Sign in with the email and password you just chose.')
        const q = new URLSearchParams({ created: '1', email: email.trim().toLowerCase() })
        // The handoff to the login door goes through postJoinPath too:
        // only a `next` that survives it as real context is forwarded, so
        // the created=1 retry cannot land the new member on /account.
        const requested = safeNextPath(params.get('next'), '')
        if (requested && destination === requested) q.set('next', destination)
        router.push(`/login?${q.toString()}`)
        return
      }
      router.replace(destination)
    } catch (err) {
      console.error(err)
      setError('Oops, that one didn’t land. Give it another go.')
    } finally {
      setLoading(false)
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      {role === 'PROMOTER' && <PromoterTermsCheck id="signup-promoter-terms" checked={agreePromoterTerms} onChange={setAgreePromoterTerms} />}
      {role === 'PROMOTER' ? (
        agreePromoterTerms
          ? <GoogleButton redirectTo={destination} intent="PROMOTER" label="Sign up with Google" />
          : <p className="text-xs text-muted-foreground">Tick the Promoter Terms above before signing up with Google.</p>
      ) : <GoogleButton redirectTo={destination} label="Sign up with Google" digestOptIn={digestOptIn} />}
      <SignupCollectionNotice showDigestSentence={role === 'CONSUMER'} />
      <div className="space-y-1.5">
        <Label htmlFor="name">Your name</Label>
        <Input id="name" name="name" required value={name} onChange={(e) => setName(e.target.value)} className="h-11" />
      </div>
      {role === 'PROMOTER' && (
        <div className="space-y-1.5">
          <Label htmlFor="orgName">Promoter / venue name</Label>
          <Input id="orgName" name="orgName" value={orgName} onChange={(e) => setOrgName(e.target.value)} className="h-11" placeholder="e.g. Harbour Nights Presents" />
        </div>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="email">Email</Label>
        <Input id="email" name="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="h-11" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="password">Password</Label>
        <PasswordField id="password" name="password" autoComplete="new-password" required minLength={8} value={password} onChange={(e) => setPassword(e.target.value)} className="h-11" aria-describedby="password-rules" />
        <p id="password-rules" className="text-xs text-muted-foreground">{PASSWORD_RULES}</p>
      </div>
      <ProfileFields
        idPrefix="signup"
        birthYear={birthYear}
        homePostcode=""
        onBirthYear={setBirthYear}
        onPostcode={() => {}}
        hidePostcode
        yearError={yearError}
        onBirthYearBlur={() => setYearTouched(true)}
      />
      {role === 'PROMOTER' && (
        <div className="space-y-1.5">
          <Label htmlFor="homeCity">Home city</Label>
          <select id="homeCity" value={homeCity} onChange={(e) => setHomeCity(e.target.value)}
            className="w-full h-11 rounded-md border border-input bg-background px-3 text-sm">
            {CITIES.map((c) => <option key={c.name} value={c.name}>{boardDisplayName(c.name)}</option>)}
          </select>
        </div>
      )}
      {role === 'CONSUMER' && (
        <div className="flex items-start gap-3 text-sm">
          {/* Audit v3 H10 / v4 N5: the hit area is the box LABEL itself —
              44×44px while the visual box stays 16px. The label is offset
              by -14px margins so its layout footprint is unchanged, and
              the text is a second label for the same input, so tapping
              the words toggles the box exactly as before. */}
          <label htmlFor="signup-digest" className="-m-3.5 grid h-11 w-11 shrink-0 cursor-pointer place-items-center">
            <input id="signup-digest" type="checkbox" checked={digestOptIn} onChange={(e) => setDigestOptIn(e.target.checked)} className="h-4 w-4 accent-[hsl(var(--primary))]" />
          </label>
          <label htmlFor="signup-digest" className="cursor-pointer">Email me the weekly digest — the weekend’s best gigs, markets and free things, every Thursday. Free.</label>
        </div>
      )}
      {notice && <p className="text-sm text-foreground" role="status">{notice}</p>}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <Button type="submit" className="w-full h-11" disabled={loading}>
        {loading && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Create Account
      </Button>
      <p className="text-xs text-muted-foreground text-center">
        By creating an account you agree to our <Link href="/terms" className="vp-hit-link underline hover:text-foreground">terms</Link>, <Link href="/disclaimer" className="vp-hit-link underline hover:text-foreground">disclaimer</Link> and <Link href="/privacy" className="vp-hit-link underline hover:text-foreground">privacy policy</Link>.
      </p>
      <p className="text-sm text-muted-foreground text-center">
        Already have an account? <Link href={signInHref} className="vp-hit-link text-primary font-medium hover:underline">Sign in</Link>
      </p>
      <p className="text-sm text-muted-foreground text-center">
        {role === 'PROMOTER' ? (
          <>Here for the gigs? <Link href={explicitNext ? `/signup?next=${encodeURIComponent(explicitNext)}` : '/signup'} className="vp-hit-link text-primary font-medium hover:underline">Join as an event-goer</Link></>
        ) : (
          <>Run events? <Link href={explicitNext ? `/signup?role=promoter&next=${encodeURIComponent(explicitNext)}` : '/signup?role=promoter'} className="vp-hit-link text-primary font-medium hover:underline">Create a promoter account</Link></>
        )}
      </p>
    </form>
  )
}

function SignupScreen() {
  const params = useSearchParams()
  const role = params.get('role') === 'promoter' ? 'PROMOTER' : 'CONSUMER'
  return (
    <AuthShell
      aside={role === 'PROMOTER' ? 'promoter' : 'consumer'}
      title={role === 'PROMOTER' ? 'Get amongst it' : 'Join VibePeep — free'}
      subtitle={role === 'PROMOTER' ? 'Free for event-goers. Promoters, step right up.' : 'Save the gigs you love, get a reminder the day before, and find your saves on every device.'}
    >
      <SignupForm role={role} />
    </AuthShell>
  )
}

export default function SignupPage() {
  return (
    <Suspense fallback={null}><SignupScreen /></Suspense>
  )
}
