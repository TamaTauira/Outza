import { NextResponse } from 'next/server'
import { appTokenSecret, issueAppTokens, loginRequestIp, takeAppleAttempt } from '@/lib/app-auth'
import { exchangeAppleIdentityToken } from '@/lib/app-auth-account'
import { appleAudiences } from '@/lib/apple-auth-core'
import { appAppleBody, parseSchema } from '@/lib/api-schemas'
import { APPLE_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app Sign in with Apple: exchange an Apple identity token for
 * the app token pair. Dev-build-ready but fail-closed until
 * configured: with no APPLE_APP_CLIENT_IDS set (Apple Developer
 * enrolment does not exist yet) this answers 501 and verifies
 * nothing, the Google door's posture — it never fakes success. When
 * configured (the audience will be the bundle id au.vibepeep.app),
 * the token is verified against Apple's JWKS (RS256, issuer,
 * audience, expiry, nonce binding when the app requested one) and
 * resolved by lib/app-auth-account: a linked (apple, sub) identity
 * signs in; an unlinked verified email creates the shell account
 * (ageState 'unascertained' in the payload — the app routes to the
 * age step); an email that already has an account is a 409, never a
 * silent link. The response adds isNewAccount and isPrivateEmail
 * (Apple private-relay) to the usual pair shape.
 *
 * App contract: { identityToken, nonce, name? } — nonce is REQUIRED,
 * the RAW nonce whose SHA-256 hex was sent to Apple; name is the
 * full name Apple shares only on first authorization.
 */
export async function POST(req: Request) {
  const audiences = appleAudiences()
  if (!audiences.length) {
    return NextResponse.json(
      { error: 'Apple sign-in for the app is not set up yet. Use your email and password, or sign in on the web.' },
      { status: 501, headers: NO_STORE },
    )
  }
  const secret = appTokenSecret()
  if (!secret) {
    console.error('[app-auth] no auth secret configured; app Apple sign-in unavailable')
    return NextResponse.json({ error: 'Sign-in is not available right now.' }, { status: 500, headers: NO_STORE })
  }
  const attempt = await takeAppleAttempt(loginRequestIp(req))
  if (!attempt.allowed) {
    return NextResponse.json(
      { error: 'Too many sign-in attempts. Try again in a little while.' },
      { status: 429, headers: { ...NO_STORE, 'retry-after': String(attempt.retryAfterSec) } },
    )
  }
  // Attempt cap first (above), then the bounded read: an oversized
  // body is refused before it is fully buffered or parsed.
  const body = await readJsonBodyCapped(req, APPLE_BODY_MAX_BYTES)
  if (!body.ok) {
    return NextResponse.json(
      { error: body.tooLarge ? 'That request is too large.' : 'Invalid Apple sign-in.' },
      { status: body.tooLarge ? 413 : 401, headers: NO_STORE },
    )
  }
  const parsedBody = parseSchema(appAppleBody, body.value)
  if (!parsedBody.ok || !parsedBody.data.identityToken || !parsedBody.data.nonce?.trim()) {
    return NextResponse.json({ error: 'Invalid Apple sign-in.' }, { status: 401, headers: NO_STORE })
  }
  let result
  try {
    result = await exchangeAppleIdentityToken({
      identityToken: parsedBody.data.identityToken,
      rawNonce: parsedBody.data.nonce?.trim() ? parsedBody.data.nonce : null,
      name: parsedBody.data.name ?? parsedBody.data.fullName,
      audiences,
    })
  } catch (err) {
    console.error('[app-auth] apple exchange failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Apple sign-in is not available right now. Try again in a little while.' }, { status: 503, headers: NO_STORE })
  }
  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
  }
  const pair = await issueAppTokens(result.user, secret)
  return NextResponse.json(
    { ...pair, isNewAccount: result.isNewAccount, isPrivateEmail: result.isPrivateEmail },
    { headers: NO_STORE },
  )
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
