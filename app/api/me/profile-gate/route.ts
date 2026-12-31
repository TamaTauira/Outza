import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'

export const dynamic = 'force-dynamic'

/**
 * The signed-in person's post-join profile step ("Make it yours")
 * dismissal (Ruthless Audit v4, C2). Stored on the account
 * (User.profileGateDismissedAt) so one "Skip for now" is honoured on
 * every device, browser and session — the v3 design kept the skip in
 * sessionStorage only, so the card returned on the next visit. The
 * user id only ever comes from the session — a request can never read
 * or write another account's dismissal.
 *
 * Completing the step needs no write here: it PATCHes a birth year to
 * /api/me, and the step's need is derived from the account having
 * none, so a completed step never shows again either.
 *
 * Fail-safe before the additive SQL
 * (prisma/sql/20261204_user_profile_gate_dismissed.sql) is applied:
 * every store access is caught, GET answers dismissed:false and POST
 * answers 200 { ok: true, persisted: false }, so the card behaves
 * exactly as the verify-email banner did before its column landed
 * (device-local dismissal only) and this route can never 500 over a
 * not-yet-live column.
 */
export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  let dismissed = false
  try {
    const user = await prisma.user.findUnique({
      where: { id: me.id },
      select: { profileGateDismissedAt: true },
    })
    dismissed = !!user?.profileGateDismissedAt
  } catch (err) {
    console.error('[profile-gate] dismissal read failed', err instanceof Error ? err.message : err)
  }
  return NextResponse.json({ dismissed }, { headers: { 'cache-control': 'no-store' } })
}

export async function POST() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  try {
    await prisma.user.update({
      where: { id: me.id },
      data: { profileGateDismissedAt: new Date() },
      select: { id: true },
    })
    return NextResponse.json({ ok: true, persisted: true }, { headers: { 'cache-control': 'no-store' } })
  } catch (err) {
    console.error('[profile-gate] dismissal write failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: true, persisted: false }, { headers: { 'cache-control': 'no-store' } })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
