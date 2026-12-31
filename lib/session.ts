import 'server-only'
import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { prisma } from '@/lib/db'

export async function getSessionUser() {
  const session = await auth()
  const u = session?.user
  if (!u?.id) return null
  return { id: u.id, role: u.role ?? 'CONSUMER', email: u.email ?? '', name: u.name ?? '', verified: !!u.verified }
}

export const unauthorized = () => NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401, headers: { 'cache-control': 'no-store' } })
export const forbidden = () => NextResponse.json({ error: 'Not allowed' }, { status: 403, headers: { 'cache-control': 'no-store' } })

export const isPromoter = (role?: string) => role === 'PROMOTER' || role === 'ADMIN'

export type SessionUser = NonNullable<Awaited<ReturnType<typeof getSessionUser>>>

/** Fresh role read for the admin guard. Injectable so tests can stand
 *  in for the user row; the default reads it from the database. */
export type AdminRoleLookup = (userId: string) => Promise<string | null>

async function freshRoleFromDb(userId: string): Promise<string | null> {
  const row = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } })
  return row?.role ?? null
}

/**
 * Admin-surface guard (F-15 partial). Shared-secret credentials
 * (CRON_SECRET and friends) never authorize an admin API — the Phase 2
 * secret split (F-01) removed the cron-secret branch from
 * /api/admin/images, whose passes are triggered by the cron routes
 * directly.
 *
 * The session only proves WHO is asking. Whether they are an admin is
 * read fresh from the user row on every call: the session JWT's role
 * claim can lag a demotion by the session revalidation window, so a
 * session role alone is no longer sufficient for an admin API. The
 * database row is the authority in both directions (a promotion also
 * lands immediately), and the guard fails closed — a missing user row
 * or a failed role read is a refusal, never a pass. The session
 * getter and the role lookup are injectable so tests can stand in for
 * a signed-in user and their row.
 */
export async function requireAdmin(
  getUser: () => Promise<SessionUser | null> = getSessionUser,
  lookupRole: AdminRoleLookup = freshRoleFromDb,
): Promise<NextResponse | null> {
  const me = await getUser().catch(() => null)
  if (!me) return unauthorized()
  let freshRole: string | null
  try {
    freshRole = await lookupRole(me.id)
  } catch (err) {
    console.error('[session] admin role check failed; refusing', err instanceof Error ? err.message : err)
    return forbidden()
  }
  if (freshRole !== 'ADMIN') return forbidden()
  return null
}
