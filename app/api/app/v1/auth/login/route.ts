import { NextResponse } from 'next/server'
import { appTokenSecret, asBody, issueAppTokens, loginRequestIp, loginWithPassword } from '@/lib/app-auth'
import { LOGIN_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app password sign-in. Issues the app token pair (lib/app-auth)
 * against the same accounts and the same shared failure throttle as the
 * web doors; the web cookie sign-in itself is untouched. Sign-in is not
 * blocked by an unverified email or an undeclared birth year — web
 * parity: those gates apply to actions, and the payload's emailVerified
 * / ageState fields let the app route exactly as the web does.
 */
export async function POST(req: Request) {
  const secret = appTokenSecret()
  if (!secret) {
    console.error('[app-auth] no auth secret configured; app sign-in unavailable')
    return NextResponse.json({ error: 'Sign-in is not available right now.' }, { status: 500, headers: NO_STORE })
  }
  // Bounded read: an oversized or malformed body falls through as
  // an empty body, so the refusal below is exactly the one a
  // malformed body always got — no new shape, no unbounded buffer.
  const capped = await readJsonBodyCapped(req, LOGIN_BODY_MAX_BYTES)
  const body = asBody(capped.ok ? capped.value : null)
  const email = String(body.email ?? '')
  const password = String(body.password ?? '')
  const result = await loginWithPassword(email, password, loginRequestIp(req))
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      {
        status: result.status,
        headers: result.retryAfterSec ? { ...NO_STORE, 'retry-after': String(result.retryAfterSec) } : NO_STORE,
      },
    )
  }
  const pair = await issueAppTokens(result.user, secret)
  return NextResponse.json(pair, { headers: NO_STORE })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
