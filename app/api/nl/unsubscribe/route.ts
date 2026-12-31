import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { readUnsubscribeFields, verifyUnsubscribe } from '@/lib/newsletter/links'

export const dynamic = 'force-dynamic'

/** One-click unsubscribe. Accepts JSON from the page and an RFC 8058 form POST. */
export async function POST(req: Request) {
  const b = await readUnsubscribeFields(req)
  const u = b.u
  if (!u || !verifyUnsubscribe(b.k, u, 'unsub', b.iat, b.exp)) return NextResponse.json({ error: 'This unsubscribe link is invalid or has expired. You can turn emails off in your account settings.' }, { status: 400 })
  const user = await prisma.user.findUnique({ where: { id: u }, select: { id: true } })
  if (!user) return NextResponse.json({ error: 'Subscriber not found' }, { status: 404 })
  await prisma.user.update({ where: { id: u }, data: { emailOptIn: false } })
  if (typeof b.s === 'string' && b.s) {
    const send = await prisma.newsletterSend.findFirst({ where: { id: b.s, userId: u }, select: { id: true } })
    if (send) await prisma.newsletterClick.create({ data: { sendId: send.id, placement: 'footer', target: 'unsubscribe' } }).catch(() => {})
  }
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
