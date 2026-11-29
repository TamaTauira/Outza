import { NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { passwordError } from '@/lib/passwords'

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
  await prisma.user.update({ where: { id: me.id }, data: { password: await bcrypt.hash(next, 10), sessionVersion: { increment: 1 } } })
  const { sendPasswordChanged } = await import('@/lib/customer-mail')
  await sendPasswordChanged(me.email).catch((err) => console.error('[account] password-changed mail', err instanceof Error ? err.message : err))
  return NextResponse.json({ ok: true })
}
