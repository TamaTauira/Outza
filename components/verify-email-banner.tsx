'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { useSession } from 'next-auth/react'
import { Loader2, X } from 'lucide-react'
import { useSaved } from '@/lib/saved'
import { readJson } from '@/lib/client-fetch'

function promoterSurface(pathname: string): boolean {
  return pathname.startsWith('/promoter') || pathname.startsWith('/venue') || /\/events\/[^/]+\/manage/.test(pathname)
}

/**
 * The surfaces where reminders are managed (P6 placement): Saved and
 * the account. /profile and /settings redirect to /account, so no
 * visit rests on them; the account's own subpaths count too.
 */
function accountSurface(pathname: string): boolean {
  return pathname === '/saved' || pathname.startsWith('/saved/') || pathname === '/account' || pathname.startsWith('/account/')
}

const ESCALATION_COPY = 'Confirm your email today — a saved event is coming up and its reminder can’t be sent yet.'

const dismissKey = (userId: string) => `vp-verify-banner-dismissed:${userId}`

/**
 * Shown to a signed-in person until their email is verified. Browsing stays open.
 * The consumer banner is not a minute-one nag: it waits until the person has
 * saved something (R-54), and one tap dismisses it for good: the dismissal is
 * kept on this device and on the account (emailBannerDismissedAt, written via
 * /api/me/verify-banner), so it is honoured on every device and browser.
 * The consumer banner also stays out of the Ask overlay while Ask is open.
 * The promoter (embed) variant stays immediate — verification gates publishing.
 *
 * Placement (P6, H6): the consumer banner lives only where reminders are
 * managed — Saved and the account surfaces. It no longer spends the top of
 * every page on an account chore. The one return elsewhere is the home
 * escalation: when a saved event starts tomorrow, its day-before reminder
 * is due and cannot be sent to an unconfirmed address, so the banner comes
 * back on home for that day with the escalation wording (the server works
 * the fact out in lib/reminder-due and reports it on the same route's
 * GET). Dismissal is untouched by placement: dismiss anywhere and it
 * stays dismissed everywhere, escalation included.
 */
export function VerifyEmailBanner({ embed = false }: { embed?: boolean }) {
  const pathname = usePathname() || ''
  const { data, status } = useSession()
  const { saved } = useSaved()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [dismissed, setDismissed] = useState(false)
  const userId = status === 'authenticated' ? data?.user?.id ?? null : null
  const serverDismissed = status === 'authenticated' ? !!data?.user?.emailBannerDismissed : false
  const isVerified = status === 'authenticated' ? !!data?.user?.verified : false
  const [askOpen, setAskOpen] = useState(false)
  // The escalation fact, stamped with the account it was read for: on
  // an in-place account switch the old account's fact must never paint
  // for the new one, even for the frames before the re-read lands.
  const [reminderDue, setReminderDue] = useState<{ userId: string; due: boolean } | null>(null)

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

  useEffect(() => {
    // The home escalation's fact comes from the server (it needs the
    // account's saved events, in their own timezones): asked for only
    // on home, only for someone the banner could otherwise show for.
    // A failed read simply means no escalation today.
    if (pathname !== '/' || !userId || isVerified || dismissed || saved.length === 0) return
    let live = true
    readJson<{ reminderDue?: boolean }>('/api/me/verify-banner').then((result) => {
      if (live && result.ok) setReminderDue({ userId, due: result.data?.reminderDue === true })
    })
    return () => { live = false }
  }, [pathname, userId, isVerified, dismissed, saved.length])

  const onPromoter = promoterSurface(pathname)
  if (onPromoter !== embed) return null
  if (status !== 'authenticated' || !data?.user?.id || data.user.verified) return null
  if (!embed && (dismissed || saved.length === 0 || askOpen)) return null
  // Placement (P6): off the account surfaces, the consumer banner
  // renders only as the home escalation; everywhere else it stands
  // down, however eligible the account otherwise is.
  const escalation = !embed && pathname === '/' && reminderDue !== null && reminderDue.userId === userId && reminderDue.due
  if (!embed && !accountSurface(pathname) && !escalation) return null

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
        <p>{escalation ? ESCALATION_COPY : data.user.role === 'PROMOTER' || data.user.role === 'ADMIN' ? 'Verify your email to publish events and run campaigns.' : 'Confirm your email so we can send reminders. You can keep browsing and saving.'}</p>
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
