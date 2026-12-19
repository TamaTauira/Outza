import 'server-only'
import { NextResponse } from 'next/server'
import { auth } from '@/auth'

export async function getSessionUser() {
  const session = await auth()
  const u = session?.user
  if (!u?.id) return null
  return { id: u.id, role: u.role ?? 'CONSUMER', email: u.email ?? '', name: u.name ?? '', verified: !!u.verified }
}

export const unauthorized = () => NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401 })
export const forbidden = () => NextResponse.json({ error: 'Not allowed' }, { status: 403 })

export const isPromoter = (role?: string) => role === 'PROMOTER' || role === 'ADMIN'

export type SessionUser = NonNullable<Awaited<ReturnType<typeof getSessionUser>>>

/**
 * Admin-surface guard: an ADMIN session is the only way in. Shared-secret
 * credentials (CRON_SECRET and friends) never authorize an admin API — the
 * Phase 2 secret split (F-01) removed the cron-secret branch from
 * /api/admin/images, whose passes are triggered by the cron routes directly.
 * The session getter is injectable so tests can stand in for a signed-in user.
 */
export async function requireAdmin(
  getUser: () => Promise<SessionUser | null> = getSessionUser,
): Promise<NextResponse | null> {
  const me = await getUser().catch(() => null)
  if (!me) return unauthorized()
  if (me.role !== 'ADMIN') return forbidden()
  return null
}
