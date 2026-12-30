import { NextResponse } from 'next/server'
import { appTokenSecret, asBody, issueAppTokens, loginRequestIp, loginWithPassword } from '@/lib/app-auth'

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
  const body = asBody(await req.json().catch(() => null))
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
