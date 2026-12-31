import { NextResponse } from 'next/server'
import { authenticateAppRequest, loginRequestIp } from '@/lib/app-auth'
import { changePassword } from '@/lib/account-flow'
import { appPasswordChangeBody, parseSchema } from '@/lib/api-schemas'
import { PASSWORD_CHANGE_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app password change: { current, next, confirm? }, the web
 * form's exact fields and rules (lib/account-flow's changePassword,
 * shared with POST /api/me/password — same strict schema, same
 * per-account/IP failure throttle with an honest 429). The change
 * bumps sessionVersion, burns every app refresh token and severs
 * connected Google/Apple identities in the same transaction, so all
 * sessions end — including this device's — provider sign-in must be
 * reconnected deliberately, and the person signs in again with the
 * new password, exactly as the web session ends. No fresh pair is
 * issued (requiresReLogin). Accounts with no password
 * (Google/Apple-created) get the web door's refusal.
 */
export async function POST(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401, headers: NO_STORE })
  const body = await readJsonBodyCapped(req, PASSWORD_CHANGE_BODY_MAX_BYTES)
  if (!body.ok) {
    return NextResponse.json(
      { error: body.tooLarge ? 'That request is too large.' : 'Invalid request' },
      { status: body.tooLarge ? 413 : 400, headers: NO_STORE },
    )
  }
  const parsedBody = parseSchema(appPasswordChangeBody, body.value)
  if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers: NO_STORE })
  const result = await changePassword(
    { id: me.id, email: me.email },
    {
      current: parsedBody.data.current,
      next: parsedBody.data.next,
      confirm: parsedBody.data.confirm,
    },
    loginRequestIp(req),
  )
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      {
        status: result.status,
        headers: result.retryAfterSec ? { ...NO_STORE, 'retry-after': String(result.retryAfterSec) } : NO_STORE,
      },
    )
  }
  return NextResponse.json({ ok: true, requiresReLogin: true }, { headers: NO_STORE })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
