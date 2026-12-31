import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { checkLoginThrottle, clearLoginFailures, logLoginThrottled, loginRequestIp, recordLoginFailure } from '@/lib/login-rate-limit'
import { comparePasswordOrDummy } from '@/lib/credential-timing'
import { LOGIN_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

// Credential check endpoint; the browser session itself is created via signIn('credentials').
// Both doors share the failure throttle in lib/login-rate-limit (RT-C29):
// past the bound this door answers 429 without running the compare, and
// authorize() refuses the same attempts as ordinary failed sign-ins.
export async function POST(req: Request) {
  // Bounded read: an oversized or malformed body falls through as
  // an empty body, so the refusal below is exactly the one a
  // malformed body always got — no new shape, no unbounded buffer.
  const capped = await readJsonBodyCapped(req, LOGIN_BODY_MAX_BYTES)
  const body = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as Record<string, unknown>
  const email = String(body.email ?? '').trim().toLowerCase()
  const password = String(body.password ?? '')
  const ip = loginRequestIp(req)
  // Empty credentials are refused before any throttle or compare: no
  // account can match them, so there is nothing to enumerate, and an
  // unbounded dummy bcrypt compare on {} would be a CPU amplifier.
  if (!email || !password) {
    return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 })
  }
  if (email) {
    const throttle = await checkLoginThrottle(email, ip)
    if (throttle.throttled) {
      logLoginThrottled(throttle)
      return NextResponse.json(
        { error: 'Too many failed sign-in attempts. Try again in a little while.' },
        { status: 429, headers: { 'Retry-After': String(throttle.retryAfterSec) } },
      )
    }
  }
  const user = email ? await prisma.user.findUnique({ where: { email } }) : null
  // F-15: dummy-hash compare on the no-user / no-password paths, so
  // refusal timing does not enumerate accounts.
  if (!(await comparePasswordOrDummy(password, user?.password))) {
    if (email) await recordLoginFailure(email, ip)
    return NextResponse.json({ error: 'Invalid email or password' }, { status: 401 })
  }
  await clearLoginFailures(email)
  return NextResponse.json({ ok: true, user: { id: user.id, email: user.email, role: user.role } })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
