import { NextResponse } from 'next/server'
import { resetPassword } from '@/lib/account-flow'
import { RESET_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  // Bounded read: an oversized or malformed body falls through as
  // an empty body, so the refusal below is exactly the one a
  // malformed body always got — no new shape, no unbounded buffer.
  const capped = await readJsonBodyCapped(req, RESET_BODY_MAX_BYTES)
  const body = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as Record<string, unknown>
  const token = String(body.token ?? '')
  const password = String(body.password ?? '')
  if (!token) return NextResponse.json({ error: 'That link has expired or already been used.' }, { status: 400 })
  try {
    const result = await resetPassword(token, password)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('[account] reset-password', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'The password could not be changed. Try the link again.' }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
