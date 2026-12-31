import { NextResponse } from 'next/server'
import { asBody, authenticateAppRequest, revokeAppRefreshToken } from '@/lib/app-auth'
import { LOGOUT_BODY_MAX_BYTES, readJsonBodyCapped, salvageJsonStringField } from '@/lib/request-body'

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
  // Bounded read, honest outcome: this door's whole job is burning
  // the presented refresh token, so a body it could not read must
  // not report { ok: true } while the token stays live. When the
  // token is parseable inside the bounded prefix (junk padding
  // past the cap), it is salvaged and revoked — the hash-scoped
  // delete can only burn the caller's own token. Otherwise the
  // refusal says so: 413 oversized, 400 no token presented.
  const capped = await readJsonBodyCapped(req, LOGOUT_BODY_MAX_BYTES)
  const body = asBody(capped.ok ? capped.value : null)
  const raw =
    typeof body.refreshToken === 'string' && body.refreshToken
      ? body.refreshToken
      : capped.ok
        ? ''
        : (salvageJsonStringField(capped.prefix, 'refreshToken', 512) ?? '')
  if (!raw) {
    return NextResponse.json(
      { error: !capped.ok && capped.tooLarge ? 'That request is too large.' : 'No refresh token was presented to revoke.' },
      { status: !capped.ok && capped.tooLarge ? 413 : 400, headers: NO_STORE },
    )
  }
  await revokeAppRefreshToken(me.id, raw)
  return NextResponse.json({ ok: true }, { headers: NO_STORE })
}
