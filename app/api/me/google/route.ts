import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { GOOGLE_LINK_COOKIE, GOOGLE_LINK_RETURNS, GOOGLE_LINK_TTL_MS, cookieClearOptions, googleLinkIntent, type GoogleLinkReturn } from '@/lib/google-link'
import { GOOGLE_LINK_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

/**
 * The Google connection on the signed-in account.
 *
 * GET reports whether a Google identity is linked and whether it may be
 * disconnected. POST mints the signed connect intent (see
 * lib/google-link) and sets it as a cookie; the settings page then
 * starts the Google flow, and Auth.js links the identity to this
 * account — never to a same-email stranger, because the dangerous
 * email-match linking is off. DELETE removes the link, unless Google
 * is the account's only way in.
 */

async function googleState(userId: string) {
  const [link, user] = await Promise.all([
    prisma.account.findFirst({ where: { userId, provider: 'google' }, select: { id: true } }),
    prisma.user.findUnique({ where: { id: userId }, select: { password: true } }),
  ])
  const connected = !!link
  return { connected, canDisconnect: connected && !!user?.password }
}

export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const state = await googleState(me.id)
  return NextResponse.json(state, { headers: { 'cache-control': 'no-store' } })
}

export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  // Bounded read, honest refusal: an oversized or malformed body
  // must not mint an intent on a defaulted returnTo and report
  // success — the caller asked for one settings surface and would
  // land on another, or on no refusal at all. Only a genuinely
  // empty body keeps the /account default.
  const capped = await readJsonBodyCapped(req, GOOGLE_LINK_BODY_MAX_BYTES)
  if (!capped.ok && !capped.empty) {
    return NextResponse.json(
      { error: capped.tooLarge ? 'That request is too large.' : 'Invalid request.' },
      { status: capped.tooLarge ? 413 : 400 },
    )
  }
  // A parsed scalar/array/null is a presented body that names no
  // returnTo — refuse it like a malformed one instead of minting
  // on the default. Only a genuinely empty body keeps the default.
  if (capped.ok && (!capped.value || typeof capped.value !== 'object' || Array.isArray(capped.value))) {
    return NextResponse.json({ error: 'Invalid request.' }, { status: 400 })
  }
  const b = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as { returnTo?: unknown }
  const returnTo: GoogleLinkReturn = GOOGLE_LINK_RETURNS.includes(b.returnTo as GoogleLinkReturn) ? (b.returnTo as GoogleLinkReturn) : '/account'
  const res = NextResponse.json({ ok: true })
  res.cookies.set(GOOGLE_LINK_COOKIE, googleLinkIntent(me.id, returnTo), {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.floor(GOOGLE_LINK_TTL_MS / 1000),
    secure: process.env.NODE_ENV === 'production',
  })
  return res
}

export async function DELETE() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const state = await googleState(me.id)
  if (!state.connected) return NextResponse.json({ error: 'Google is not connected to this account.' }, { status: 400 })
  if (!state.canDisconnect) {
    return NextResponse.json(
      { error: 'Google is the only way this account signs in, so it can’t be disconnected.' },
      { status: 400 },
    )
  }
  await prisma.account.deleteMany({ where: { userId: me.id, provider: 'google' } })
  // Burn any live connect intent too: a leftover intent must never
  // silently re-link the identity the person just disconnected.
  const res = NextResponse.json({ ok: true })
  res.cookies.set(GOOGLE_LINK_COOKIE, '', cookieClearOptions(GOOGLE_LINK_COOKIE, process.env.NODE_ENV === 'production'))
  return res
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST, DELETE', 'cache-control': 'no-store' } })
}
