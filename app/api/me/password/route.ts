import { NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { passwordError } from '@/lib/passwords'
import { APP_REFRESH_PURPOSE } from '@/lib/app-auth-core'

export const dynamic = 'force-dynamic'

/** Change the password on an email/password account. */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const b = await req.json().catch(() => ({}))
  const current = String(b.current ?? '')
  const next = String(b.next ?? '')
  if (typeof b.confirm === 'string' && b.confirm !== next) return NextResponse.json({ error: 'New passwords don’t match' }, { status: 400 })
  const weak = passwordError(next)
  if (weak) return NextResponse.json({ error: weak }, { status: 400 })
  const user = await prisma.user.findUnique({ where: { id: me.id }, select: { password: true } })
  if (!user?.password) return NextResponse.json({ error: 'This account signs in with Google, so there is no password to change' }, { status: 400 })
  const ok = await bcrypt.compare(current, user.password)
  if (!ok) return NextResponse.json({ error: 'Current password doesn’t match' }, { status: 400 })
  // The password update and the native-app refresh burn land in ONE
  // transaction: the sessionVersion bump kills app access tokens on
  // their next call, and the app REFRESH tokens (lib/app-auth) are
  // deleted in the same write — deleted, not marked used, because
  // usedAt means "consumed by a rotation" and nothing else, so a
  // burned token presented later reads as unknown, never as reuse.
  await prisma.$transaction([
    prisma.user.update({ where: { id: me.id }, data: { password: await bcrypt.hash(next, 10), sessionVersion: { increment: 1 } } }),
    prisma.authToken.deleteMany({
      where: { userId: me.id, purpose: APP_REFRESH_PURPOSE, usedAt: null },
    }),
  ])
  const { sendPasswordChanged } = await import('@/lib/customer-mail')
  await sendPasswordChanged(me.email).catch((err) => console.error('[account] password-changed mail', err instanceof Error ? err.message : err))
  return NextResponse.json({ ok: true })
}
