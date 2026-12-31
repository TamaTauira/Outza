import { NextResponse, after } from 'next/server'
import { forgotPasswordDoor } from '@/lib/account-flow'
import { GENERIC_RESET_MESSAGE } from '@/lib/account-trust'
import { loginRequestIp } from '@/lib/app-auth'
import { forgotPasswordBody, parseSchema } from '@/lib/api-schemas'
import { FORGOT_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * Native-app forgot-password. Enumeration-safe by construction: the
 * shared door in lib/account-flow always answers the same generic
 * message (account or not, capped or not), on the same per-IP and
 * per-email counters as the web door. The reset email carries the
 * website link (/reset-password?token=…); the app may intercept that
 * link and complete through POST /api/app/v1/auth/reset-password, or
 * let it open on the web — the token, its one-hour expiry and its
 * single use are the same either way.
 */
export async function POST(req: Request) {
  // Bounded read before parse: an oversized body is refused without
  // being fully buffered. Every refusal — oversized, malformed,
  // schema — still goes through the door's cap takes with the same
  // generic answer, so no path is cheaper or cap-free.
  const body = await readJsonBodyCapped(req, FORGOT_BODY_MAX_BYTES)
  const parsedBody = body.ok ? parseSchema(forgotPasswordBody, body.value) : { ok: false as const }
  // Issuance (lookup, token, SMTP) runs after the response so an
  // address with an account answers no slower than one without.
  const result = await forgotPasswordDoor(
    parsedBody.ok ? parsedBody.data.email ?? '' : '',
    loginRequestIp(req),
    (task) => after(task),
    parsedBody.ok,
  )
  return NextResponse.json(result, { headers: NO_STORE })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
