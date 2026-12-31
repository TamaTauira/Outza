import { NextResponse, after } from 'next/server'
import { forgotPasswordDoor } from '@/lib/account-flow'
import { GENERIC_RESET_MESSAGE } from '@/lib/account-trust'
import { loginRequestIp } from '@/lib/login-rate-limit'
import { forgotPasswordBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

/** Always the same response, whether or not the email has an account.
 *  The caps and issuance live in lib/account-flow's forgotPasswordDoor,
 *  shared with the native-app door. */
export async function POST(req: Request) {
  const rawBody = await req.json().catch(() => ({}))
  const parsedBody = parseSchema(forgotPasswordBody, rawBody)
  // Schema failure gets the same generic body and the same status as
  // every other answer from this door (no account-existence oracle).
  if (!parsedBody.ok) return NextResponse.json({ message: GENERIC_RESET_MESSAGE })
  // Issuance (lookup, token, SMTP) runs after the response so an
  // address with an account answers no slower than one without.
  const result = await forgotPasswordDoor(parsedBody.data.email ?? '', loginRequestIp(req), (task) => after(task))
  return NextResponse.json(result)
}
