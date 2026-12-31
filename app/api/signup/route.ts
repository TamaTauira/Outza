import { NextResponse, after } from 'next/server'
import { registerAccount } from '@/lib/account-signup'
import { sendVerification } from '@/lib/account-flow'
import { loginRequestIp } from '@/lib/login-rate-limit'

export const dynamic = 'force-dynamic'

/**
 * Web sign-up. The registration rules live in lib/account-signup,
 * shared with the native-app register door so the two cannot drift;
 * this route keeps the web response shape and schedules the
 * verification email after the response (mail never holds sign-up).
 */
export async function POST(req: Request) {
  try {
    const rawBody = await req.json().catch(() => ({}))
    const result = await registerAccount(rawBody, {
      ip: loginRequestIp(req),
      country: req.headers.get('x-vercel-ip-country'),
    })
    if (!result.ok) {
      return NextResponse.json(
        { error: result.error },
        {
          status: result.status,
          headers: result.retryAfterSec ? { 'Retry-After': String(result.retryAfterSec) } : undefined,
        },
      )
    }
    const { user, verificationSent } = result
    if (verificationSent) {
      after(async () => {
        await sendVerification(user.id, user.email).catch((err) => {
          console.error('[account] verification mail failed', err instanceof Error ? err.message : err)
        })
      })
    }
    return NextResponse.json({
      ok: true,
      user: { id: user.id, email: user.email, role: user.role },
      verificationSent,
    })
  } catch (e) {
    console.error('signup error', e)
    return NextResponse.json({ error: 'Could not create account' }, { status: 500 })
  }
}
