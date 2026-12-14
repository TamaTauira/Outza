'use client'

import { useState } from 'react'
import { signIn } from 'next-auth/react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { safeNextPath } from '@/lib/safe-next'

/** The Google "G" mark, shared by the sign-in button and the settings connect control. */
export function GoogleMark({ className = 'w-4 h-4 mr-2' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />
    </svg>
  )
}

export function GoogleButton({ redirectTo, label = 'Continue with Google', intent, digestOptIn }: { redirectTo: string; label?: string; intent?: 'PROMOTER' | 'CONSUMER'; digestOptIn?: boolean }) {
  const [loading, setLoading] = useState(false)
  const destination = safeNextPath(redirectTo, '/')
  return (
    <>
      <Button type="button" variant="outline" className="w-full h-11 bg-background" disabled={loading}
        onClick={() => {
          // The role intent is now read at the age step, not at
          // creation (red review H1: the role lands only when the
          // first birth year is declared), so — like the digest
          // cookie below — it must live a day, not ten minutes: a
          // Google sign-up is activation-pending until the age step
          // is completed, and the step is what reads this cookie.
          document.cookie = intent ? `vp-auth-role=${intent}; Path=/; Max-Age=86400; SameSite=Lax` : 'vp-auth-role=; Path=/; Max-Age=0'
          // The sign-up form's digest box rides the same cookie route as
          // the role intent. The box starts unticked, so the cookie
          // carries '1' only from an affirmative tick — and unticking is
          // honoured for a Google sign-up too. No prop (e.g. the login
          // door) clears it, so a stale answer can never leak into a
          // later flow. The cookie lives a day, not ten minutes: a
          // Google sign-up is activation-pending until the age step is
          // completed, and the step — not account creation — is what
          // reads this cookie and applies the tick (P0-PLAN §1.2).
          document.cookie = digestOptIn === undefined
            ? 'vp-auth-digest=; Path=/; Max-Age=0'
            : `vp-auth-digest=${digestOptIn ? '1' : '0'}; Path=/; Max-Age=86400; SameSite=Lax`
          setLoading(true)
          signIn('google', { redirectTo: destination }).catch((e) => { console.error(e); setLoading(false) })
        }}>
        {loading ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <GoogleMark />}
        {label}
      </Button>
      <div className="flex items-center gap-3 text-xs uppercase tracking-wider text-muted-foreground">
        <span className="h-px flex-1 bg-border" />or<span className="h-px flex-1 bg-border" />
      </div>
    </>
  )
}
