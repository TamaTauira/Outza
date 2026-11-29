import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'

export const dynamic = 'force-dynamic'

/** Owner (or admin) takes their listing down early. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const l = await prisma.localListing.findUnique({ where: { id }, select: { userId: true } })
  if (!l || (l.userId !== me.id && me.role !== 'ADMIN')) return NextResponse.json({ error: 'Listing not found' }, { status: 404 })
  await prisma.localListing.update({ where: { id }, data: { status: 'REMOVED' } })
  return NextResponse.json({ ok: true })
}
