import { NextRequest } from 'next/server'
import { prisma } from '@/lib/prisma'
import { verify } from '@/lib/newsletter/links'
import { emailActivityAllowed } from '@/lib/email-activity'

export const dynamic = 'force-dynamic'
const GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')

/** Open pixel. Opens are approximate (image blocking, Apple Mail Privacy Protection), so clicks drive decisions. */
export async function GET(req: NextRequest) {
  const s = req.nextUrl.searchParams.get('s') ?? ''
  if (s && verify(req.nextUrl.searchParams.get('k'), s, 'open')) {
    const send = await prisma.newsletterSend.findUnique({ where: { id: s }, select: { userId: true } }).catch(() => null)
    const user = send ? await prisma.user.findUnique({ where: { id: send.userId }, select: { emailActivityPersonalisation: true, birthYear: true } }).catch(() => null) : null
    // A stored true is inoperative while the account is child-grade
    // (Children's Code P0 §1.5, red review H2): no open is stamped.
    if (user && emailActivityAllowed(user.emailActivityPersonalisation, user.birthYear)) {
      await prisma.newsletterSend.updateMany({ where: { id: s, openedAt: null }, data: { openedAt: new Date() } }).catch(() => {})
    }
  }
  return new Response(new Uint8Array(GIF), { headers: { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store, max-age=0' } })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
