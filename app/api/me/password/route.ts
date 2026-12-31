import { NextResponse } from 'next/server'
import { getSessionUser, unauthorized } from '@/lib/session'
import { changePassword } from '@/lib/account-flow'
import { loginRequestIp } from '@/lib/login-rate-limit'
import { parseSchema, passwordChangeBody } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

/** Change the password on an email/password account. The rules live
 *  in lib/account-flow's changePassword, shared with the native-app
 *  door — including the strict body schema (a null or malformed body
 *  is a 400, never a throw), the per-account/IP failure throttle on
 *  the current-password compare (an honest 429), the provider-link
 *  sever, and the sessionVersion bump that ends this session too, so
 *  the person signs in again with the new password. */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const rawBody = await req.json().catch(() => null)
  const parsedBody = parseSchema(passwordChangeBody, rawBody)
  if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const result = await changePassword(
    { id: me.id, email: me.email },
    {
      current: parsedBody.data.current,
      next: parsedBody.data.next,
      confirm: parsedBody.data.confirm ?? undefined,
    },
    loginRequestIp(req),
  )
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      {
        status: result.status,
        headers: result.retryAfterSec ? { 'Retry-After': String(result.retryAfterSec) } : undefined,
      },
    )
  }
  return NextResponse.json({ ok: true })
}
