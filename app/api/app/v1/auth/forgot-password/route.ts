import { NextResponse, after } from 'next/server'
import { forgotPasswordDoor } from '@/lib/account-flow'
import { GENERIC_RESET_MESSAGE } from '@/lib/account-trust'
import { loginRequestIp } from '@/lib/app-auth'
import { forgotPasswordBody, parseSchema } from '@/lib/api-schemas'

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
  const rawBody = await req.json().catch(() => ({}))
  const parsedBody = parseSchema(forgotPasswordBody, rawBody)
  if (!parsedBody.ok) return NextResponse.json({ message: GENERIC_RESET_MESSAGE }, { headers: NO_STORE })
  // Issuance (lookup, token, SMTP) runs after the response so an
  // address with an account answers no slower than one without.
  const result = await forgotPasswordDoor(parsedBody.data.email ?? '', loginRequestIp(req), (task) => after(task))
  return NextResponse.json(result, { headers: NO_STORE })
}
