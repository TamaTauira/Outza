'use client'

import { useEffect, useState } from 'react'
import { signIn } from 'next-auth/react'
import { toast } from 'sonner'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { GoogleMark } from '@/components/google-button'
import type { GoogleLinkReturn } from '@/lib/google-link'

type GoogleState = { connected: boolean; canDisconnect: boolean }

/**
 * The Connect Google control for the settings surfaces. Connecting is a
 * deliberate act from inside a signed-in session: the button first asks
 * /api/me/google to mint the signed intent cookie, then starts the
 * Google flow. Auth.js links the identity to this account only — an
 * identity that already belongs to a different account is refused, and
 * the refusal lands back here with ?google=inuse.
 */
export function GoogleConnect({ returnTo }: { returnTo: GoogleLinkReturn }) {
  const [state, setState] = useState<GoogleState | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const result = params.get('google')
    if (result === 'connected') toast.success('Google connected — you can now sign in with Google or your password.')
    if (result === 'inuse') toast.error('That Google account is already connected to a different VibePeep account, so it can’t be connected here. Nothing has changed.')
    if (result) {
      // The intent is single-use: burn any remnant so it cannot replay
      // against a later sign-in (the callback clears it too, when it
      // was the one that consumed it).
      void fetch('/api/me/google/clear', { method: 'POST' }).catch(() => {})
      params.delete('google')
      const qs = params.toString()
      window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : ''))
    }
    let live = true
    fetch('/api/me/google', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live && d) setState({ connected: !!d.connected, canDisconnect: !!d.canDisconnect }) })
      .catch(() => {})
    return () => { live = false }
  }, [])

  const connect = async () => {
    setBusy(true)
    try {
      const res = await fetch('/api/me/google', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ returnTo }),
      })
      if (!res.ok) throw new Error('mint failed')
      // The marker rides the callbackUrl so a genuine fresh link lands
      // with the same ?google=connected confirmation the callback's
      // own early return produces for the already-connected case. (The
      // callback cannot add it for a fresh link: returning a string
      // there would pre-empt core before it links anything.)
      await signIn('google', { redirectTo: `${returnTo}?google=connected` })
    } catch (err) {
      console.error(err)
      toast.error('Could not start the Google connection. Please try again.')
      setBusy(false)
    }
  }

  const disconnect = async () => {
    setBusy(true)
    try {
      const res = await fetch('/api/me/google', { method: 'DELETE' })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(typeof d?.error === 'string' ? d.error : 'Could not disconnect Google')
      setState({ connected: false, canDisconnect: false })
      toast.success('Google disconnected. Your password still signs you in.')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not disconnect Google')
    } finally { setBusy(false) }
  }

  if (!state) return null

  if (!state.connected) {
    return (
      <div>
        <p className="text-sm text-muted-foreground">Prefer Google? Connect it to this account and sign in either way. It only ever connects while you are signed in here — never by matching email addresses behind your back.</p>
        <Button type="button" variant="outline" className="mt-3 h-11 bg-background" disabled={busy} onClick={() => { void connect() }}>
          {busy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <GoogleMark />}Connect Google
        </Button>
      </div>
    )
  }

  return (
    <div>
      <p className="text-sm text-muted-foreground">Google is connected, so you can sign in with Google or your password.</p>
      {state.canDisconnect ? (
        <Button type="button" variant="outline" className="mt-3 h-11 bg-background" disabled={busy} onClick={() => { void disconnect() }}>
          {busy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Disconnect Google
        </Button>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">Google is the only way this account signs in, so it can’t be disconnected.</p>
      )}
    </div>
  )
}
