import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { siteUrl } from '@/lib/email'
import { exploreUrl, utm, verify } from '@/lib/newsletter/links'
import { stripTrackingParams } from '@/lib/listing-link'
import { emailActivityAllowed } from '@/lib/email-activity'

export const dynamic = 'force-dynamic'

/** Newsletter click redirect: logs the click (real sends only) and forwards with UTM tags. */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const s = sp.get('s') ?? '', p = sp.get('p') ?? '', t = sp.get('t') ?? '', e = sp.get('e') ?? ''
  if (!verify(sp.get('k'), s, p, t, e)) return NextResponse.redirect(siteUrl())

  const send = s && s !== 'preview' ? await prisma.newsletterSend.findUnique({ where: { id: s }, select: { id: true, userId: true, city: true, edition: true, sentAt: true } }).catch(() => null) : null
  const ev = e ? await prisma.event.findUnique({ where: { id: e }, select: { id: true, category: true, ticketUrl: true } }).catch(() => null) : null
  const ctx = { sendId: s, edition: send?.edition ?? 'weekly', issueDate: (send?.sentAt ?? new Date()).toISOString().slice(0, 10), city: send?.city ?? 'Sydney' }

  let dest = siteUrl()
  if (t === 'explore') dest = exploreUrl(ctx.city)
  else if (t === 'prefs') dest = `${siteUrl()}/account`
  else if (ev && t === 'ticket' && ev.ticketUrl && /^https?:\/\//.test(ev.ticketUrl)) dest = stripTrackingParams(ev.ticketUrl) ?? ev.ticketUrl
  else if (ev) dest = `${siteUrl()}/events/${ev.id}`
  if (t !== 'prefs') dest = utm(dest, ctx, p)

  if (send && t !== 'unsubscribe') {
    const person = await prisma.user.findUnique({ where: { id: send.userId }, select: { emailActivityPersonalisation: true, birthYear: true } }).catch(() => null)
    // The stored flag alone is never enough: while the account is
    // child-grade the flag is inoperative (Children's Code P0 §1.5,
    // red review H2), so no click is recorded for it.
    if (person && emailActivityAllowed(person.emailActivityPersonalisation, person.birthYear)) {
      await prisma.newsletterClick.create({ data: { sendId: send.id, eventId: ev?.id ?? null, placement: p, target: t, category: ev?.category ?? null } }).catch(() => {})
    }
  }
  if (send && t === 'unsubscribe') {
    await prisma.newsletterClick.create({ data: { sendId: send.id, eventId: ev?.id ?? null, placement: p, target: t, category: ev?.category ?? null } }).catch(() => {})
  }
  if (send) {
    if (ev && t === 'ticket') {
      await prisma.event.update({ where: { id: ev.id }, data: { ticketClicks: { increment: 1 } } }).catch(() => {})
      const { bumpEngagement } = await import('@/lib/engagement-store')
      await bumpEngagement(ev.id, 'TICKET')
      const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
      await recordProductMetrics([{ name: METRIC.ticket, subjectId: ev.id, subjectKind: 'event' }])
    }
  }
  return NextResponse.redirect(dest, 302)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
