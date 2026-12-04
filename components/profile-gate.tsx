'use client'

import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { ProfileFields } from '@/components/profile-fields'
import { boardDisplayName, CITIES } from '@/lib/cities'
import { isPostcode, parseBirthYear } from '@/lib/profile-shared'
import { readJson } from '@/lib/client-fetch'
import { isGateLocallyDismissed, markGateLocallyDismissed, profileGateNeeded, shouldShowProfileGate } from '@/lib/profile-gate-logic'

const safeLocalStorage = () => { try { return localStorage } catch { return null } }

interface GateUser {
  id?: string
  role?: string
  birthYear?: number | null
  homePostcode?: string | null
  homeCity?: string | null
}

/**
 * The post-join step (D2): home city, birth year and postcode are
 * asked after the account exists, not at the door. The fields, copy
 * and collection are owner-settled and unchanged.
 *
 * Presentation (Ruthless Audit v4, C2 — regression of v3 C6): this
 * card's ONLY appearance is inline at the top of the account page.
 * It is not a dialog, has no overlay and is not mounted anywhere
 * else (the root providers no longer mount it), so it can never
 * intercept the home landing or pause a page and swallow a tap —
 * there is no layer to do either. A member meets it at a natural
 * break: when they choose to open their account.
 *
 * Dismissal: "Skip for now" is recorded on the account via
 * POST /api/me/profile-gate (User.profileGateDismissedAt). Once
 * skipped — or completed, which sets the birth year the need is
 * derived from — the card never renders again for that account, on
 * any device. The same fields stay editable below in "About you".
 * Until the additive account column is live the route answers
 * persisted:false and the skip falls back to a device-local flag,
 * the verify-email banner's pattern.
 */
export function ProfileGate({ user, onSaved }: { user: GateUser; onSaved: () => void }) {
  const needed = profileGateNeeded(user)
  const uid = user.id
  const [birthYear, setBirthYear] = useState('')
  const [homePostcode, setHomePostcode] = useState(user.homePostcode ?? '')
  const [homeCity, setHomeCity] = useState(user.homeCity ?? 'Sydney')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [skipping, setSkipping] = useState(false)
  // null = the account's dismissal record has not been read yet; the
  // card waits for it rather than flashing at a member who skipped.
  const [serverDismissed, setServerDismissed] = useState<boolean | null>(null)
  const [localDismissed, setLocalDismissed] = useState(false)
  const [gone, setGone] = useState(false)

  useEffect(() => {
    if (!needed || !uid) return
    setLocalDismissed(isGateLocallyDismissed(uid, safeLocalStorage()))
    let live = true
    readJson<{ dismissed?: boolean }>('/api/me/profile-gate').then((result) => {
      if (!live) return
      // A failed read answers "not dismissed" — the same fail-safe
      // the route itself uses before its column is live.
      setServerDismissed(result.ok ? result.data?.dismissed === true : false)
    })
    return () => { live = false }
  }, [needed, uid])

  if (!needed || gone || serverDismissed === null) return null
  if (!shouldShowProfileGate({ needed, serverDismissed, localDismissed })) return null

  const skip = async () => {
    if (skipping) return
    setSkipping(true)
    // Optimistic: the card goes now, and the device keeps a record
    // either way. The account write is what makes the skip hold on
    // every device and session; if it does not persist (the column
    // is not live yet), the device record still honours it here.
    if (uid) markGateLocallyDismissed(uid, safeLocalStorage())
    setGone(true)
    try {
      const res = await fetch('/api/me/profile-gate', { method: 'POST' })
      if (!res.ok) throw new Error('skip write failed')
    } catch (err) {
      console.error('Profile step skip failed:', err)
      setGone(false)
    } finally {
      setSkipping(false)
    }
  }

  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    const p = parseBirthYear(birthYear)
    if (p.error) { setError(p.error); return }
    if (homePostcode && !isPostcode(homePostcode)) { setError('Please use a 4-digit postcode.'); return }
    setSaving(true)
    try {
      const res = await fetch('/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ birthYear, homePostcode, homeCity }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) { setError(d?.error ?? 'Couldn’t save that. Please give it another go.'); return }
      toast.success('Sorted. Now go take a peep.')
      onSaved()
    } catch (err) { console.error('Profile save failed:', err); setError('Couldn’t save that. Please give it another go.') } finally { setSaving(false) }
  }

  return (
    <section aria-label="Make it yours" className="min-w-0 w-full max-w-full rounded-card border border-border bg-card p-card-lg shadow-vp-sm lg:col-span-2">
      <form onSubmit={save} className="space-y-4">
        <div>
          <h2 className="font-display text-2xl font-bold">Make it yours</h2>
          <p className="text-sm text-muted-foreground mt-1">Tell us your home city and the year you were born — never the day — and we&rsquo;ll personalise your picks. You can also add them later in Your account.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="gate-city">Home city</Label>
          <select id="gate-city" value={homeCity} onChange={(e) => setHomeCity(e.target.value)}
            className="w-full h-11 rounded-md border border-input bg-background px-3 text-sm">
            {CITIES.map((c) => <option key={c.name} value={c.name}>{boardDisplayName(c.name)}</option>)}
          </select>
        </div>
        <ProfileFields idPrefix="gate" birthYear={birthYear} homePostcode={homePostcode} onBirthYear={setBirthYear} onPostcode={setHomePostcode} />
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <Button type="submit" className="w-full h-11" disabled={saving}>{saving && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Save and Continue</Button>
        <button type="button" onClick={() => void skip()} disabled={skipping} className="w-full text-sm font-medium text-muted-foreground hover:text-foreground">Skip for now</button>
      </form>
    </section>
  )
}
