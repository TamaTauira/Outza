import { NextResponse } from 'next/server'
import { getSessionUser, unauthorized } from '@/lib/session'
import { GOOGLE_LINK_COOKIE, cookieClearOptions } from '@/lib/google-link'

export const dynamic = 'force-dynamic'

/**
 * Burns the Connect-Google intent cookie. The settings page calls this
 * when it lands back from a connect attempt (?google=…), so a consumed
 * intent cannot replay against a later sign-in. The signIn callback
 * also clears the cookie when it consumes an intent; this endpoint is
 * the belt to that braces, for landings the callback did not mediate.
 */
export async function POST() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const res = NextResponse.json({ ok: true })
  res.cookies.set(GOOGLE_LINK_COOKIE, '', cookieClearOptions(GOOGLE_LINK_COOKIE, process.env.NODE_ENV === 'production'))
  return res
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
