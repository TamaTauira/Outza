import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { savedEventTomorrow } from '@/lib/reminder-due'

export const dynamic = 'force-dynamic'

/**
 * The signed-in person's confirm-email banner dismissal (FB2 / H6).
 * Stored on the account (User.emailBannerDismissedAt) so one dismissal is
 * honoured on every device and browser, not just the one it was tapped on.
 * The user id only ever comes from the session — a request can never read
 * or write another account's dismissal.
 *
 * Fail-safe before the additive SQL (prisma/sql/20261203_user_email_banner_dismissed.sql)
 * is applied: every store access is caught, GET answers dismissed:false and
 * POST answers 200 { ok: true, persisted: false }, so the banner behaves
 * exactly as it did before this route existed (device-local dismissal only)
 * and this route can never 500 over a not-yet-live column.
 *
 * GET also reports reminderDue (P6): whether a saved event starts
 * tomorrow, so its day-before reminder falls due and cannot be sent
 * while the address is unconfirmed — the one fact that brings the
 * banner back onto home for a day. It is computed the same fail-safe
 * way: any failure answers reminderDue:false, never a 500.
 */
export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  let dismissed = false
  try {
    const user = await prisma.user.findUnique({
      where: { id: me.id },
      select: { emailBannerDismissedAt: true },
    })
    dismissed = !!user?.emailBannerDismissedAt
  } catch (err) {
    console.error('[verify-banner] dismissal read failed', err instanceof Error ? err.message : err)
  }
  let reminderDue = false
  try {
    reminderDue = await savedEventTomorrow(me.id)
  } catch (err) {
    console.error('[verify-banner] reminder-due read failed', err instanceof Error ? err.message : err)
  }
  return NextResponse.json({ dismissed, reminderDue }, { headers: { 'cache-control': 'no-store' } })
}

export async function POST() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  try {
    await prisma.user.update({
      where: { id: me.id },
      data: { emailBannerDismissedAt: new Date() },
      select: { id: true },
    })
    return NextResponse.json({ ok: true, persisted: true }, { headers: { 'cache-control': 'no-store' } })
  } catch (err) {
    console.error('[verify-banner] dismissal write failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ ok: true, persisted: false }, { headers: { 'cache-control': 'no-store' } })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
