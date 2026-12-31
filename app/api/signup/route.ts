import { NextResponse, after } from 'next/server'
import { registerAccount } from '@/lib/account-signup'
import { sendVerification } from '@/lib/account-flow'
import { loginRequestIp } from '@/lib/login-rate-limit'
import { REGISTER_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

/**
 * Web sign-up. The registration rules live in lib/account-signup,
 * shared with the native-app register door so the two cannot drift;
 * this route keeps the web response shape and schedules the
 * verification email after the response (mail never holds sign-up).
 */
export async function POST(req: Request) {
  try {
    // Bounded read: an oversized body is refused before it is fully
    // buffered or parsed (lib/request-body).
    const body = await readJsonBodyCapped(req, REGISTER_BODY_MAX_BYTES)
    if (!body.ok) {
      return NextResponse.json(
        { error: body.tooLarge ? 'That request is too large.' : 'Invalid request' },
        { status: body.tooLarge ? 413 : 400 },
      )
    }
    const result = await registerAccount(body.value, {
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

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
