import { NextResponse } from 'next/server'
import { resendVerification, verifyEmail } from '@/lib/account-flow'
import { getSessionUser, unauthorized } from '@/lib/session'
import { VERIFY_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  // Bounded read: an oversized or malformed body falls through as
  // an empty body, so the refusal below is exactly the one a
  // malformed body always got — no new shape, no unbounded buffer.
  const capped = await readJsonBodyCapped(req, VERIFY_BODY_MAX_BYTES)
  const body = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as Record<string, unknown>
  if (body.resend === true) {
    const me = await getSessionUser()
    if (!me) return unauthorized()
    const result = await resendVerification(me.id)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json(result)
  }
  const token = String(body.token ?? '')
  if (!token) return NextResponse.json({ error: 'That link has expired or already been used.' }, { status: 400 })
  const result = await verifyEmail(token)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
