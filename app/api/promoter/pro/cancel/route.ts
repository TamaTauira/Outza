import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized, forbidden, isPromoter } from '@/lib/session'
import { ageDeclarationGate } from '@/lib/account-flow'

export const dynamic = 'force-dynamic'

/** Ends Promoter Pro now. Days already used are not automatically refunded. */
export async function POST() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (!isPromoter(me.role)) return forbidden()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const now = new Date()
  await prisma.$transaction([
    prisma.user.update({ where: { id: me.id }, data: { proUntil: now } }),
    prisma.proPass.updateMany({ where: { userId: me.id, status: 'ACTIVE' }, data: { status: 'CANCELLED', endsAt: now } }),
  ])
  return NextResponse.json({ ok: true, refunded: false })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
