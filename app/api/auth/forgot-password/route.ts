import { NextResponse } from 'next/server'
import { requestPasswordReset } from '@/lib/account-flow'
import { GENERIC_RESET_MESSAGE } from '@/lib/account-trust'
import { forgotEmailKey, forgotIpKey, loginRequestIp, takeAuthAttempt, FORGOT_EMAIL_LIMIT_PER_HOUR, FORGOT_IP_LIMIT_PER_HOUR } from '@/lib/login-rate-limit'
import { forgotPasswordBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

/** Always the same response, whether or not the email has an account. */
export async function POST(req: Request) {
  const rawBody = await req.json().catch(() => ({}))
  const parsedBody = parseSchema(forgotPasswordBody, rawBody)
  // Schema failure gets the same generic body as every other answer from
  // this door (no account-existence oracle); only the status differs.
  if (!parsedBody.ok) return NextResponse.json({ message: GENERIC_RESET_MESSAGE }, { status: 400 })
  const email = parsedBody.data.email ?? ''
  // RT-C29 family: cap reset requests per IP and per email (issuance
  // itself stays capped per account inside lib/account-flow). A capped
  // request gets the same generic response as any other — the cap must
  // never become an account-existence oracle — but no link is issued,
  // and the trip is logged.
  const ip = loginRequestIp(req)
  let capped = false
  if (ip) {
    const attempt = await takeAuthAttempt(forgotIpKey(ip), FORGOT_IP_LIMIT_PER_HOUR)
    if (!attempt.allowed) capped = true
  }
  const normalised = email.trim().toLowerCase()
  if (!capped && normalised.includes('@')) {
    const attempt = await takeAuthAttempt(forgotEmailKey(normalised), FORGOT_EMAIL_LIMIT_PER_HOUR)
    if (!attempt.allowed) capped = true
  }
  if (capped) {
    console.warn('[forgot-password-throttled]', JSON.stringify({ at: new Date().toISOString() }))
    return NextResponse.json({ message: GENERIC_RESET_MESSAGE })
  }
  try {
    const result = await requestPasswordReset(email)
    return NextResponse.json(result)
  } catch (err) {
    console.error('[account] forgot-password', err instanceof Error ? err.message : err)
    return NextResponse.json({ message: GENERIC_RESET_MESSAGE })
  }
}
