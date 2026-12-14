import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { CATEGORIES } from '@/lib/categories'
import { CITY_NAMES } from '@/lib/cities'
import { conservativeAge, isPostcode, MIN_AGE, parseBirthYear, under16GeoBlock } from '@/lib/profile-shared'
import { deleteAccountWithData } from '@/lib/account-close'
import { isQaAccountEmail } from '@/lib/qa-account'
import { cleanVibe } from '@/lib/vibe-shared'
import { promoterAcceptance, promoterUpgradeError } from '@/lib/legal-docs'
import { recordAcceptance } from '@/lib/terms-accept'
import { Prisma } from '@prisma/client'

export const dynamic = 'force-dynamic'

const SELECT = {
  id: true, name: true, email: true, image: true, role: true, orgName: true, bio: true, website: true, homeCity: true,
  preferredCategories: true, preferredCities: true, emailOptIn: true, emailFrequency: true, emailActivityPersonalisation: true, lastDigestAt: true,
  reminderOptIn: true, lastWatchDigestAt: true, venueMonthlyOptOut: true,
  birthYear: true, homePostcode: true, vibeProfile: true,
  // Account creation timestamp. The account page uses it to show members
  // under 30 days old the grouped layout (N13); read-only, never patched.
  createdAt: true,
} as const

const out = <T extends { birthYear: number | null }>(u: T) => u

export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const user = await prisma.user.findUnique({ where: { id: me.id }, select: SELECT })
  if (!user) return unauthorized()
  return NextResponse.json({ user: out(user) }, { headers: { 'cache-control': 'no-store' } })
}

export async function PATCH(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const b = await req.json().catch(() => ({}))
  const catNames = new Set(CATEGORIES.map((c) => c.name))
  const data: Record<string, unknown> = {}
  if (typeof b.name === 'string') data.name = b.name.trim().slice(0, 80) || null
  if (typeof b.orgName === 'string') data.orgName = b.orgName.trim().slice(0, 120) || null
  if (typeof b.bio === 'string') data.bio = b.bio.trim().slice(0, 1000) || null
  if (typeof b.website === 'string') {
    const site = b.website.trim().slice(0, 300)
    if (site && !/^https:\/\//i.test(site)) return NextResponse.json({ error: 'Website must start with https://' }, { status: 400 })
    data.website = site || null
  }
  if (typeof b.image === 'string') {
    const img = b.image.trim().slice(0, 500)
    if (img && !/^https:\/\//i.test(img)) return NextResponse.json({ error: 'Logo link must start with https://' }, { status: 400 })
    data.image = img || null
  }
  if (typeof b.homeCity === 'string' && CITY_NAMES.includes(b.homeCity)) data.homeCity = b.homeCity
  if (Array.isArray(b.preferredCategories)) data.preferredCategories = b.preferredCategories.filter((c: unknown) => typeof c === 'string' && catNames.has(c))
  if (Array.isArray(b.preferredCities)) data.preferredCities = b.preferredCities.filter((c: unknown) => typeof c === 'string' && CITY_NAMES.includes(c))
  if (typeof b.emailOptIn === 'boolean') data.emailOptIn = b.emailOptIn
  if (typeof b.emailActivityPersonalisation === 'boolean') data.emailActivityPersonalisation = b.emailActivityPersonalisation
  if (typeof b.reminderOptIn === 'boolean') data.reminderOptIn = b.reminderOptIn
  if (typeof b.venueMonthlyOptOut === 'boolean') data.venueMonthlyOptOut = b.venueMonthlyOptOut
  if (isQaAccountEmail(me.email)) {
    data.emailOptIn = false
    data.reminderOptIn = false
    data.venueMonthlyOptOut = true
  }
  // Children's Code P0 (red review H3): an account with no birth year
  // on record is unascertained, and until it declares one at the age
  // step it cannot arm the things the declaration unlocks — no role
  // upgrade, no marketing opt-ins, no email-activity personalisation.
  // The client guard redirects such accounts to /age-check, but the
  // API must hold the same line on its own: a raw PATCH must not be
  // able to pre-arm flags that take effect the moment a year lands.
  // A request that carries the declaration itself proceeds (the gate
  // branch below handles it, including the under-15 deletion).
  if (!('birthYear' in b)) {
    const sensitive = b.role !== undefined || 'emailOptIn' in b || 'emailActivityPersonalisation' in b || 'reminderOptIn' in b
    if (sensitive) {
      const currentYear = await prisma.user.findUnique({ where: { id: me.id }, select: { birthYear: true } }).catch(() => null)
      if (currentYear && currentYear.birthYear == null) {
        return NextResponse.json({ error: 'Add your year of birth first — it takes a few seconds and unlocks the rest of your account.' }, { status: 403 })
      }
    }
  }
  if (['daily', 'weekly', 'monthly'].includes(b.emailFrequency)) data.emailFrequency = b.emailFrequency
  if (typeof b.role === 'string' && b.role !== me.role && me.role === 'PARTNER') {
    return NextResponse.json({ error: 'Source partner accounts stay read-only.' }, { status: 403 })
  }
  let upgraded = false
  if (b.role === 'PROMOTER' && me.role === 'CONSUMER') {
    const upgradeError = promoterUpgradeError({ agreePromoterTerms: b.agreePromoterTerms, orgName: b.orgName })
    if (upgradeError) return NextResponse.json({ error: upgradeError }, { status: 400 })
    data.role = 'PROMOTER'
    data.orgName = String(b.orgName).trim().slice(0, 120)
    // Promoter accounts have no Email card, so a consumer-era reminder
    // opt-in must not follow the account across the upgrade — there
    // would be no visible off switch for the day-before nudges.
    data.reminderOptIn = false
    upgraded = true
  }
  if ('birthYear' in b) {
    // Children's Code P0 (P0-PLAN §1.2): an account with no year on
    // record is unascertained, and its first declaration IS the age
    // step. A plausible under-15 declaration there ends the shell
    // account on the spot — hard-deleted through the same machinery
    // as a member's own close, minus the email-typing step and the
    // account-closed email (the refusal on screen is the notice).
    // The plausibility window is deliberate: a four-digit year whose
    // youngest possible age is under 15 but not absurd (a future year
    // or a typo'd century is a form error, not a declaration, and
    // takes the ordinary 400 below). An account that already HAS a
    // year can never reach this branch — for it, an under-15 edit is
    // simply refused by parseBirthYear, as before.
    const current = await prisma.user.findUnique({ where: { id: me.id }, select: { birthYear: true, email: true, name: true, role: true, createdAt: true } })
    if (!current) return unauthorized()
    if (current.birthYear == null && (current.role === 'CONSUMER' || current.role === 'PROMOTER')) {
      const raw = typeof b.birthYear === 'number' && Number.isFinite(b.birthYear) ? String(b.birthYear) : typeof b.birthYear === 'string' ? b.birthYear.trim() : ''
      if (/^\d{4}$/.test(raw)) {
        const declaredAge = conservativeAge(Number(raw))
        if (declaredAge >= -1 && declaredAge < MIN_AGE) {
          try {
            await deleteAccountWithData({ id: me.id, email: current.email, name: current.name })
          } catch (err) {
            console.error('[age-step] shell delete failed', err instanceof Error ? err.message : err)
            return NextResponse.json({ error: 'Could not finish that. Please give it another go.' }, { status: 500 })
          }
          return NextResponse.json(
            { error: `You need to be ${MIN_AGE} or older to use VibePeep`, accountClosed: true },
            { status: 403, headers: { 'cache-control': 'no-store' } },
          )
        }
      }
    }
    const p = parseBirthYear(b.birthYear)
    if (p.error || p.year == null) return NextResponse.json({ error: p.error ?? 'Enter the year you were born' }, { status: 400 })
    const geo = under16GeoBlock(req.headers.get('x-vercel-ip-country'), p.year)
    if (geo) return NextResponse.json({ error: geo }, { status: 403 })
    data.birthYear = p.year
    // Delta red review M1: an emailOptIn arriving WITH a first
    // declaration is the age step applying the vp-auth-digest tick.
    // The tick is only meaningful for the Google sign-up it was
    // stamped at — the cookie lives a day, so honour it only for an
    // account created within that day. An older (legacy) account
    // declaring its year must not be enrolled by a stale tick left
    // in a shared browser; it can opt in deliberately in settings.
    if (current.birthYear == null && data.emailOptIn === true && Date.now() - current.createdAt.getTime() > 24 * 60 * 60 * 1000) {
      delete data.emailOptIn
    }
  }
  if ('homePostcode' in b) {
    const pc = typeof b.homePostcode === 'string' ? b.homePostcode.trim() : ''
    if (pc && !isPostcode(pc)) return NextResponse.json({ error: 'Postcodes are 4 digits' }, { status: 400 })
    data.homePostcode = pc || null
  }
  if ('vibeProfile' in b) data.vibeProfile = cleanVibe(b.vibeProfile) ?? Prisma.DbNull
  const user = await prisma.user.update({ where: { id: me.id }, data, select: SELECT })
  // D4: switching the day-before nudge off leaves a durable marker, so
  // the first-save arm (app/api/me/saved) can never silently re-arm a
  // deliberate opt-out — even after the person unsaves everything.
  if (b.reminderOptIn === false) {
    await prisma.watchNotice.createMany({
      data: [{ userId: me.id, kind: 'REMINDER-ARM', eventId: 'account' }],
      skipDuplicates: true,
    }).catch((err) => {
      console.error('[account] reminder opt-out marker', err instanceof Error ? err.message : err)
    })
  }
  if (upgraded) {
    await recordAcceptance(me.id, [promoterAcceptance()], 'upgrade').catch((err) => {
      console.error('[legal] could not record promoter upgrade', err instanceof Error ? err.message : err)
    })
  }
  return NextResponse.json({ user: out(user) }, { headers: { 'cache-control': 'no-store' } })
}
