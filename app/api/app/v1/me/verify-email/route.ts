import { NextResponse } from 'next/server'
import { authenticateAppRequest } from '@/lib/app-auth'
import { resendVerification } from '@/lib/account-flow'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app verification-email resend, for the verify step after
 * registration (or any unverified account). Same shared
 * resendVerification as the web banner: already-verified answers
 * { ok: true, already: true }; otherwise { ok: true, sent, limited }
 * with issuance capped per account inside lib/account-flow and QA
 * addresses never emailed.
 */
export async function POST(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401, headers: NO_STORE })
  const result = await resendVerification(me.id)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status, headers: NO_STORE })
  return NextResponse.json(result, { headers: NO_STORE })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
