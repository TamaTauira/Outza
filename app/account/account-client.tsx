'use client'

import { useEffect, useState, useCallback, useRef, type ReactNode } from 'react'
import Link from 'next/link'
import { toast } from 'sonner'
import { ArrowLeft, ChevronDown, Loader2 } from 'lucide-react'
import { CATEGORIES } from '@/lib/categories'
import { boardDisplayName, CITIES } from '@/lib/cities'
import { establishSession } from '@/lib/establish-session'
import { ProfileFields } from '@/components/profile-fields'
import { ProfileGate } from '@/components/profile-gate'
import { aboutYouStatus, profileDigits, visibleAboutErrors } from '@/lib/profile-shared'
import { VibeCard } from './vibe-card'
import { AccountCardHeader, SettingsSection } from '@/components/settings-section'
import { PasswordField } from '@/components/password-field'
import { GoogleConnect } from '@/components/google-connect'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { BrandedLoading } from '@/components/branded-loading'
import { PageHeading } from '@/components/page-heading'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { Input } from '@/components/ui/input'

type Me = { id?: string; name?: string | null; email: string; image?: string | null; role?: string; orgName?: string | null; bio?: string | null; website?: string | null; birthYear?: number | null; homePostcode?: string | null; homeCity?: string | null; vibeProfile?: unknown; preferredCategories: string[]; preferredCities: string[]; emailOptIn: boolean; emailFrequency: string; emailActivityPersonalisation?: boolean; reminderOptIn?: boolean; createdAt?: string | null }
type Person = { friendshipId: string; id: string; name: string | null; email: string }

const card = 'min-w-0 w-full max-w-full rounded-card border border-border bg-card p-card-lg shadow-vp-sm'

/**
 * One collapsed group on a new member's account page (N13). The header is
 * a real button carrying the group's name and a one-line summary of what
 * is inside; the group's cards render only while it is expanded.
 */
function AccountGroup({ title, lede, open, onToggle, children }: { title: string; lede: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="min-w-0 lg:col-span-2">
      <button type="button" aria-expanded={open} onClick={onToggle} className={`${card} flex items-center justify-between gap-3 text-left`}>
        <span className="min-w-0">
          <span className="block font-semibold leading-snug">{title}</span>
          <span className="mt-1 block text-sm leading-relaxed text-muted-foreground">{lede}</span>
        </span>
        <ChevronDown aria-hidden="true" className={`h-5 w-5 shrink-0 text-muted-foreground transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="vp-card-grid mt-[var(--vp-card-gap)] min-w-0 items-start lg:grid-cols-2">{children}</div>}
    </section>
  )
}

export function AccountClient() {
  const [me, setMe] = useState<Me | null>(null)
  // Whether the account itinerary store answers on this deployment.
  // The Itinerary section below only claims account storage when this
  // is true — until the table lands, the honest line is the neutral
  // one (B10 / R-39).
  const [itinOnAccount, setItinOnAccount] = useState(false)
  const [friends, setFriends] = useState<{ friends: Person[]; incoming: Person[]; outgoing: Person[] }>({ friends: [], incoming: [], outgoing: [] })
  const [friendEmail, setFriendEmail] = useState('')
  const [saving, setSaving] = useState(false)
  // N13: which of the three new-member groups is expanded. All start
  // collapsed; each toggles independently of the others.
  const [openGroups, setOpenGroups] = useState({ details: false, emails: false, danger: false })
  const toggleGroup = (key: 'details' | 'emails' | 'danger') => setOpenGroups((g) => ({ ...g, [key]: !g[key] }))

  const load = useCallback(async () => {
    try {
      const [meRes, friendsRes] = await Promise.all([fetch('/api/me', { cache: 'no-store' }), fetch('/api/friends', { cache: 'no-store' })])
      // A 401 from /api/me means the session is gone or revoked, and its
      // body is an error object, not a profile. Installing it as `me`
      // crashed the page when a component dereferenced a profile field
      // that was never there (P1-021) — send the visitor to the sign-in
      // door instead, exactly as the server page does for no session.
      if (meRes.status === 401) { window.location.href = '/login?next=/account'; return }
      // Any other failure is server trouble, not a lost session: install
      // nothing and leave the loading state, rather than bouncing a
      // valid session to the sign-in door or rendering a half-profile.
      const m = meRes.ok ? await meRes.json().catch(() => null) : null
      if (m) setMe(m?.user ?? m)
      const f = friendsRes.ok ? await friendsRes.json().catch(() => null) : null
      setFriends({ friends: f?.friends ?? [], incoming: f?.incoming ?? [], outgoing: f?.outgoing ?? [] })
    } catch (err) { console.error('Failed to load account:', err) }
  }, [])
  useEffect(() => { load() }, [load])

  useEffect(() => {
    if (!me?.id) return
    let live = true
    fetch(`/api/me/itinerary?owner=${encodeURIComponent(me.id)}`, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (live) setItinOnAccount(d?.available === true) })
      .catch(() => { if (live) setItinOnAccount(false) })
    return () => { live = false }
  }, [me?.id])

  const save = async (patch: Partial<Me>) => {
    if (!me) return
    setMe({ ...me, ...patch }); setSaving(true)
    try {
      const res = await fetch('/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch) })
      if (!res.ok) throw new Error('save failed')
      toast.success('Preferences saved')
    } catch (err) { console.error(err); toast.error('Could not save') } finally { setSaving(false) }
  }
  const [year, setYear] = useState('')
  const [pc, setPc] = useState('')
  const [yearTouched, setYearTouched] = useState(false)
  const yearRef = useRef<HTMLInputElement>(null)
  const pcRef = useRef<HTMLInputElement>(null)
  const savingRef = useRef(false)
  const loadedAbout = useRef({ year: '', pc: '' })
  useEffect(() => {
    if (!me) return
    const nextYear = me.birthYear == null ? '' : String(me.birthYear)
    const nextPc = me.homePostcode ?? ''
    // Snapshot the previously loaded values BEFORE updating the ref: the
    // functional updates below run after this effect finishes, so reading
    // loadedAbout.current inside them would compare against the new values
    // and the fields would never seed.
    const prev = loadedAbout.current
    setYear((cur) => (cur === prev.year ? nextYear : cur))
    setPc((cur) => (cur === prev.pc ? nextPc : cur))
    loadedAbout.current = { year: nextYear, pc: nextPc }
  }, [me])
  const saveAbout = async () => {
    if (!me || savingRef.current) return
    // Read the inputs themselves. On iOS the tap that leaves the field can land
    // before React state catches the last digit or an autofill.
    const yearNow = profileDigits(yearRef.current?.value ?? year, 4)
    const pcNow = profileDigits(pcRef.current?.value ?? pc, 4)
    // The birth year is required for every account, promoters
    // included (Children's Code P0, P0-PLAN §1.4): the floor applies
    // to the person, not the role, so a blank promoter year is no
    // longer blessed here.
    const yearRequired = true
    const check = aboutYouStatus(yearNow, pcNow, { yearRequired })
    if (yearNow !== year) setYear(yearNow)
    if (pcNow !== pc) setPc(pcNow)
    if (!check.canSave) { setYearTouched(true); return }
    savingRef.current = true
    setSaving(true)
    try {
      const body: { birthYear?: number; homePostcode: string } = { homePostcode: pcNow }
      if (check.year != null) body.birthYear = check.year
      const res = await fetch('/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, cache: 'no-store', body: JSON.stringify(body) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(typeof d?.error === 'string' ? d.error : 'Could not save')
      const again = await fetch('/api/me', { cache: 'no-store' })
      const fresh = again.ok ? await again.json().catch(() => null) : null
      const savedUser = fresh?.user ?? d.user
      if (!savedUser) throw new Error('Could not save')
      if (check.year != null && Number(savedUser.birthYear) !== check.year) throw new Error('Could not save')
      const savedPc = typeof savedUser.homePostcode === 'string' ? savedUser.homePostcode : ''
      if (savedPc !== pcNow) throw new Error('Could not save')
      const savedYear = savedUser.birthYear == null ? '' : String(savedUser.birthYear)
      loadedAbout.current = { year: savedYear, pc: savedPc }
      setYear(savedYear)
      setPc(savedPc)
      setMe((m) => (m ? { ...m, ...savedUser, birthYear: savedYear ? Number(savedYear) : null, homePostcode: savedPc || null } : m))
      toast.success('Details saved')
    } catch (err) { console.error(err); toast.error(err instanceof Error ? err.message : 'Could not save') } finally { savingRef.current = false; setSaving(false) }
  }
  const toggleIn = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])

  const friendAction = async (body: object, method = 'PATCH') => {
    const res = await fetch('/api/friends', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const d = await res.json().catch(() => ({}))
    if (!res.ok || d?.ok === false) toast.error(d?.error ?? 'Something went wrong'); else toast.success(d?.message ?? 'Done')
    load()
  }
  const preview = async () => {
    const res = await fetch('/api/me/digest-preview', { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    if (res.ok) toast.success('City digest preview sent to your inbox')
    else toast.error(typeof data?.error === 'string' ? data.error : 'Could not send preview')
  }
  const watchPreview = async () => {
    const res = await fetch('/api/me/watchlist-preview', { method: 'POST' })
    const data = await res.json().catch(() => ({}))
    if (res.ok) toast.success('Preview sent to your inbox')
    else toast.error(typeof data?.error === 'string' ? data.error : 'Could not send preview')
  }

  if (!me) return <BrandedLoading label="Getting your account ready" />

  const promoter = me.role === 'PROMOTER' || me.role === 'ADMIN'
  const yearRequired = true
  const about = aboutYouStatus(year, pc, { saving, yearRequired })
  const shown = visibleAboutErrors(year, pc, { yearRequired, yearTouched })

  // N13: a member under 30 days old gets the account page grouped into
  // three collapsed sections (below) instead of the full page at once.
  // Account age comes from the user record's creation timestamp, served
  // by /api/me as createdAt. A missing or unparseable timestamp falls
  // back to the full layout, so a data gap never hides a setting.
  const createdMs = me.createdAt ? Date.parse(me.createdAt) : NaN
  const newMember = !promoter && Number.isFinite(createdMs) && Date.now() - createdMs < 30 * 24 * 60 * 60 * 1000

  const aboutCard = (
      <section className={`${card} lg:col-span-2`}>
        <AccountCardHeader title="About you" lede="Year of birth keeps things fair for event-goers. We don’t store the day. Postcode is your call." />
        <form noValidate onSubmit={(e) => { e.preventDefault(); void saveAbout() }}>
          <ProfileFields idPrefix="acct" birthYear={year} homePostcode={pc} onBirthYear={setYear} onPostcode={setPc} showNote={false} yearRequired={yearRequired} yearError={shown.yearError} postcodeError={shown.postcodeError} onBirthYearBlur={() => setYearTouched(true)} onEnter={() => { void saveAbout() }} yearRef={yearRef} postcodeRef={pcRef} />
          {/* pointer-events-none while disabled lets the same tap read the inputs. iOS can commit the last digit on blur after the button has already ignored the click. */}
          <span className="inline-flex" onClick={() => { void saveAbout() }}>
            <Button type="button" disabled={!about.canSave} className="mt-3">{saving ? 'Saving…' : 'Save details'}</Button>
          </span>
        </form>
      </section>
  )

  const promoterBlock = (<div className="lg:col-span-2"><PromoterProfile me={me} onSaved={(patch) => setMe((m) => (m ? { ...m, ...patch } : m))} /></div>)

  const profileCard = (
      <section className={`${card} lg:col-span-2`}>
        <label htmlFor="acct-city" className="font-semibold block mb-3">Home city</label>
        <select id="acct-city" value={me.homeCity ?? ''} onChange={(e) => save({ homeCity: e.target.value })} className="h-control w-full rounded-control border border-border bg-background px-3 text-base sm:w-auto">
          {CITIES.map((c) => <option key={c.name} value={c.name}>{boardDisplayName(c.name)}</option>)}
        </select>
        <AccountCardHeader className="mt-5" title="What’s your thing?" lede="We’ll use this when we write to you." />
        <div className="flex flex-wrap gap-2">{CATEGORIES.map((c) => <Chip key={c.name} pressed={(me.preferredCategories ?? []).includes(c.name)} onClick={() => save({ preferredCategories: toggleIn(me.preferredCategories ?? [], c.name) })}>{c.name}</Chip>)}</div>
        <AccountCardHeader className="mt-5" title="Cities to include" />
        <div className="flex flex-wrap gap-2">{CITIES.map((c) => <Chip key={c.name} pressed={(me.preferredCities ?? []).includes(c.name)} onClick={() => save({ preferredCities: toggleIn(me.preferredCities ?? [], c.name) })}>{boardDisplayName(c.name)}</Chip>)}</div>
      </section>
  )

  const followsCard = <FollowsCard />

  const emailCard = (
      <section id="inbox" className={card}>
        <AccountCardHeader title="Email" lede="Your digest and reminder switches, in plain language. Joining starts the digest, and saving your first event switches the day-before nudge on — turn either off here, any time. Nothing here is locked on." />
        <label className="flex items-start gap-3 text-sm cursor-pointer">
          <input type="checkbox" checked={me.emailOptIn} onChange={(e) => save({ emailOptIn: e.target.checked })} className="mt-1 w-4 h-4 accent-[hsl(var(--primary))]" />
          <span>Send me the digest ({(me.emailFrequency || 'weekly').toLowerCase()}). The weekend’s best in your cities, plus upcoming keepers and new events at venues you follow. Weekly lands on Thursdays.</span>
        </label>
        <div className="mt-3 flex flex-wrap gap-2">
          {['daily', 'weekly', 'monthly'].map((f) => <Chip key={f} type="button" disabled={!me.emailOptIn} pressed={me.emailFrequency?.toLowerCase() === f} onClick={() => save({ emailFrequency: f })} className="disabled:opacity-40">{f[0].toUpperCase() + f.slice(1)}</Chip>)}
        </div>
        <label className="mt-4 flex items-start gap-3 text-sm cursor-pointer">
          <input type="checkbox" checked={!!me.reminderOptIn} onChange={(e) => save({ reminderOptIn: e.target.checked })} className="mt-1 w-4 h-4 accent-[hsl(var(--primary))]" />
          <span>Nudge me the day before a saved event. This switches on when you save your first event; turn it off here any time.</span>
        </label>
        <label className="mt-4 flex items-start gap-3 text-sm cursor-pointer">
          <input type="checkbox" checked={me.emailActivityPersonalisation !== false} onChange={(e) => save({ emailActivityPersonalisation: e.target.checked })} className="mt-1 w-4 h-4 accent-[hsl(var(--primary))]" />
          <span>Store my email opens and clicks, and use my clicks to rank my picks. When this is on, we store which of our emails you open and which links in them you tap, and use the links you tap to rank later picks. When it is off, opens are not stored and link clicks are not stored or used to rank your picks, except the unsubscribe link, which is always recorded so your unsubscribe works.</span>
        </label>
        <div className="mt-4 flex flex-wrap gap-2">
          <button type="button" onClick={() => { void watchPreview() }} className="h-9 rounded-md border border-border px-4 text-sm hover:bg-muted">Send me a preview</button>
          <button type="button" onClick={preview} className="h-9 rounded-md border border-border px-4 text-sm hover:bg-muted">Preview the city digest</button>
        </div>
      </section>
  )

  const itineraryCard = (
      <section className={card}>
        <AccountCardHeader title="Itinerary" lede={itinOnAccount
          ? 'Your plan lives on your account, on every device. Sign out and it’s still there when you come back — it isn’t stored on the device you happened to use. It’s separate from Saved: Saved is the keepers, the Itinerary is the plan for the day.'
          : 'The Itinerary is the plan for the day, stop by stop — separate from Saved, which is the keepers. Where your plan is kept is shown at the top of the Itinerary page.'} />
        <Button asChild size="md" variant="outline"><Link href="/itinerary">Open your Itinerary</Link></Button>
      </section>
  )

  const friendsCard = (
      <section className={card}>
        <AccountCardHeader title="Friends" />
        <form onSubmit={(e) => { e.preventDefault(); if (friendEmail) { friendAction({ email: friendEmail }, 'POST'); setFriendEmail('') } }} className="flex gap-2">
          <Input type="email" value={friendEmail} onChange={(e) => setFriendEmail(e.target.value)} placeholder="Friend's email" aria-label="Friend's email" className="min-w-0 flex-1" />
          <Button>Add</Button>
        </form>
        {friends.incoming.map((p) => (
          <div key={p.friendshipId} className="flex items-center justify-between mt-3 text-sm">
            <span>{p.name || p.email} wants to be friends</span>
            <span className="flex gap-2">
              <button onClick={() => friendAction({ friendshipId: p.friendshipId, action: 'accept' })} className="text-free font-semibold">Accept</button>
              <button onClick={() => friendAction({ friendshipId: p.friendshipId, action: 'decline' })} className="text-muted-foreground">Decline</button>
            </span>
          </div>
        ))}
        {friends.outgoing.map((p) => <p key={p.friendshipId} className="mt-3 text-sm text-muted-foreground">Pending: {p.name || p.email}</p>)}
        {friends.friends.map((p) => (
          <div key={p.friendshipId} className="flex items-center justify-between mt-3 text-sm">
            <span className="min-w-0 truncate">{p.name || p.email}</span>
            <button onClick={() => friendAction({ friendshipId: p.friendshipId, action: 'remove' })} className="text-muted-foreground hover:text-foreground">Remove</button>
          </div>
        ))}
        {!friends.friends.length && <p className="mt-3 text-xs text-muted-foreground">Add friends to see which events they&apos;re going to.</p>}
      </section>
  )

  const securityBlock = (<div className="lg:col-span-2"><SecurityCard email={me.email} /></div>)

  const vibeBlock = (<div className="lg:col-span-2"><VibeCard initial={me.vibeProfile} onSaved={(v) => setMe((m) => (m ? { ...m, vibeProfile: v } : m))} /></div>)

  return (
    <main className="vp-wrap vp-page-top min-w-0 overflow-x-clip px-4 pb-6 sm:px-6 sm:pb-8 vp-orb-safe">
      {promoter && <Link href="/promoter" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="w-4 h-4" /> Promoter dashboard</Link>}
      <div className="mt-4">
        <PageHeading>{promoter ? 'Promoter settings' : 'Your account'} {saving && <Loader2 className="inline h-5 w-5 animate-spin text-primary" />}</PageHeading>
        <p className="text-sm text-muted-foreground mt-1 break-all">{me.email}</p>
      </div>
      {!promoter && <div className="mt-[var(--vp-card-gap)]"><ProfileGate user={me} onSaved={() => { void load() }} /></div>}
      {newMember ? (
        <div className="vp-card-grid mt-[var(--vp-card-gap)] min-w-0 items-start lg:grid-cols-2">
          <AccountGroup title="Your details" lede="About you, your interests, who you follow and your friends." open={openGroups.details} onToggle={() => toggleGroup('details')}>
            {aboutCard}
            {profileCard}
            {followsCard}
            {itineraryCard}
            {friendsCard}
            {vibeBlock}
          </AccountGroup>
          <AccountGroup title="Emails & reminders" lede="Your digest, the day-before nudge and how your email opens and clicks are used." open={openGroups.emails} onToggle={() => toggleGroup('emails')}>
            {emailCard}
          </AccountGroup>
          <AccountGroup title="Danger zone" lede="Change your password, or close your account for good." open={openGroups.danger} onToggle={() => toggleGroup('danger')}>
            {securityBlock}
          </AccountGroup>
        </div>
      ) : (
        <div className="vp-card-grid mt-[var(--vp-card-gap)] min-w-0 items-start lg:grid-cols-2">
          {!promoter && aboutCard}
          {promoter && promoterBlock}
          {!promoter && profileCard}
          {!promoter && followsCard}
          {!promoter && emailCard}
          {!promoter && itineraryCard}
          {!promoter && friendsCard}
          {securityBlock}
          {!promoter && vibeBlock}
        </div>
      )}
    </main>
  )
}

function PromoterProfile({ me, onSaved }: { me: Me; onSaved: (patch: Partial<Me>) => void }) {
  const [orgName, setOrgName] = useState(me.orgName ?? '')
  const [bio, setBio] = useState(me.bio ?? '')
  const [website, setWebsite] = useState(me.website ?? '')
  const [image, setImage] = useState(me.image ?? '')
  const [busy, setBusy] = useState(false)
  const save = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const res = await fetch('/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orgName, bio, website, image }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error ?? 'Could not save')
      onSaved({ orgName, bio, website, image })
      toast.success('Promoter profile saved')
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Could not save') } finally { setBusy(false) }
  }
  return (
    <section className={card}>
      <AccountCardHeader title="Promoter profile" lede="This is what people see on your public organiser page." />
      <form onSubmit={save} className="space-y-3">
        <input value={orgName} onChange={(e) => setOrgName(e.target.value)} placeholder="Organisation name" aria-label="Organisation name" className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm" />
        <textarea value={bio} onChange={(e) => setBio(e.target.value)} placeholder="Short bio" aria-label="Bio" rows={3} className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm" />
        <input value={website} onChange={(e) => setWebsite(e.target.value)} placeholder="Website (https://…)" aria-label="Website" className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm" />
        <input value={image} onChange={(e) => setImage(e.target.value)} placeholder="Logo image link (https://…)" aria-label="Logo" className="h-10 w-full rounded-md border border-border bg-background px-3 text-sm" />
        <Button disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</Button>
      </form>
      {me.id && <p className="mt-3 text-xs text-muted-foreground">Public page: <Link href={`/organisers/${me.id}`} className="underline">your organiser page</Link> is linked from each event you present.</p>}
    </section>
  )
}

function FollowsCard() {
  const [tags, setTags] = useState<string[]>([])
  const [venues, setVenues] = useState<{ venueKey: string; venueName: string; city: string | null }[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancel = false
    fetch('/api/me/follows').then((r) => r.json()).then((d) => {
      if (cancel) return
      setTags(d?.tags ?? [])
      setVenues(d?.venues ?? [])
    }).catch(() => {}).finally(() => { if (!cancel) setLoading(false) })
    return () => { cancel = true }
  }, [])

  const unfollowTag = async (tag: string) => {
    const res = await fetch('/api/me/follows', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'tag', value: tag, follow: false }) })
    if (res.ok) setTags((list) => list.filter((item) => item !== tag))
    else toast.error('Could not unfollow that')
  }
  const unfollowVenue = async (venue: { venueKey: string; venueName: string; city: string | null }) => {
    const res = await fetch('/api/me/follows', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'venue', value: venue.venueName, city: venue.city, follow: false }) })
    if (res.ok) setVenues((list) => list.filter((item) => item.venueKey !== venue.venueKey))
    else toast.error('Could not unfollow that')
  }

  return (
    <section id="following" className={`${card} lg:col-span-2`}>
      <AccountCardHeader title="Following" lede={<>Interests and venues you follow. Saved events stay on <Link href="/saved" className="text-primary underline">Saved</Link>.</>} />
      {loading ? <Loader2 className="h-5 w-5 animate-spin text-primary" /> : (
        <div className="grid gap-5 sm:grid-cols-2">
          <div>
            <h3 className="text-section-head">Interests</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              {tags.map((tag) => (
                <Button key={tag} type="button" size="sm" onClick={() => { void unfollowTag(tag) }}>{tag} · Unfollow</Button>
              ))}
              {!tags.length && <p className="text-sm text-muted-foreground">No interests yet. Follow one from an event.</p>}
            </div>
          </div>
          <div>
            <h3 className="text-section-head">Venues</h3>
            <ul className="mt-2 space-y-2">
              {venues.map((venue) => (
                <li key={venue.venueKey} className="flex items-center justify-between gap-3 text-sm">
                  <span>{venue.venueName}{venue.city ? ` · ${venue.city}` : ''}</span>
                  <button type="button" onClick={() => { void unfollowVenue(venue) }} className="rounded-full border border-border px-3 py-1 text-sm hover:bg-muted">Unfollow</button>
                </li>
              ))}
              {!venues.length && <li className="text-sm text-muted-foreground">No venues yet. Follow one from its event page.</li>}
            </ul>
          </div>
        </div>
      )}
    </section>
  )
}

function SecurityCard({ email }: { email: string }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const change = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    try {
      const res = await fetch('/api/me/password', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ current, next }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error ?? 'Could not change password')
      // The change bumped sessionVersion, which revokes every existing
      // session for the account — this one included (P1-020). Re-mint
      // this session with the new password so the person who just proved
      // themselves stays signed in; if that fails, send them to the
      // sign-in door rather than leaving a session that dies silently
      // at its next revalidation.
      const reminted = await establishSession(email, next)
      if (!reminted) { window.location.href = '/login?next=/account'; return }
      setCurrent(''); setNext('')
      toast.success('Password updated')
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Could not change password') } finally { setBusy(false) }
  }
  const close = (e: React.FormEvent) => {
    e.preventDefault()
    setConfirmClose(true)
  }
  const doClose = async () => {
    if (busy) return
    if (confirm.trim().toLowerCase() !== email.toLowerCase()) return
    setBusy(true)
    try {
      const res = await fetch('/api/me/close', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d?.error ?? 'Could not close account')
      window.location.href = '/'
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Could not close account'); setBusy(false) }
  }
  return (
    <section className={card}>
      <SettingsSection title="Password">
        <form onSubmit={change} className="space-y-2">
          <PasswordField value={current} onChange={(e) => setCurrent(e.target.value)} placeholder="Current password" aria-label="Current password" autoComplete="current-password" />
          <PasswordField value={next} onChange={(e) => setNext(e.target.value)} placeholder="New password" aria-label="New password" autoComplete="new-password" />
          <button disabled={busy} className="h-control rounded-control border border-border px-4 text-sm font-semibold hover:bg-muted disabled:opacity-60">Change password</button>
        </form>
      </SettingsSection>
      <SettingsSection className="mt-6" title="Google sign-in">
        <GoogleConnect returnTo="/account" />
      </SettingsSection>
      <SettingsSection className="mt-6" title="Download your data" lede="A JSON file with your profile, saves, itinerary, collections, the plans you are part of and your own listings.">
        <Button asChild size="md" variant="outline"><a href="/api/me/export" download>Download your data</a></Button>
      </SettingsSection>
      <SettingsSection className="mt-6" title="Close account" lede={<>Type {email} to permanently delete this login. Closing the account does not by itself refund a purchase. Refund rights are on the <Link href="/refunds" className="underline">refunds page</Link>, including under the Australian Consumer Law.</>}>
        <form onSubmit={close} className="flex flex-col gap-2 sm:flex-row">
          <Input value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder={email} aria-label="Confirm email to close account" autoComplete="off" className="min-w-0 flex-1" />
          <button disabled={busy || confirm.trim().toLowerCase() !== email.toLowerCase()} className="h-control rounded-control border border-destructive px-4 text-sm font-semibold text-destructive disabled:opacity-40">Close account</button>
        </form>
      </SettingsSection>
      <AlertDialog open={confirmClose} onOpenChange={setConfirmClose}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Close this account permanently?</AlertDialogTitle>
            <AlertDialogDescription>Your listings stay on the site without an owner, with your contact details removed. A listing that has your contact details in its text is taken down instead.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={doClose}>Close account</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
