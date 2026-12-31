import { NextResponse, after } from 'next/server'
import { forgotPasswordDoor } from '@/lib/account-flow'
import { GENERIC_RESET_MESSAGE } from '@/lib/account-trust'
import { loginRequestIp } from '@/lib/login-rate-limit'
import { forgotPasswordBody, parseSchema } from '@/lib/api-schemas'
import { FORGOT_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

/** Always the same response, whether or not the email has an account.
 *  The caps and issuance live in lib/account-flow's forgotPasswordDoor,
 *  shared with the native-app door. */
export async function POST(req: Request) {
  // Bounded read before parse. Oversized, malformed and schema
  // failures all get the same generic body and status as every other
  // answer from this door (no account-existence oracle) — and still
  // take the door's caps, so a refused body is never a cheaper,
  // cap-free path.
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
  return NextResponse.json(result)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
