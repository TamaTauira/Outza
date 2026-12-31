import { NextResponse } from 'next/server'
import { verifyEmail } from '@/lib/account-flow'
import { asBody } from '@/lib/app-auth'
import { VERIFY_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app email-verification completion. The token from the
 * verification email's link is presented in the POST body only and
 * consumed by the same lib/account-flow verifyEmail the web door
 * uses (one-day, single-use; the welcome email fires there). The app
 * may instead let the link open on the website — the account state
 * is the same either way, and GET /api/app/v1/me reflects it.
 * Resending lives at POST /api/app/v1/me/verify-email.
 */
export async function POST(req: Request) {
  // Bounded read: an oversized or malformed body falls through as
  // an empty body, so the refusal below is exactly the one a
  // malformed body always got — no new shape, no unbounded buffer.
  const capped = await readJsonBodyCapped(req, VERIFY_BODY_MAX_BYTES)
  const body = asBody(capped.ok ? capped.value : null)
  const token = typeof body.token === 'string' ? body.token : ''
  if (!token || token.length > 512) {
    return NextResponse.json({ error: 'That link has expired or already been used.' }, { status: 400, headers: NO_STORE })
  }
  try {
    const result = await verifyEmail(token)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
    return NextResponse.json({ ok: true }, { headers: NO_STORE })
  } catch (err) {
    console.error('[account] app verify-email', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not verify that email. Try the link again.' }, { status: 500, headers: NO_STORE })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
