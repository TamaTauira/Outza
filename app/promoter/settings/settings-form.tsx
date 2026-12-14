'use client'

import { useState } from 'react'
import { signOutAndRedirect } from '@/lib/sign-out'
import { toast } from 'sonner'
import { PASSWORD_RULES } from '@/lib/passwords'
import { Switch } from '@/components/ui/switch'
import { GoogleConnect } from '@/components/google-connect'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

const field = 'mt-1 h-11 w-full rounded-md border border-border bg-background px-3 text-sm'

export function SettingsForm({ email, orgName, bio, website, hasPassword, weeklyReport, venueMonthlyOptOut, emailOptIn, emailFrequency }: {
  email: string
  orgName: string
  bio: string
  website: string
  hasPassword: boolean
  weeklyReport: boolean
  venueMonthlyOptOut: boolean
  emailOptIn: boolean
  emailFrequency: string
}) {
  const [profile, setProfile] = useState({ orgName, bio, website })
  const [password, setPassword] = useState({ current: '', next: '', confirm: '' })
  const [prefs, setPrefs] = useState({ weeklyReport, venueMonthlyOptOut, emailOptIn, emailFrequency })
  const [prefBusy, setPrefBusy] = useState('')
  const [closeEmail, setCloseEmail] = useState('')
  const [closeOpen, setCloseOpen] = useState(false)
  const [busy, setBusy] = useState('')

  const saveProfile = async (event: React.FormEvent) => {
    event.preventDefault()
    setBusy('profile')
    try {
      const res = await fetch('/api/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(profile),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Could not save those details')
      toast.success('Promoter profile saved')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save those details')
    } finally { setBusy('') }
  }

  const savePassword = async (event: React.FormEvent) => {
    event.preventDefault()
    if (password.next !== password.confirm) { toast.error('New passwords don’t match'); return }
    setBusy('password')
    try {
      const res = await fetch('/api/me/password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(password),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Could not change the password')
      setPassword({ current: '', next: '', confirm: '' })
      toast.success('Password updated')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not change the password')
    } finally { setBusy('') }
  }

  const toggleWeeklyReport = async (on: boolean) => {
    setPrefBusy('weekly')
    try {
      const res = await fetch('/api/promoter/report', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ weeklyReport: on }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Could not update that setting')
      const saved = typeof data.weeklyReport === 'boolean' ? data.weeklyReport : on
      setPrefs((p) => ({ ...p, weeklyReport: saved }))
      toast.success(saved ? 'Weekly reports on' : 'Weekly reports off')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update that setting')
    } finally { setPrefBusy('') }
  }

  const patchMe = async (patch: Record<string, unknown>, key: string) => {
    setPrefBusy(key)
    try {
      const res = await fetch('/api/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(patch),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Could not update that setting')
      const u = data?.user ?? {}
      setPrefs((p) => ({
        ...p,
        venueMonthlyOptOut: typeof u.venueMonthlyOptOut === 'boolean' ? u.venueMonthlyOptOut : p.venueMonthlyOptOut,
        emailOptIn: typeof u.emailOptIn === 'boolean' ? u.emailOptIn : p.emailOptIn,
        emailFrequency: typeof u.emailFrequency === 'string' ? u.emailFrequency : p.emailFrequency,
      }))
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not update that setting')
    } finally { setPrefBusy('') }
  }

  const askClose = (event: React.FormEvent) => {
    event.preventDefault()
    if (closeEmail.trim().toLowerCase() !== email.toLowerCase()) { toast.error('Type your account email to close it'); return }
    setCloseOpen(true)
  }

  const closeAccount = async () => {
    if (busy === 'close') return
    setBusy('close')
    try {
      const res = await fetch('/api/me/close', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ confirm: closeEmail }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.error ?? 'Could not close the account')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not close the account')
      setBusy('')
      return
    }
    setCloseOpen(false)
    await signOutAndRedirect('/')
    // Only reached when sign-out failed and no navigation happened (the
    // helper already showed the error) — re-enable the form for a retry.
    setBusy('')
  }

  return (
    <main className="vp-wrap vp-page-top vp-stack px-4 pb-16 sm:px-6">
      <div>
        <p className="text-xs font-semibold text-primary">Promoter</p>
        <h1 className="mt-1 font-display text-h1">Settings</h1>
        <p className="mt-1 text-sm text-muted-foreground">{email}</p>
      </div>

      <form onSubmit={saveProfile} className="max-w-xl rounded-xl border border-border bg-card p-5 shadow-sm">
        <h2 className="font-semibold">Promoter profile</h2>
        <label className="mt-4 block text-sm font-medium">Organisation name
          <input value={profile.orgName} onChange={(e) => setProfile({ ...profile, orgName: e.target.value })} className={field} maxLength={120} />
        </label>
        <label className="mt-3 block text-sm font-medium">Website
          <input value={profile.website} onChange={(e) => setProfile({ ...profile, website: e.target.value })} className={field} placeholder="https://" />
        </label>
        <label className="mt-3 block text-sm font-medium">About
          <textarea value={profile.bio} onChange={(e) => setProfile({ ...profile, bio: e.target.value })} rows={4} className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
        </label>
        <button disabled={busy === 'profile'} className="mt-4 h-11 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60">{busy === 'profile' ? 'Saving…' : 'Save profile'}</button>
      </form>

      <section className="max-w-xl rounded-xl border border-border bg-card p-5 shadow-sm">
        <h2 className="font-semibold">Email notifications</h2>
        <div className="mt-4 flex items-center justify-between gap-3 text-sm">
          <span id="pref-weekly-label" className="font-medium">Weekly report
            <span className="block text-xs font-normal text-muted-foreground">Opens, ticket taps, saves and where people came from, straight to your inbox.</span>
          </span>
          <Switch aria-labelledby="pref-weekly-label" checked={prefs.weeklyReport} disabled={prefBusy === 'weekly'} onCheckedChange={toggleWeeklyReport} />
        </div>
        <div className="mt-4 flex items-center justify-between gap-3 text-sm">
          <span id="pref-venue-label" className="font-medium">Monthly venue stats note
            <span className="block text-xs font-normal text-muted-foreground">A monthly stats note for venue owners.</span>
          </span>
          <Switch aria-labelledby="pref-venue-label" checked={!prefs.venueMonthlyOptOut} disabled={prefBusy === 'venue'} onCheckedChange={(on) => patchMe({ venueMonthlyOptOut: !on }, 'venue')} />
        </div>
        <div className="mt-4 flex items-center justify-between gap-3 text-sm">
          <span id="pref-note-label" className="font-medium">Event picks email
            <span className="block text-xs font-normal text-muted-foreground">Upcoming keepers and new events at venues you follow.</span>
          </span>
          <Switch aria-labelledby="pref-note-label" checked={prefs.emailOptIn} disabled={prefBusy === 'note'} onCheckedChange={(on) => patchMe({ emailOptIn: on }, 'note')} />
        </div>
        {prefs.emailOptIn && (
          <div className="mt-3 flex flex-wrap gap-2">
            {['daily', 'weekly', 'monthly'].map((f) => (
              <button key={f} type="button" disabled={prefBusy === 'freq'} onClick={() => patchMe({ emailFrequency: f }, 'freq')} className={`h-9 rounded-md border px-4 text-sm disabled:opacity-60 ${prefs.emailFrequency?.toLowerCase() === f ? 'border-primary bg-primary text-primary-foreground font-semibold' : 'border-border hover:bg-muted'}`}>{f[0].toUpperCase() + f.slice(1)}</button>
            ))}
          </div>
        )}
      </section>

      {hasPassword && (
        <form onSubmit={savePassword} className="max-w-xl rounded-xl border border-border bg-card p-5 shadow-sm">
          <h2 className="font-semibold">Password</h2>
          <label className="mt-4 block text-sm font-medium">Current password
            <input type="password" autoComplete="current-password" value={password.current} onChange={(e) => setPassword({ ...password, current: e.target.value })} className={field} />
          </label>
          <label className="mt-3 block text-sm font-medium">New password
            <input type="password" autoComplete="new-password" aria-describedby="password-rules" value={password.next} onChange={(e) => setPassword({ ...password, next: e.target.value })} className={field} />
          </label>
          <p id="password-rules" className="mt-2 text-xs text-muted-foreground">{PASSWORD_RULES}</p>
          <label className="mt-3 block text-sm font-medium">Confirm new password
            <input type="password" autoComplete="new-password" value={password.confirm} onChange={(e) => setPassword({ ...password, confirm: e.target.value })} className={field} />
          </label>
          <button disabled={busy === 'password'} className="mt-4 h-11 rounded-md bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60">{busy === 'password' ? 'Saving…' : 'Update password'}</button>
        </form>
      )}

      <section className="max-w-xl rounded-xl border border-border bg-card p-5 shadow-sm">
        <h2 className="font-semibold">Google sign-in</h2>
        <div className="mt-3"><GoogleConnect returnTo="/promoter/settings" /></div>
      </section>

      <form onSubmit={askClose} className="max-w-xl rounded-xl border border-border bg-card p-5 shadow-sm">
        <h2 className="font-semibold">Close account</h2>
        <p className="mt-1 text-sm text-muted-foreground">This deletes the account. Type the account email to confirm.</p>
        <label className="mt-3 block text-sm font-medium">Account email
          <input type="email" value={closeEmail} onChange={(e) => setCloseEmail(e.target.value)} className={field} autoComplete="off" />
        </label>
        <button disabled={busy === 'close'} className="mt-4 h-11 rounded-md border border-border px-4 text-sm font-semibold disabled:opacity-60">Close account</button>
      </form>

      <AlertDialog open={closeOpen} onOpenChange={setCloseOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close this account?</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone. This deletes the account.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy === 'close'}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy === 'close'} onClick={(e) => { e.preventDefault(); void closeAccount() }} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">Close account</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </main>
  )
}
