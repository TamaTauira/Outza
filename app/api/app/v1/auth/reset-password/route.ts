import { NextResponse } from 'next/server'
import { resetPassword } from '@/lib/account-flow'
import { asBody } from '@/lib/app-auth'
import { RESET_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app password-reset completion. The token from the reset
 * email's link is presented in the POST body only — never a query
 * string, so it stays out of logs and history — and consumed by the
 * same lib/account-flow resetPassword the web door uses: same
 * password policy, one-hour single-use token, sessionVersion bump,
 * every app refresh token burned, connected Google/Apple identities
 * severed. No token pair is issued: like the web flow, the person
 * signs in again with the new password (requiresReLogin).
 */
export async function POST(req: Request) {
  // Bounded read: an oversized or malformed body falls through as
  // an empty body, so the refusal below is exactly the one a
  // malformed body always got — no new shape, no unbounded buffer.
  const capped = await readJsonBodyCapped(req, RESET_BODY_MAX_BYTES)
  const body = asBody(capped.ok ? capped.value : null)
  const token = typeof body.token === 'string' ? body.token : ''
  const password = typeof body.password === 'string' ? body.password : ''
  if (!token || token.length > 512) {
    return NextResponse.json({ error: 'That link has expired or already been used.' }, { status: 400, headers: NO_STORE })
  }
  try {
    const result = await resetPassword(token, password)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
    return NextResponse.json({ ok: true, requiresReLogin: true }, { headers: NO_STORE })
  } catch (err) {
    console.error('[account] app reset-password', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'The password could not be changed. Try the link again.' }, { status: 500, headers: NO_STORE })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
