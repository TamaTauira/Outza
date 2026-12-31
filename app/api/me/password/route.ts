import { NextResponse } from 'next/server'
import { getSessionUser, unauthorized } from '@/lib/session'
import { changePassword } from '@/lib/account-flow'

export const dynamic = 'force-dynamic'

/** Change the password on an email/password account. The rules live
 *  in lib/account-flow's changePassword, shared with the native-app
 *  door; the sessionVersion bump ends this session too, so the person
 *  signs in again with the new password. */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const b = await req.json().catch(() => ({}))
  const result = await changePassword(
    { id: me.id, email: me.email },
    { current: String(b.current ?? ''), next: String(b.next ?? ''), confirm: b.confirm },
  )
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
