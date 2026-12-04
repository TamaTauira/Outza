'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { Loader2, X } from 'lucide-react'
import { useSaved } from '@/lib/saved'

function promoterSurface(pathname: string): boolean {
  return pathname.startsWith('/promoter') || pathname.startsWith('/venue') || /\/events\/[^/]+\/manage/.test(pathname)
}

/**
 * The one surface where the banner lives (v5 H4): the account, where
 * the email address itself is managed. /profile and /settings redirect
 * to /account, so no visit rests on them; the account's own subpaths
 * count too.
 */
function accountSurface(pathname: string): boolean {
  return pathname === '/account' || pathname.startsWith('/account/')
}

const dismissKey = (userId: string) => `vp-verify-banner-dismissed:${userId}`

/**
 * Shown to a signed-in person until their email is verified. Browsing stays open.
 * The consumer banner is not a minute-one nag: it waits until the person has
 * saved something (R-54) — and that gate reads the account's FULL save list
 * (allSaved: every save the account holds, past events included), never the
 * upcoming-only `saved` list. Audit v9 N1: the upcoming-only list drops a
 * save the moment its event is past (isPastEvent in lib/seo, applied in
 * lib/saved), so a banner gated on it silently expired as soon as a new
 * member's only saved event ended — for a listing ending 23:59, at 23:59 on
 * its day — while the account stayed unverified and the banner undismissed.
 * Holding a save is a stable account fact; an event still being upcoming is
 * not, so visibility now rests only on stable facts: signed in, unverified,
 * undismissed, and the account holds at least one save.
 * One tap dismisses it for good: the dismissal is
 * kept on this device and on the account (emailBannerDismissedAt, written via
 * /api/me/verify-banner), so it is honoured on every device and browser.
 * The consumer banner also stays out of the Ask overlay while Ask is open.
 * The promoter (embed) variant stays immediate — verification gates publishing.
 *
 * Placement (v5 H4, superseding P6): the consumer banner lives in one
 * place only — the account surface, where the email address itself is
 * managed. It no longer follows a member onto Saved, and the P6 home
 * escalation (a saved event starting tomorrow, its day-before reminder
 * due and unsendable) no longer brings it back onto home either: the
 * reminder-due fact is still computed server-side and reported on the
 * same route's GET, but the banner does not act on it. Dismissal is
 * untouched by placement: dismiss on the account and it stays dismissed
 * everywhere.
 */
export function VerifyEmailBanner({ embed = false }: { embed?: boolean }) {
  const pathname = usePathname() || ''
  const { data, status } = useSession()
  const { allSaved } = useSaved()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [dismissed, setDismissed] = useState(false)
  const userId = status === 'authenticated' ? data?.user?.id ?? null : null
  const serverDismissed = status === 'authenticated' ? !!data?.user?.emailBannerDismissed : false
  const [askOpen, setAskOpen] = useState(false)

  useEffect(() => {
    // Ask is an overlay owned by the nav, which publishes its open state as
    // the vp-ask-open class on <html>. The consumer banner tracks it so it
    // never renders over the Ask overlay, and returns when Ask closes.
    // Dismissal state is not altered by Ask opening or closing.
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
    // Either flag dismisses: the account flag (set on any device) wins the
    // merge, and is back-filled into this device's copy so the banner stays
    // dismissed even before the next session refresh lands.
    if (serverDismissed && !local) { try { localStorage.setItem(dismissKey(userId), '1') } catch {} }
    setDismissed(local || serverDismissed)
  }, [userId, serverDismissed])

  const onPromoter = promoterSurface(pathname)
  if (onPromoter !== embed) return null
  if (status !== 'authenticated' || !data?.user?.id || data.user.verified) return null
  if (!embed && (dismissed || allSaved.length === 0 || askOpen)) return null
  // Placement (v5 H4): off the account surface the consumer banner
  // stands down, however eligible the account otherwise is.
  if (!embed && !accountSurface(pathname)) return null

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
    // Optimistic: hide now and keep the device flag, then persist on the
    // account. If the write fails, roll both back so the person is never
    // told a dismissal stuck when it did not. A 200 with persisted:false
    // means the account column is not live yet — the device flag still
    // honours the dismissal here, exactly as before this route existed.
    const wasDismissed = dismissed
    if (userId) { try { localStorage.setItem(dismissKey(userId), '1') } catch {} }
    setDismissed(true)
    if (!userId) return
    void (async () => {
      try {
        const res = await fetch('/api/me/verify-banner', { method: 'POST' })
        if (!res.ok) throw new Error('dismiss write failed')
      } catch {
        setDismissed(wasDismissed)
        if (!wasDismissed) { try { localStorage.removeItem(dismissKey(userId)) } catch {} }
      }
    })()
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
