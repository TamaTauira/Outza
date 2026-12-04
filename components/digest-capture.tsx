'use client'

import { useEffect, useId, useState } from 'react'
import { useSession } from 'next-auth/react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import Link from 'next/link'
import { readCity } from '@/lib/city-pref'
import { CITY_NAMES, DEFAULT_CITY } from '@/lib/cities'

export const DIGEST_CAPTURE_HEADING = (city: string) => `${city}’s weekend, every Thursday. Free.`
export const DIGEST_CAPTURE_LEDE = 'One short email with the best of the weekend — gigs, markets and free things. No spam, unsubscribe anytime.'
export const DIGEST_CAPTURE_BUTTON = 'Get the digest'
export const DIGEST_CAPTURE_SENT = 'Check your inbox — tap the link in the email to confirm, and your first digest lands on Thursday.'

// N3 (Ruthless Audit v3): the footer's end-of-page join block is the same
// capture in a compact cut — the audit's line verbatim (city-aware), the
// email field and the Join free button, one row each. Same submit path,
// same double opt-in; only the presentation differs.
export const DIGEST_CAPTURE_JOIN_HEADING = (city: string) => `${city}’s weekend, every Thursday.`
export const DIGEST_CAPTURE_JOIN_BUTTON = 'Join free'

// APP 5 collection notice (footer slim-down, 2026-12-04): travels with the
// form in both variants. Grounded in the digest subscribe route + lib/digest-capture:
// the endpoint stores nothing — it emails a signed confirmation link via the
// site's email service (lib/email), and nobody is subscribed until that link
// is tapped. Digest emails carry an unsubscribe (lib/newsletter).
export const DIGEST_COLLECTION_NOTICE =
  'VibePeep collects your email address to send you the weekly digest. We email you a confirmation link first — nothing is stored and you are not subscribed until you tap it — and our email service sends that message. Unsubscribe anytime; every digest carries an unsubscribe link. You can ask us to access or correct your details, or make a complaint, as set out in our'

export function DigestCollectionNotice() {
  return (
    <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
      {DIGEST_COLLECTION_NOTICE} <Link href="/privacy" className="underline hover:text-foreground">Privacy Policy</Link>.
    </p>
  )
}

/**
 * The site's email capture (B3, R-02): one field, one button, for
 * signed-out visitors. Subscribing is a double opt-in — the form asks the
 * subscribe endpoint to email a confirmation link, and the digest only
 * starts when the person taps it. Signed-in members manage the same
 * digest in Your account, so the block hides for them.
 */
export function DigestCapture({ city: cityProp, className, variant = 'card' }: { city?: string; className?: string; variant?: 'card' | 'join' }) {
  const { status } = useSession()
  const inputId = useId()
  const [email, setEmail] = useState('')
  const [city, setCity] = useState('')
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle')
  const [error, setError] = useState('')

  useEffect(() => {
    if (cityProp) { setCity(cityProp); return }
    const stored = readCity()
    if (stored) setCity(stored)
  }, [cityProp])

  if (status !== 'unauthenticated') return null
  const place = city && CITY_NAMES.includes(city) ? city : DEFAULT_CITY

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault()
    setState('sending')
    setError('')
    try {
      const r = await fetch('/api/digest/subscribe', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), city: place }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) {
        setError(data.error || 'That didn’t go through. Give it another go.')
        setState('error')
        return
      }
      setState('sent')
    } catch {
      setError('That didn’t go through. Give it another go.')
      setState('error')
    }
  }

  if (variant === 'join') {
    return (
      <section aria-label="Get the weekly digest" className={`w-full max-w-[26rem] rounded-3xl border border-border bg-card px-5 py-5 sm:px-6 ${className ?? ''}`}>
        <h2 className="font-display text-2xl leading-tight">{DIGEST_CAPTURE_JOIN_HEADING(place)}</h2>
        {state === 'sent' ? (
          <p className="mt-3 text-sm font-medium" role="status">{DIGEST_CAPTURE_SENT}</p>
        ) : (
          <form onSubmit={onSubmit} className="mt-3 flex flex-col gap-2">
            <label htmlFor={inputId} className="sr-only">Email address</label>
            <Input
              id={inputId}
              type="email"
              autoComplete="email"
              required
              placeholder="Email address"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="h-11"
            />
            <Button type="submit" className="h-11" disabled={state === 'sending'}>
              {state === 'sending' ? 'Sending…' : DIGEST_CAPTURE_JOIN_BUTTON}
            </Button>
          </form>
        )}
        {state === 'error' && error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
        <DigestCollectionNotice />
      </section>
    )
  }

  return (
    <section aria-label="Get the weekly digest" className={`rounded-3xl border border-border bg-card px-5 py-6 sm:px-7 ${className ?? ''}`}>
      <h2 className="font-display text-h2">{DIGEST_CAPTURE_HEADING(place)}</h2>
      <p className="mt-2 max-w-[var(--vp-measure)] text-sm leading-relaxed text-muted-foreground">{DIGEST_CAPTURE_LEDE}</p>
      {state === 'sent' ? (
        <p className="mt-4 text-sm font-medium" role="status">{DIGEST_CAPTURE_SENT}</p>
      ) : (
        <form onSubmit={onSubmit} className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
          <label htmlFor={inputId} className="sr-only">Email address</label>
          <Input
            id={inputId}
            type="email"
            autoComplete="email"
            required
            placeholder="Email address"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="h-11 sm:max-w-xs"
          />
          <Button type="submit" className="h-11" disabled={state === 'sending'}>
            {state === 'sending' ? 'Sending…' : DIGEST_CAPTURE_BUTTON}
          </Button>
        </form>
      )}
      {state === 'error' && error && <p className="mt-3 text-sm text-destructive" role="alert">{error}</p>}
      <DigestCollectionNotice />
    </section>
  )
}
