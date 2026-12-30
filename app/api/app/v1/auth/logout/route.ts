import { NextResponse } from 'next/server'
import { asBody, authenticateAppRequest, revokeAppRefreshToken } from '@/lib/app-auth'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app sign-out on this device: burns the presented refresh
 * token so it can never mint another access token. The access token
 * itself is stateless — it dies at its own 15-minute expiry (or at the
 * next password change) and the client discards it.
 */
export async function POST(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401, headers: NO_STORE })
  const body = asBody(await req.json().catch(() => null))
  const raw = typeof body.refreshToken === 'string' ? body.refreshToken : ''
  await revokeAppRefreshToken(me.id, raw)
  return NextResponse.json({ ok: true }, { headers: NO_STORE })
}
