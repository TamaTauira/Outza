import { NextResponse, after } from 'next/server'
import { prisma } from '@/lib/db'
import { sendWelcome } from '@/lib/customer-mail'
import { emailSendingEnabled } from '@/lib/email'
import { claimFirstDeclaration, firstDeclarationEffects } from '@/lib/google-onboarding'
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
import { PROFILE_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'
import { safeWebsiteUrl } from '@/lib/safe-url'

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
  const capped = await readJsonBodyCapped(req, PROFILE_BODY_MAX_BYTES)
  if (!capped.ok && !capped.empty) {
    return NextResponse.json(
      { error: capped.tooLarge ? 'That request is too large.' : 'Invalid request.' },
      { status: capped.tooLarge ? 413 : 400 },
    )
  }
  const b = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as Record<string, any>
  const catNames = new Set(CATEGORIES.map((c) => c.name))
  const data: Record<string, unknown> = {}
  if (typeof b.name === 'string') data.name = b.name.trim().slice(0, 80) || null
  if (typeof b.orgName === 'string') data.orgName = b.orgName.trim().slice(0, 120) || null
  if (typeof b.bio === 'string') data.bio = b.bio.trim().slice(0, 1000) || null
  if (typeof b.website === 'string') {
    const site = b.website.trim().slice(0, 300)
    if (site && !safeWebsiteUrl(site)) return NextResponse.json({ error: 'Website must start with https://' }, { status: 400 })
    data.website = site ? safeWebsiteUrl(site) : null
  }
  if (typeof b.image === 'string') {
    const img = b.image.trim().slice(0, 500)
    if (img && !safeWebsiteUrl(img)) return NextResponse.json({ error: 'Logo link must start with https://' }, { status: 400 })
    data.image = img ? safeWebsiteUrl(img) : null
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
  // F1 (red review H1/M1): set inside the birthYear branch when this
  // PATCH is an account's first declaration — the moment a Google
  // sign-up completes. The promoter role intent is applied there and
  // the welcome becomes due there; both are decided by
  // firstDeclarationEffects from the loaded row, and the welcome
  // sends only if this PATCH wins the atomic claim at the write.
  let isFirstDeclaration = false
  let declarationEffects: { applyPromoterRole: boolean; welcomeDue: boolean } | null = null
  let declarationUser: { email: string; name: string | null } | null = null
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
    // password is selected only to tell a Google-created account
    // (password == null) from a credentials one for the F1 welcome
    // decision below; the hash stays server-side — the response is
    // built from the separate SELECT after the update.
    const current = await prisma.user.findUnique({ where: { id: me.id }, select: { birthYear: true, email: true, name: true, role: true, createdAt: true, password: true } })
    if (!current) return unauthorized()
    if (current.birthYear == null) {
      // A first declaration: the age step is where a Google sign-up
      // completes, so the vp-auth-role intent the Google button
      // stamped is read here — from this request's cookie header —
      // and the completion effects are decided from this row. The
      // promoter role is server-applied in the same write as the
      // year; it is NOT the upgrade path (no `upgraded` flag, no
      // acceptance record — the legal prompt asks, role-aware).
      isFirstDeclaration = true
      declarationUser = { email: current.email, name: current.name }
      const cookieHeader = req.headers.get('cookie') ?? ''
      const roleIntent = cookieHeader
        .split(';')
        .map((c) => c.trim())
        .find((c) => c.startsWith('vp-auth-role='))
        ?.slice('vp-auth-role='.length)
      declarationEffects = firstDeclarationEffects(current, { roleIntent, now: Date.now(), mailEnabled: emailSendingEnabled() })
      if (declarationEffects.applyPromoterRole) data.role = 'PROMOTER'
    }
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
  // F1 (red review M1): a first declaration is written through the
  // atomic claim — the write only lands while birthYear is still
  // null, so of two concurrent first declarations exactly one wins
  // and only the winner fires the completion effects below. A PATCH
  // that loses the claim re-reads the row and applies only its
  // non-year fields, firing no effects; any other PATCH keeps the
  // plain unconditional update. Reaching this point means validation
  // passed: the under-15 hard-delete and every error return happen
  // before the write, so none of them can send anything either.
  let wonClaim = false
  const user = await (async () => {
    if (!isFirstDeclaration) {
      return prisma.user.update({ where: { id: me.id }, data, select: SELECT })
    }
    wonClaim = await claimFirstDeclaration(prisma, me.id, data)
    if (wonClaim) {
      return prisma.user.findUnique({ where: { id: me.id }, select: SELECT })
    }
    const reread = await prisma.user.findUnique({ where: { id: me.id }, select: SELECT })
    if (!reread) return null
    const rest = { ...data }
    delete rest.birthYear
    // Nor may the loser re-apply the server-applied gate role from
    // its own effects (red re-check N1) — the winner's claim already
    // settled the declaration. A role that came from the validated
    // upgrade block above is this request's own and stays.
    if (!upgraded) delete rest.role
    if (Object.keys(rest).length === 0) return reread
    return prisma.user.update({ where: { id: me.id }, data: rest, select: SELECT })
  })()
  if (!user) return unauthorized()
  // F1: a Google sign-up is not complete until the age step, so its
  // welcome email fires here, at gate completion — the digest tick set
  // the precedent by applying at the gate, not at creation. The claim
  // is the only path to the send, so it fires exactly once. Sent via
  // after() (the signup route's E2E-03 pattern) so mail never holds
  // the response.
  if (wonClaim && declarationEffects?.welcomeDue && declarationUser) {
    const welcome = declarationUser
    after(() => sendWelcome(welcome.email, welcome.name).catch((err) => {
      console.error('[account] welcome mail', err instanceof Error ? err.message : err)
    }))
  }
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

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, PATCH', 'cache-control': 'no-store' } })
}
