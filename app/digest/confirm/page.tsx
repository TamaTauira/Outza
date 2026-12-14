'use client'

import { Suspense, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Page } from '@/components/layout/page'
import { PageShell } from '@/components/page-shell'
import { Button } from '@/components/ui/button'
import { DigestCapture } from '@/components/digest-capture'
import { CITY_NAMES } from '@/lib/cities'

type State =
  | { kind: 'ask'; city: string }
  | { kind: 'working' }
  | { kind: 'account'; city: string }
  | { kind: 'promoter' }
  | { kind: 'new'; city: string; email: string }
  | { kind: 'invalid' }

function ConfirmInner() {
  const params = useSearchParams()
  const rawCity = params.get('c') ?? ''
  const city = CITY_NAMES.includes(rawCity) ? rawCity : ''
  const email = params.get('e') ?? ''
  const [state, setState] = useState<State>(
    email && city ? { kind: 'ask', city } : { kind: 'invalid' },
  )

  // Nothing enrols on page load: the opt-in completes only on this
  // deliberate tap, so a mail client's link preview can never confirm
  // on the person's behalf.
  async function confirm() {
    setState({ kind: 'working' })
    try {
      const r = await fetch('/api/digest/confirm', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          e: params.get('e') ?? '',
          c: params.get('c') ?? '',
          x: params.get('x') ?? '',
          y: params.get('y') ?? '',
          k: params.get('k') ?? '',
        }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok || !data.ok) { setState({ kind: 'invalid' }); return }
      if (data.account && data.enrolled) setState({ kind: 'account', city: String(data.city ?? city) })
      else if (data.account) setState({ kind: 'promoter' })
      else setState({ kind: 'new', city: String(data.city ?? city), email })
    } catch {
      setState({ kind: 'invalid' })
    }
  }

  return (
    <Page className="flex min-h-[60vh] flex-col items-center justify-center py-16 text-center">
      <div className="flex w-full max-w-xl flex-col items-center">
        {state.kind === 'ask' && (
          <>
            <h1 className="font-display text-h1">Confirm your digest.</h1>
            <p className="mt-2 text-base text-muted-foreground">
              One tap and {state.city}’s weekend digest is yours — the best gigs, markets and free things, every Thursday. Free.
            </p>
            <Button className="mt-6" onClick={confirm}>Confirm my digest</Button>
            <p className="mt-4 text-sm text-muted-foreground">Didn’t ask for this? Close the page and nothing happens.</p>
          </>
        )}
        {state.kind === 'working' && (
          <>
            <h1 className="font-display text-h1">One moment…</h1>
            <p className="mt-2 text-base text-muted-foreground">Confirming your digest.</p>
          </>
        )}
        {state.kind === 'account' && (
          <>
            <h1 className="font-display text-h1">You’re on the list.</h1>
            <p className="mt-2 text-base text-muted-foreground">
              Your first {state.city} digest lands on Thursday. You can switch it off any time in Your account.
            </p>
            <Button asChild className="mt-6"><Link href="/account#inbox">Go to your account</Link></Button>
          </>
        )}
        {state.kind === 'promoter' && (
          <>
            <h1 className="font-display text-h1">That account runs events.</h1>
            <p className="mt-2 text-base text-muted-foreground">
              The weekly digest is for event-goers, so nothing was switched on. Promoter accounts get their own reports instead.
            </p>
            <Button asChild className="mt-6"><Link href="/account">Go to your account</Link></Button>
          </>
        )}
        {state.kind === 'new' && (
          <>
            <h1 className="font-display text-h1">Nearly there.</h1>
            <p className="mt-2 text-base text-muted-foreground">
              Join free and the digest is yours — your email’s already filled in.
            </p>
            <Button asChild className="mt-6">
              <Link href={`/signup?email=${encodeURIComponent(state.email)}&digest=1&city=${encodeURIComponent(state.city)}`}>
                Join free
              </Link>
            </Button>
          </>
        )}
        {state.kind === 'invalid' && (
          <>
            <h1 className="font-display text-h1">That link’s past its best.</h1>
            <p className="mt-2 text-base text-muted-foreground">
              Confirmation links last 7 days. Pop your email in again and we’ll send a fresh one.
            </p>
            <div className="mt-6 w-full text-left">
              <DigestCapture />
            </div>
          </>
        )}
      </div>
    </Page>
  )
}

export default function DigestConfirmPage() {
  return (
    <PageShell>
      <main className="vp-orb-safe">
        <Suspense fallback={null}>
          <ConfirmInner />
        </Suspense>
      </main>
    </PageShell>
  )
}
