'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { Loader2, X } from 'lucide-react'
import { useSaved } from '@/lib/saved'
import { consumerVerifyBannerVisible } from '@/lib/verify-banner'

function promoterSurface(pathname: string): boolean {
  return pathname.startsWith('/promoter') || pathname.startsWith('/venue') || /\/events\/[^/]+\/manage/.test(pathname)
}

const dismissKey = (userId: string) => `vp-verify-banner-dismissed:${userId}`

/**
 * Shown to a signed-in person until their email is verified. Browsing stays open.
 * The consumer banner is not a minute-one nag: it waits until the person has
 * saved something (R-54), and one tap dismisses it for good — the dismissal is
 * kept on this device and on the account (app/api/me/verify-banner), so it is
 * honoured on every device and browser the person signs in on.
 * The consumer banner also stays out of the Ask overlay while Ask is open.
 * The promoter (embed) variant stays immediate — verification gates publishing.
 */
export function VerifyEmailBanner({ embed = false }: { embed?: boolean }) {
  const pathname = usePathname() || ''
  const { data, status } = useSession()
  const { saved } = useSaved()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [dismissed, setDismissed] = useState(false)
  const [askOpen, setAskOpen] = useState(false)
  const userId = status === 'authenticated' ? data?.user?.id ?? null : null

  useEffect(() => {
    // Ask is an overlay owned by the nav, which publishes its open state
    // as the vp-ask-open class on <html> — the same signal the bottom
    // nav itself reads. The banner tracks it so it never renders over
    // the Ask overlay, and comes back when Ask closes.
    const root = document.documentElement
    const sync = () => setAskOpen(root.classList.contains('vp-ask-open'))
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!userId) { setDismissed(false); return }
    let local = false
    try { local = localStorage.getItem(dismissKey(userId)) === '1' } catch { local = false }
    setDismissed(local)
    if (embed) return
    let live = true
    // The account dismissal is the cross-device source of truth; the
    // device copy above keeps the banner from flashing while it loads.
    // A failed read leaves the device state standing — never an error.
    fetch('/api/me/verify-banner')
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!live || !body?.dismissed) return
        setDismissed(true)
        try { localStorage.setItem(dismissKey(userId), '1') } catch {}
      })
      .catch(() => {})
    return () => { live = false }
  }, [userId, embed])

  const onPromoter = promoterSurface(pathname)
  if (onPromoter !== embed) return null
  if (status !== 'authenticated' || !data?.user?.id || data.user.verified) return null
  if (!embed && !consumerVerifyBannerVisible({ verified: !!data.user.verified, dismissed, savedCount: saved.length, askOpen })) return null

  async function resend() {
    setBusy(true)
    setNote('')
    try {
      const res = await fetch('/api/auth/verify-email', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ resend: true }),
      })
      const body = await res.json().catch(() => ({}))
      if (body.already) setNote('This email is already verified.')
      else if (body.limited) setNote('A link was sent recently. Check your inbox, then try again in an hour.')
      else if (body.sent) setNote('Link sent. Check your inbox.')
      else setNote('We couldn’t send just now. Try again shortly.')
    } catch {
      setNote('We couldn’t send just now. Try again shortly.')
    } finally {
      setBusy(false)
    }
  }

  function dismiss() {
    if (userId) {
      try { localStorage.setItem(dismissKey(userId), '1') } catch {}
      // Persist on the account too, so the dismissal follows the person
      // to their other devices. Best effort: the device copy above has
      // already hidden the banner for this session.
      void fetch('/api/me/verify-banner', { method: 'POST' }).catch(() => {})
    }
    setDismissed(true)
  }

  return (
    <div className="border-b border-border bg-primary/10 py-2 text-sm text-foreground">
      <div className="vp-wrap flex flex-wrap items-center justify-between gap-2 px-4 sm:px-6">
        <p>{data.user.role === 'PROMOTER' || data.user.role === 'ADMIN' ? 'Verify your email to publish events and run campaigns.' : 'Confirm your email so we can send reminders. You can keep browsing and saving.'}</p>
        <div className="flex items-center gap-1">
          <button type="button" onClick={resend} disabled={busy} className="inline-flex h-9 items-center font-semibold text-primary underline disabled:opacity-60">
            {busy && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Send the link again
          </button>
          {!embed && (
            <button type="button" onClick={dismiss} aria-label="Dismiss" className="inline-flex h-9 w-9 items-center justify-center rounded-full text-muted-foreground hover:text-foreground">
              <X className="h-4 w-4" aria-hidden />
            </button>
          )}
        </div>
      </div>
      {note && <p className="vp-wrap mt-1 px-4 text-xs sm:px-6" role="status">{note}</p>}
    </div>
  )
}
