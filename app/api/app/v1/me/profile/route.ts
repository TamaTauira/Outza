import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import { appUserPayload } from '@/lib/app-auth-core'
import { CATEGORIES } from '@/lib/categories'
import { CITY_NAMES } from '@/lib/cities'
import { isPostcode } from '@/lib/profile-shared'
import { isQaAccountEmail } from '@/lib/qa-account'
import { PROFILE_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'
import { safeWebsiteUrl } from '@/lib/safe-url'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function unauthorized() {
  return NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401, headers: NO_STORE })
}

function json(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, { status: init?.status, headers: NO_STORE })
}

const SELECT = {
  id: true, name: true, email: true, image: true, role: true, orgName: true, bio: true, website: true, homeCity: true,
  preferredCategories: true, preferredCities: true, emailOptIn: true, emailFrequency: true, emailActivityPersonalisation: true,
  reminderOptIn: true, venueMonthlyOptOut: true,
  birthYear: true, homePostcode: true, emailVerified: true, createdAt: true,
} as const

type ProfileRow = {
  id: string
  name: string | null
  email: string
  image: string | null
  role: string
  orgName: string | null
  bio: string | null
  website: string | null
  homeCity: string
  preferredCategories: string[]
  preferredCities: string[]
  emailOptIn: boolean
  emailFrequency: string
  emailActivityPersonalisation: boolean
  reminderOptIn: boolean
  venueMonthlyOptOut: boolean
  birthYear: number | null
  homePostcode: string | null
  emailVerified: Date | null
  createdAt: Date
}

/** The app payload (appUserPayload) plus the profile/preference fields
 *  the app's Profile screen reads and edits. */
function profilePayload(u: ProfileRow) {
  return {
    ...appUserPayload(u),
    bio: u.bio,
    website: u.website,
    preferredCategories: u.preferredCategories,
    preferredCities: u.preferredCities,
    emailOptIn: u.emailOptIn,
    emailFrequency: u.emailFrequency,
    emailActivityPersonalisation: u.emailActivityPersonalisation,
    reminderOptIn: u.reminderOptIn,
    venueMonthlyOptOut: u.venueMonthlyOptOut,
    homePostcode: u.homePostcode,
    // Fail-safe: serialise defensively so a driver quirk can never
    // turn a successful update into a thrown 500.
    createdAt:
      u.createdAt instanceof Date
        ? u.createdAt.toISOString()
        : new Date(u.createdAt as unknown as string).toISOString(),
  }
}

/**
 * The native app's profile surface: read and update the signed-in
 * account's profile and email preferences. The field validation,
 * QA-account forcing, the Children's Code gate on sensitive fields
 * for unascertained accounts, and the reminder opt-out marker mirror
 * the web PATCH /api/me exactly. Two web PATCH concerns deliberately
 * do NOT live here: year-of-birth declarations (the app has its own
 * /api/app/v1/me/birth-year door, with the same gates) and the
 * promoter role upgrade (a legal-acceptance flow that stays on the
 * website; the app's promoter surface is read-only). Bodies carrying
 * either are refused explicitly rather than silently ignored.
 *
 * Two smaller notes. (1) venueMonthlyOptOut: the web PATCH accepts
 * the flag from any signed-in account; this route additionally lets
 * the QA forcing override it (as it does emailOptIn/reminderOptIn) —
 * QA rows end in the same forced state either way. (2) The `image`
 * field is validated and returned for payload parity with the web,
 * but the app has no avatar/logo UI yet, so nothing sends it today.
 */
export async function GET(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return unauthorized()
  const user = await prisma.user.findUnique({ where: { id: me.id }, select: SELECT })
  if (!user) return unauthorized()
  return json({ profile: profilePayload(user) })
}

export async function PATCH(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return unauthorized()
  const capped = await readJsonBodyCapped(req, PROFILE_BODY_MAX_BYTES)
  if (!capped.ok && !capped.empty) {
    return json(
      { error: capped.tooLarge ? 'That request is too large.' : 'Invalid request.' },
      { status: capped.tooLarge ? 413 : 400 },
    )
  }
  const b = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as Record<string, any>
  if ('birthYear' in b) {
    return json({ error: 'Your year of birth is set in the age step, not in profile settings.' }, { status: 400 })
  }
  if ('role' in b) {
    return json({ error: 'Promoter accounts are set up on the website for now.' }, { status: 400 })
  }
  const catNames = new Set(CATEGORIES.map((c) => c.name))
  const data: Record<string, unknown> = {}
  if (typeof b.name === 'string') data.name = b.name.trim().slice(0, 80) || null
  if (typeof b.orgName === 'string') data.orgName = b.orgName.trim().slice(0, 120) || null
  if (typeof b.bio === 'string') data.bio = b.bio.trim().slice(0, 1000) || null
  if (typeof b.website === 'string') {
    const site = b.website.trim().slice(0, 300)
    if (site && !safeWebsiteUrl(site)) return json({ error: 'Website must start with https://' }, { status: 400 })
    data.website = site ? safeWebsiteUrl(site) : null
  }
  if (typeof b.image === 'string') {
    const img = b.image.trim().slice(0, 500)
    if (img && !safeWebsiteUrl(img)) return json({ error: 'Logo link must start with https://' }, { status: 400 })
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
  // Children's Code gate, as on the web: an unascertained account
  // (no birth year on record) cannot arm marketing opt-ins or email
  // personalisation before declaring — the app routes it to the age
  // step first. One deliberate hardening over the web route: if the
  // birth-year lookup itself fails, this route fails CLOSED (500)
  // rather than proceeding unproven; the web route proceeds (and in
  // practice its update would fail against the same database).
  {
    const sensitive = 'emailOptIn' in b || 'emailActivityPersonalisation' in b || 'reminderOptIn' in b
    if (sensitive) {
      const currentYear = await prisma.user
        .findUnique({ where: { id: me.id }, select: { birthYear: true } })
        .catch(() => undefined)
      if (currentYear === undefined) {
        return json({ error: 'Something went wrong. Please try again.' }, { status: 500 })
      }
      if (currentYear && currentYear.birthYear == null) {
        return json({ error: 'Add your year of birth first — it takes a few seconds and unlocks the rest of your account.' }, { status: 403 })
      }
    }
  }
  if (['daily', 'weekly', 'monthly'].includes(b.emailFrequency)) data.emailFrequency = b.emailFrequency
  if ('homePostcode' in b) {
    const pc = typeof b.homePostcode === 'string' ? b.homePostcode.trim() : ''
    if (pc && !isPostcode(pc)) return json({ error: 'Postcodes are 4 digits' }, { status: 400 })
    data.homePostcode = pc || null
  }
  const user = await prisma.user.update({ where: { id: me.id }, data, select: SELECT })
  // D4: switching the day-before nudge off leaves a durable marker, so
  // the first-save arm can never silently re-arm a deliberate opt-out.
  if (b.reminderOptIn === false) {
    await prisma.watchNotice.createMany({
      data: [{ userId: me.id, kind: 'REMINDER-ARM', eventId: 'account' }],
      skipDuplicates: true,
    }).catch((err) => {
      console.error('[app profile] reminder opt-out marker', err instanceof Error ? err.message : err)
    })
  }
  return json({ profile: profilePayload(user) })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, PATCH', 'cache-control': 'no-store' } })
}
