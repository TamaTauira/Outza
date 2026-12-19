import { NextResponse, after } from 'next/server'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/db'
import { isPostcode, parseBirthYear, under16GeoBlock } from '@/lib/profile-shared'
import { sendVerification } from '@/lib/account-flow'
import { emailSendingEnabled } from '@/lib/email'
import { isQaAccountEmail } from '@/lib/qa-account'
import { emailActivityDefault } from '@/lib/email-activity'
import { consumerAcceptance, promoterAcceptance, signupTermsError } from '@/lib/legal-docs'
import { recordAcceptance } from '@/lib/terms-accept'
import { passwordError } from '@/lib/passwords'
import { loginRequestIp, signupIpKey, takeAuthAttempt, SIGNUP_IP_LIMIT_PER_HOUR } from '@/lib/login-rate-limit'
import { parseSchema, signupBody } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  try {
    // RT-C29 family: a per-IP attempt cap, counted before any validation
    // so junk traffic spends it too. Generous enough that a household or
    // office signing up together never sees it; a script minting accounts
    // from one address does.
    const ip = loginRequestIp(req)
    if (ip) {
      const attempt = await takeAuthAttempt(signupIpKey(ip), SIGNUP_IP_LIMIT_PER_HOUR)
      if (!attempt.allowed) {
        return NextResponse.json(
          { error: 'A lot of accounts were just created from this network. Try again in a little while.' },
          { status: 429, headers: { 'Retry-After': String(attempt.retryAfterSec) } },
        )
      }
    }
    const rawBody = await req.json().catch(() => ({}))
    const parsedBody = parseSchema(signupBody, rawBody)
    if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const body = parsedBody.data
    const email = String(body.email ?? '').trim().toLowerCase()
    const password = String(body.password ?? '')
    const name = String(body.name ?? body.fullName ?? '').trim() || null
    const role = body.role === 'PROMOTER' ? 'PROMOTER' : 'CONSUMER'
    const orgName = role === 'PROMOTER' ? String(body.orgName ?? '').trim() || name : null
    const homeCity = typeof body.homeCity === 'string' && body.homeCity ? body.homeCity : 'Sydney'

    if (!/^\S+@\S+\.\S+$/.test(email)) return NextResponse.json({ error: 'Enter a valid email' }, { status: 400 })
    // Children's Code P0 (P0-PLAN §1.1/§1.4): the birth year is
    // mandatory on this door, for event-goers and promoters alike —
    // ascertainment happens here, before anything is written, and an
    // under-15 attempt creates no account, no acceptance record,
    // nothing. (This supersedes the D2 posture, under which the year
    // could be skipped at sign-up and asked for afterwards.)
    // The age block runs before the password rules so an under-age
    // visitor is not asked to invent a stronger password first.
    if (body.birthYear == null || body.birthYear === '') {
      return NextResponse.json({ error: 'Enter the year you were born' }, { status: 400 })
    }
    const p = parseBirthYear(body.birthYear)
    if (p.error || p.year == null) return NextResponse.json({ error: p.error ?? 'Enter the year you were born' }, { status: 400 })
    const geo = under16GeoBlock(req.headers.get('x-vercel-ip-country'), p.year)
    if (geo) return NextResponse.json({ error: geo }, { status: 403 })
    const birthYear = p.year
    const weak = passwordError(password)
    if (weak) return NextResponse.json({ error: weak }, { status: 400 })
    const pc = typeof body.homePostcode === 'string' ? body.homePostcode.trim() : ''
    if (pc && !isPostcode(pc)) return NextResponse.json({ error: 'Postcodes are 4 digits' }, { status: 400 })

    const termsError = signupTermsError(role, body.agreePromoterTerms)
    if (termsError) return NextResponse.json({ error: termsError }, { status: 400 })

    const existing = await prisma.user.findUnique({ where: { email } })
    if (existing) return NextResponse.json({ error: 'An account with this email already exists' }, { status: 409 })

    // The weekly digest box starts unticked on the sign-up form
    // (Children's Code P0: no pre-ticked consent). The form always sends
    // the box's state for event-goers, and only an affirmative true
    // enrols; an absent field means the offer was never presented, so it
    // stays off. Promoters keep their own report opt-ins and are not
    // digest-enrolled.
    const emailOptIn = role === 'CONSUMER' && body.digestOptIn === true
    const user = await prisma.user.create({
      data: { email, name, role, orgName, homeCity, birthYear, homePostcode: pc || null, emailOptIn, password: await bcrypt.hash(password, 10), emailActivityPersonalisation: emailActivityDefault(req.headers.get('x-vercel-ip-country'), birthYear) },
      select: { id: true, email: true, role: true },
    })
    const docs = consumerAcceptance()
    if (role === 'PROMOTER') docs.push(promoterAcceptance())
    await recordAcceptance(user.id, docs, 'signup').catch((err) => {
      console.error('[legal] could not record signup acceptance', err instanceof Error ? err.message : err)
    })
    // The verification email must not hold the response. Mail runs through a
    // serialised SMTP queue with 20-second timeouts, so a slow or backed-up
    // send stalled sign-up for 10+ seconds (E2E-03). The account exists
    // either way: the send runs after the response, and if it fails the
    // account banner offers a resend. QA addresses are never emailed and
    // mail-off means nothing to send; both still report unsent, as before.
    const verificationSent = emailSendingEnabled() && !isQaAccountEmail(user.email)
    if (verificationSent) {
      after(async () => {
        await sendVerification(user.id, user.email).catch((err) => {
          console.error('[account] verification mail failed', err instanceof Error ? err.message : err)
        })
      })
    }
    return NextResponse.json({ ok: true, user, verificationSent })
  } catch (e) {
    console.error('signup error', e)
    return NextResponse.json({ error: 'Could not create account' }, { status: 500 })
  }
}
