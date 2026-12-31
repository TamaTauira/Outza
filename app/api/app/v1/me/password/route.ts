import { NextResponse } from 'next/server'
import { authenticateAppRequest } from '@/lib/app-auth'
import { changePassword } from '@/lib/account-flow'
import { appPasswordChangeBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app password change: { current, next, confirm? }, the web
 * form's exact fields and rules (lib/account-flow's changePassword,
 * shared with POST /api/me/password). The change bumps
 * sessionVersion and burns every app refresh token in the same
 * transaction, so all sessions end — including this device's — and
 * the person signs in again with the new password, exactly as the
 * web session ends. No fresh pair is issued (requiresReLogin).
 * Accounts with no password (Google/Apple-created) get the web
 * door's refusal.
 */
export async function POST(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401, headers: NO_STORE })
  const rawBody = await req.json().catch(() => ({}))
  const parsedBody = parseSchema(appPasswordChangeBody, rawBody)
  if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400, headers: NO_STORE })
  const result = await changePassword(
    { id: me.id, email: me.email },
    {
      current: parsedBody.data.current ?? '',
      next: parsedBody.data.next ?? '',
      confirm: parsedBody.data.confirm ?? undefined,
    },
  )
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
  return NextResponse.json({ ok: true, requiresReLogin: true }, { headers: NO_STORE })
}
