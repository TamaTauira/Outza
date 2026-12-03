import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { VERIFY_BANNER_EVENT_ID, VERIFY_BANNER_KIND } from '@/lib/verify-banner'

export const dynamic = 'force-dynamic'

/**
 * The signed-in person's confirm-email banner dismissal (FB2 / H6).
 * Stored as a WatchNotice marker on the person's own account (the
 * REMINDER-ARM marker pattern) so one dismissal is honoured on every
 * device and browser, not just the one it was tapped on. The user id
 * only ever comes from the session — a request can never read or write
 * another account's dismissal.
 */
export async function GET() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const row = await prisma.watchNotice
    .findFirst({
      where: { userId: me.id, kind: VERIFY_BANNER_KIND, eventId: VERIFY_BANNER_EVENT_ID },
      select: { id: true },
    })
    .catch((err) => {
      // A missing marker store must never break the banner: the person
      // simply sees it, exactly as before this route existed.
      console.error('[verify-banner] dismissal read failed', err instanceof Error ? err.message : err)
      return null
    })
  return NextResponse.json({ dismissed: !!row }, { headers: { 'cache-control': 'no-store' } })
}

export async function POST() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  await prisma.watchNotice.createMany({
    data: [{ userId: me.id, kind: VERIFY_BANNER_KIND, eventId: VERIFY_BANNER_EVENT_ID }],
    skipDuplicates: true,
  })
  return NextResponse.json({ dismissed: true }, { headers: { 'cache-control': 'no-store' } })
}
