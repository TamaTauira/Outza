import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { readUnsubscribeFields, verifyUnsubscribe } from '@/lib/newsletter/links'

export const dynamic = 'force-dynamic'

/** Turns off the weekly promoter recap. Does not touch the newsletter. */
export async function POST(req: Request) {
  const body = await readUnsubscribeFields(req)
  const userId = body.u
  const key = body.k
  if (!userId || !verifyUnsubscribe(key, userId, 'report-unsub', body.iat, body.exp)) {
    return NextResponse.json({ error: 'This unsubscribe link is invalid or has expired. You can turn the weekly recap off in the promoter dashboard.' }, { status: 400 })
  }
  await prisma.user.update({ where: { id: userId }, data: { weeklyReport: false } }).catch(() => null)
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
