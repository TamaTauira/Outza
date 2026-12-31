import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized, forbidden } from '@/lib/session'
import { recurrenceLabel } from '@/lib/local-shared'
import { adminLocalBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

async function admin() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  if (me.role !== 'ADMIN') return forbidden()
  return null
}

export async function GET() {
  const err = await admin()
  if (err) return err
  const [pending, recent, counts] = await Promise.all([
    prisma.localListing.findMany({ where: { status: 'PENDING', expiresAt: { gte: new Date() } }, orderBy: { createdAt: 'asc' }, take: 200 }),
    prisma.localListing.findMany({ where: { status: 'APPROVED', expiresAt: { gte: new Date() } }, orderBy: { createdAt: 'desc' }, take: 50 }),
    prisma.localListing.groupBy({ by: ['status'], _count: true }),
  ])
  const shape = (l: (typeof pending)[number]) => ({ ...l, ipHash: undefined, schedule: recurrenceLabel(l) })
  return NextResponse.json({ pending: pending.map(shape), recent: recent.map(shape), counts })
}

/** body: { id, action: 'APPROVE'|'REJECT'|'REMOVE', note? } */
export async function PATCH(req: Request) {
  const err = await admin()
  if (err) return err
  const parsed = parseSchema(adminLocalBody, await req.json().catch(() => ({})))
  if (!parsed.ok) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const b = parsed.data
  const map: Record<string, string> = { APPROVE: 'APPROVED', REJECT: 'REJECTED', REMOVE: 'REMOVED' }
  if (typeof b.id !== 'string' || !b.action || !map[b.action]) return NextResponse.json({ error: 'Bad request' }, { status: 400 })
  const data: { status: string; reportCount?: number; flags?: string[]; reviewNote?: string } = { status: map[b.action] }
  if (b.action === 'APPROVE') {
    // Approving is the resolution step for a held listing's reports: close them out
    // and clear the REPORTED flag, so the listing restarts with the clean slate the
    // reportCount reset always promised — otherwise the still-open reports would
    // re-hold it on the very next report.
    data.reportCount = 0
    const l = await prisma.localListing.findUnique({ where: { id: b.id }, select: { flags: true } })
    if (l) data.flags = l.flags.filter((f) => f !== 'REPORTED')
    await prisma.localListingReport.updateMany({ where: { listingId: b.id, status: 'OPEN' }, data: { status: 'RESOLVED', resolvedAt: new Date() } })
  }
  if (typeof b.note === 'string' && b.note.trim()) data.reviewNote = b.note.trim().slice(0, 300)
  await prisma.localListing.update({ where: { id: b.id }, data })
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, PATCH', 'cache-control': 'no-store' } })
}
