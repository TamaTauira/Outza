import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { APP_USER_SELECT, appTokenSecret, asBody, issueAppTokens, loginRequestIp, takeGoogleAttempt } from '@/lib/app-auth'
import { providerEmailVerifiesAccount } from '@/lib/account-trust'
import { GOOGLE_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app Google sign-in: exchange a Google ID token minted by the
 * native Google SDK for the app token pair.
 *
 * SCOPE CUT (by design, recorded in the Phase 1 design note): native
 * Google sign-in needs iOS/Android OAuth client IDs in Tama's own
 * Google Cloud console — until those exist and are listed in
 * GOOGLE_APP_CLIENT_IDS, this door answers 501 rather than guessing an
 * audience to verify against. The web GOOGLE_CLIENT_ID cannot mint
 * native ID tokens and is never accepted here.
 *
 * When configured, the token is verified with Google's tokeninfo
 * endpoint and the audience must match a configured client id, with
 * email_verified required true (RT-C16 parity: a missing claim never
 * verifies). Account resolution follows the web rule exactly (owner
 * decision 2026-12-14 — no allowDangerousEmailAccountLinking): only an
 * existing (google, sub) Account link signs in; an unlinked Google
 * identity is refused, never silently matched by email, and this door
 * creates no accounts — Google sign-up completes through the web
 * onboarding and age-step machinery.
 */
export async function POST(req: Request) {
  const clientIds = (process.env.GOOGLE_APP_CLIENT_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (!clientIds.length) {
    return NextResponse.json(
      { error: 'Google sign-in for the app is not set up yet. Use your email and password, or sign in on the web.' },
      { status: 501, headers: NO_STORE },
    )
  }
  const secret = appTokenSecret()
  if (!secret) {
    console.error('[app-auth] no auth secret configured; app Google sign-in unavailable')
    return NextResponse.json({ error: 'Sign-in is not available right now.' }, { status: 500, headers: NO_STORE })
  }
  const attempt = await takeGoogleAttempt(loginRequestIp(req))
  if (!attempt.allowed) {
    return NextResponse.json(
      { error: 'Too many sign-in attempts. Try again in a little while.' },
      { status: 429, headers: { ...NO_STORE, 'retry-after': String(attempt.retryAfterSec) } },
    )
  }
  // Attempt cap first (above), then the bounded read: an oversized
  // body is refused before it is fully buffered or parsed.
  const capped = await readJsonBodyCapped(req, GOOGLE_BODY_MAX_BYTES)
  if (!capped.ok) {
    return NextResponse.json(
      { error: capped.tooLarge ? 'That request is too large.' : 'Invalid Google sign-in.' },
      { status: capped.tooLarge ? 413 : 401, headers: NO_STORE },
    )
  }
  const body = asBody(capped.value)
  const idToken = typeof body.idToken === 'string' ? body.idToken : ''
  if (!idToken || idToken.length > 8192) return NextResponse.json({ error: 'Invalid Google sign-in.' }, { status: 401, headers: NO_STORE })
  let claims: Record<string, unknown>
  try {
    // POST form body, not a query string: the ID token stays out
    // of URLs (and therefore out of any log that records them).
    const res = await fetch('https://oauth2.googleapis.com/tokeninfo', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ id_token: idToken }),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) return NextResponse.json({ error: 'Invalid Google sign-in.' }, { status: 401, headers: NO_STORE })
    claims = (await res.json()) as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: 'Invalid Google sign-in.' }, { status: 401, headers: NO_STORE })
  }
  const aud = typeof claims.aud === 'string' ? claims.aud : ''
  const sub = typeof claims.sub === 'string' ? claims.sub : ''
  const iss = typeof claims.iss === 'string' ? claims.iss : ''
  const expiresIn = Number(claims.expires_in)
  if (!sub || !clientIds.includes(aud) || claims.email_verified !== 'true'
    || !Number.isFinite(expiresIn) || expiresIn <= 0
    || (iss !== 'accounts.google.com' && iss !== 'https://accounts.google.com')) {
    return NextResponse.json({ error: 'Invalid Google sign-in.' }, { status: 401, headers: NO_STORE })
  }
  const account = await prisma.account.findUnique({
    where: { provider_providerAccountId: { provider: 'google', providerAccountId: sub } },
    select: { userId: true },
  })
  if (!account) {
    return NextResponse.json(
      { error: 'That Google account is not connected to a VibePeep account. Sign in on the web to connect it.' },
      { status: 409, headers: NO_STORE },
    )
  }
  let user = await prisma.user.findUnique({ where: { id: account.userId }, select: APP_USER_SELECT })
  if (!user) {
    return NextResponse.json(
      { error: 'That Google account is not connected to a VibePeep account. Sign in on the web to connect it.' },
      { status: 409, headers: NO_STORE },
    )
  }
  // Web parity (the signIn callback's returning-user stamp): a linked
  // Google identity verifies the account's address only when the
  // mailbox Google vouches for IS that address
  // (providerEmailVerifiesAccount, the Apple door's rule) — a linked
  // identity under a different mailbox proves nothing about this
  // account's address and must not clear its publish gate. Only an
  // explicit email_verified true reaches this point.
  if (!user.emailVerified && providerEmailVerifiesAccount(claims.email, user.email)) {
    const stamped = new Date()
    const written = await prisma.user
      .updateMany({ where: { id: user.id, emailVerified: null }, data: { emailVerified: stamped } })
      .catch((err) => {
        console.error('[app-auth] google verify', err instanceof Error ? err.message : err)
        return null
      })
    // The payload claims verified only when the write actually
    // landed: a failed or zero-row stamp must not hand the app a
    // verified state the database does not hold.
    if (written && written.count === 1) {
      user = { ...user, emailVerified: stamped }
    } else {
      // A zero-row stamp usually means a concurrent verify landed
      // first (the where clause requires emailVerified: null):
      // reread rather than report the stale unverified state.
      const reread = await prisma.user
        .findUnique({ where: { id: user.id }, select: { emailVerified: true } })
        .catch(() => null)
      if (reread?.emailVerified) user = { ...user, emailVerified: reread.emailVerified }
    }
  }
  const pair = await issueAppTokens(user, secret)
  return NextResponse.json(pair, { headers: NO_STORE })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
