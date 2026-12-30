import { NextResponse } from 'next/server'
import { appTokenSecret, asBody, loginRequestIp, rotateAppRefreshToken } from '@/lib/app-auth'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app token refresh. Refresh tokens are single-use: a successful
 * call consumes the presented token and returns a fresh pair, and
 * presenting a consumed token again revokes every app session for the
 * account (lib/app-auth). Every refusal carries the same message.
 */
export async function POST(req: Request) {
  const secret = appTokenSecret()
  if (!secret) {
    console.error('[app-auth] no auth secret configured; app refresh unavailable')
    return NextResponse.json({ error: 'Sign-in is not available right now.' }, { status: 500, headers: NO_STORE })
  }
  const body = asBody(await req.json().catch(() => null))
  const raw = typeof body.refreshToken === 'string' ? body.refreshToken : ''
  const result = await rotateAppRefreshToken(raw, loginRequestIp(req), secret)
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      {
        status: result.status,
        headers: result.retryAfterSec ? { ...NO_STORE, 'retry-after': String(result.retryAfterSec) } : NO_STORE,
      },
    )
  }
  return NextResponse.json(result.pair, { headers: NO_STORE })
}
