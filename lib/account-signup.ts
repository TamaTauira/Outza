import 'server-only'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/db'
import { isPostcode, parseBirthYear, under16GeoBlock } from '@/lib/profile-shared'
import { emailSendingEnabled } from '@/lib/email'
import { isQaAccountEmail } from '@/lib/qa-account'
import { emailActivityDefault } from '@/lib/email-activity'
import { consumerAcceptance, promoterAcceptance, signupTermsError } from '@/lib/legal-docs'
import { recordAcceptance } from '@/lib/terms-accept'
import { passwordError } from '@/lib/passwords'
import { signupIpKey, takeAuthAttempt, SIGNUP_IP_LIMIT_PER_HOUR } from '@/lib/login-rate-limit'
import { parseSchema, signupBody } from '@/lib/api-schemas'
import { isValidEmailShape } from '@/lib/account-trust'
import { CITY_NAMES } from '@/lib/cities'

/**
 * Account registration, shared by the web sign-up door
 * (POST /api/signup) and the native-app door
 * (POST /api/app/v1/auth/register) so the two can never drift: same
 * per-IP attempt cap on the same counter, same validation in the same
 * order, same Children's Code birth-year rule (mandatory, 15+ floor,
 * EU/UK under-16 geo block — an under-age attempt creates no account,
 * no acceptance record, nothing), same duplicate answer, same terms
 * acceptance record, same digest opt-in rule (affirmative tick only,
 * promoters never digest-enrolled).
 *
 * The caller owns what differs: the web door answers { ok, user,
 * verificationSent } and the page then establishes the cookie session;
 * the app door answers the token pair. Both schedule the verification
 * email with after() when verificationSent is true, so mail never
 * holds either response.
 */

export type SignupUserRow = {
  id: string
  email: string
  name: string | null
  image: string | null
  role: string
  orgName: string | null
  homeCity: string
  birthYear: number | null
  emailVerified: Date | null
  sessionVersion: number
}

export type RegisterAccountResult =
  | { ok: true; user: SignupUserRow; verificationSent: boolean }
  | { ok: false; status: number; error: string; retryAfterSec?: number }

export async function registerAccount(
  rawBody: unknown,
  opts: { ip: string | null; country: string | null },
): Promise<RegisterAccountResult> {
  // RT-C29 family: a per-IP attempt cap, counted before any validation
  // so junk traffic spends it too. Generous enough that a household or
  // office signing up together never sees it; a script minting accounts
  // from one address does. Web and app registrations share the one
  // counter, so neither door can be used to walk around the other. A
  // missing IP shares the single 'unknown' bucket rather than
  // skipping the cap — fail closed, never uncapped.
  {
    const attempt = await takeAuthAttempt(signupIpKey(opts.ip ?? 'unknown'), SIGNUP_IP_LIMIT_PER_HOUR)
    if (!attempt.allowed) {
      return {
        ok: false,
        status: 429,
        error: 'A lot of accounts were just created from this network. Try again in a little while.',
        retryAfterSec: attempt.retryAfterSec,
      }
    }
  }
  const parsedBody = parseSchema(signupBody, rawBody)
  if (!parsedBody.ok) return { ok: false, status: 400, error: 'Invalid request' }
  const body = parsedBody.data
  const email = String(body.email ?? '').trim().toLowerCase()
  const password = String(body.password ?? '')
  const name = String(body.name ?? body.fullName ?? '').trim() || null
  const role = body.role === 'PROMOTER' ? 'PROMOTER' : 'CONSUMER'
  // orgName is deliberately optional, mirroring the website form
  // (the promoter/venue name field carries no required rule there):
  // it falls back to the person's name.
  const orgName = role === 'PROMOTER' ? String(body.orgName ?? '').trim() || name : null
  // homeCity is allowlisted to the selectable cities, the PATCH
  // /api/me rule: anything else (absent, junk, an ingest-only city)
  // lands on the Sydney default rather than being stored verbatim.
  const homeCity = typeof body.homeCity === 'string' && CITY_NAMES.includes(body.homeCity) ? body.homeCity : 'Sydney'

  if (!isValidEmailShape(email)) return { ok: false, status: 400, error: 'Enter a valid email' }
  // Children's Code P0 (P0-PLAN §1.1/§1.4): the birth year is
  // mandatory on this door, for event-goers and promoters alike —
  // ascertainment happens here, before anything is written, and an
  // under-15 attempt creates no account, no acceptance record,
  // nothing. (This supersedes the D2 posture, under which the year
  // could be skipped at sign-up and asked for afterwards.)
  // The age block runs before the password rules so an under-age
  // visitor is not asked to invent a stronger password first.
  if (body.birthYear == null || body.birthYear === '') {
    return { ok: false, status: 400, error: 'Enter the year you were born' }
  }
  const p = parseBirthYear(body.birthYear)
  if (p.error || p.year == null) return { ok: false, status: 400, error: p.error ?? 'Enter the year you were born' }
  const geo = under16GeoBlock(opts.country, p.year)
  if (geo) return { ok: false, status: 403, error: geo }
  const birthYear = p.year
  const weak = passwordError(password)
  if (weak) return { ok: false, status: 400, error: weak }
  const pc = typeof body.homePostcode === 'string' ? body.homePostcode.trim() : ''
  if (pc && !isPostcode(pc)) return { ok: false, status: 400, error: 'Postcodes are 4 digits' }

  const termsError = signupTermsError(role, body.agreePromoterTerms)
  if (termsError) return { ok: false, status: 400, error: termsError }

  const existing = await prisma.user.findUnique({ where: { email } })
  if (existing) return { ok: false, status: 409, error: 'An account with this email already exists' }

  // The weekly digest box starts unticked on the sign-up form
  // (Children's Code P0: no pre-ticked consent). The form always sends
  // the box's state for event-goers, and only an affirmative true
  // enrols; an absent field means the offer was never presented, so it
  // stays off. Promoters keep their own report opt-ins and are not
  // digest-enrolled.
  const emailOptIn = role === 'CONSUMER' && body.digestOptIn === true
  let user: SignupUserRow
  try {
    user = await prisma.user.create({
      data: { email, name, role, orgName, homeCity, birthYear, homePostcode: pc || null, emailOptIn, password: await bcrypt.hash(password, 10), emailActivityPersonalisation: emailActivityDefault(opts.country, birthYear) },
      select: {
        id: true, email: true, name: true, image: true, role: true, orgName: true,
        homeCity: true, birthYear: true, emailVerified: true, sessionVersion: true,
      },
    })
  } catch (err) {
    // Two registrations for one address racing past the duplicate
    // check above: the unique email constraint is the arbiter, and
    // the loser gets the same 409 the check would have given it —
    // not a 500. (P2002 is Prisma's unique-violation code.)
    if ((err as { code?: unknown })?.code === 'P2002') {
      return { ok: false, status: 409, error: 'An account with this email already exists' }
    }
    throw err
  }
  // Consumer acceptance is recorded on the create-account act itself
  // (the website form's "By creating an account you agree…" notice);
  // there is no consumer tick field on either door to enforce, and
  // the promoter tick above is the only tick this door checks. The
  // app must present the equivalent notice before calling register.
  const docs = consumerAcceptance()
  if (role === 'PROMOTER') docs.push(promoterAcceptance())
  await recordAcceptance(user.id, docs, 'signup').catch((err) => {
    console.error('[legal] could not record signup acceptance', err instanceof Error ? err.message : err)
  })
  // The verification email must not hold the response. Mail runs through a
  // serialised SMTP queue with 20-second timeouts, so a slow or backed-up
  // send stalled sign-up for 10+ seconds (E2E-03). The account exists
  // either way: the caller sends after the response, and if it fails the
  // account banner (web) / verify step (app) offers a resend. QA
  // addresses are never emailed and mail-off means nothing to send;
  // both still report unsent, as before.
  const verificationSent = emailSendingEnabled() && !isQaAccountEmail(user.email)
  return { ok: true, user, verificationSent }
}
