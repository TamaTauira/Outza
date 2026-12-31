import { NextResponse } from 'next/server'
import { appTokenSecret, asBody, loginRequestIp, rotateAppRefreshToken } from '@/lib/app-auth'
import { REFRESH_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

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
  // Bounded read: an oversized or malformed body falls through as
  // an empty body, so the refusal below is exactly the one a
  // malformed body always got — no new shape, no unbounded buffer.
  const capped = await readJsonBodyCapped(req, REFRESH_BODY_MAX_BYTES)
  const body = asBody(capped.ok ? capped.value : null)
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

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
