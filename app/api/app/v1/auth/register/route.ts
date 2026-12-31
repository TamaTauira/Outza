import { NextResponse, after } from 'next/server'
import { registerAccount } from '@/lib/account-signup'
import { sendVerification } from '@/lib/account-flow'
import { appTokenSecret, issueAppTokens, loginRequestIp } from '@/lib/app-auth'
import { REGISTER_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app registration. The rules are the website's, literally:
 * lib/account-signup is shared with POST /api/signup (same per-IP cap
 * on the same counter, same validation order, mandatory 15+ birth
 * year with the EU/UK under-16 geo block before anything is written,
 * same duplicate 409, promoter role only with the Promoter Terms
 * tick, digest enrolment only on an affirmative tick). The web page
 * signs the new account straight in with the email unverified —
 * verification gates publishing/paying, not signing in — so this door
 * answers the token pair plus the honest state: verificationSent and
 * nextStep 'verify-email', with user.emailVerified false and
 * user.ageState carrying the declared year's state ('child' for
 * 15–17, 'adult' otherwise; registration always collects the year, so
 * never 'unascertained'). The verification email sends after the
 * response, as on the web.
 */
export async function POST(req: Request) {
  const secret = appTokenSecret()
  if (!secret) {
    console.error('[app-auth] no auth secret configured; app registration unavailable')
    return NextResponse.json({ error: 'Sign-in is not available right now.' }, { status: 500, headers: NO_STORE })
  }
  // Bounded read: an oversized body is refused before it is fully
  // buffered or parsed (lib/request-body).
  const body = await readJsonBodyCapped(req, REGISTER_BODY_MAX_BYTES)
  if (!body.ok) {
    return NextResponse.json(
      { error: body.tooLarge ? 'That request is too large.' : 'Invalid request' },
      { status: body.tooLarge ? 413 : 400, headers: NO_STORE },
    )
  }
  let result
  try {
    result = await registerAccount(body.value, {
      ip: loginRequestIp(req),
      country: req.headers.get('x-vercel-ip-country'),
    })
  } catch (err) {
    console.error('[app-auth] register failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not create account' }, { status: 500, headers: NO_STORE })
  }
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      {
        status: result.status,
        headers: result.retryAfterSec ? { ...NO_STORE, 'retry-after': String(result.retryAfterSec) } : NO_STORE,
      },
    )
  }
  const { user, verificationSent } = result
  if (verificationSent) {
    after(async () => {
      await sendVerification(user.id, user.email).catch((err) => {
        console.error('[account] verification mail failed', err instanceof Error ? err.message : err)
      })
    })
  }
  const pair = await issueAppTokens(user, secret)
  return NextResponse.json(
    { ...pair, verificationSent, nextStep: 'verify-email' as const },
    { headers: NO_STORE },
  )
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
