import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { readResendNotice, resendEventId, verifyResendWebhook } from '@/lib/resend-webhook'
import { ageState } from '@/lib/profile-shared'

export const dynamic = 'force-dynamic'

/**
 * Resend open and click webhooks. They update the same edition rows the
 * tracking image and link redirects already use, so a retry cannot double-count
 * an open, and a click still counts as one person per edition.
 */
export async function POST(req: Request) {
  const secret = process.env.RESEND_WEBHOOK_SECRET?.trim() ?? ''
  if (!secret) return NextResponse.json({ error: 'Resend webhook is not configured' }, { status: 503 })
  const body = await req.text()
  const id = resendEventId(req.headers.get('svix-id'))
  const ok = verifyResendWebhook(body, {
    id,
    timestamp: req.headers.get('svix-timestamp'),
    signature: req.headers.get('svix-signature'),
  }, secret)
  if (!ok || !id) return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })

  try {
    await prisma.emailWebhookEvent.create({ data: { id } })
  } catch (err) {
    if ((err as { code?: string }).code === 'P2002') return NextResponse.json({ ok: true })
    console.error('[resend] webhook', (err as Error).message)
    return NextResponse.json({ error: 'Not stored' }, { status: 500 })
  }

  let payload: unknown
  try { payload = JSON.parse(body) } catch { return NextResponse.json({ ok: true }) }
  const notice = readResendNotice(payload)
  if (!notice) return NextResponse.json({ ok: true })
  if (notice.kind === 'bounce' || notice.kind === 'complaint') {
    if (notice.email) {
      try {
        await prisma.emailSuppression.upsert({
          where: { email: notice.email },
          create: { email: notice.email, kind: notice.kind },
          update: { kind: notice.kind },
        })
      } catch (err) {
        console.error('[resend] suppression', (err as Error).message)
        await prisma.emailWebhookEvent.delete({ where: { id } }).catch(() => {})
        return NextResponse.json({ error: 'Not stored' }, { status: 500 })
      }
    }
    return NextResponse.json({ ok: true })
  }
  if (notice.kind !== 'open' && notice.kind !== 'click') return NextResponse.json({ ok: true })
  if (!notice.sendId && !notice.emailId) return NextResponse.json({ ok: true })

  // A FAILED send lookup must not be swallowed as "no such send": the
  // dedupe row above is already written, so answering 200 here would
  // lose the event permanently. Release the dedupe row and answer 500
  // so Resend retries — the same pattern as the suppression path and
  // the owner lookup below. A genuinely missing send still answers 200.
  let send: { id: string; userId: string } | null
  try {
    send = await prisma.newsletterSend.findFirst({
      where: {
        status: 'SENT',
        OR: [
          ...(notice.sendId ? [{ id: notice.sendId }] : []),
          ...(notice.emailId ? [{ resendId: notice.emailId }] : []),
        ],
      },
      select: { id: true, userId: true },
    })
  } catch (err) {
    console.error('[resend] webhook send lookup', (err as Error).message)
    await prisma.emailWebhookEvent.delete({ where: { id } }).catch(() => {})
    return NextResponse.json({ error: 'Not stored' }, { status: 500 })
  }
  if (!send) return NextResponse.json({ ok: true })

  // Children's Code P1 (collection-time stop): opens and clicks are
  // email-activity profiling inputs. The first-party pixel and redirect
  // routes already refuse to record them for a child-grade account; this
  // webhook recorded them for everyone. A child-grade person's (under 18,
  // or age never ascertained) opens and clicks are not recorded here
  // either — the gate reads the stored birth year fresh and fails closed.
  // Bounce/complaint suppression above is deliverability hygiene, not
  // profiling, and is not gated. Adult handling is unchanged: a missing
  // owner row simply has nothing to record against, while a FAILED
  // lookup releases the dedupe row and answers 500 so Resend retries —
  // the dedupe row is already written by then, so swallowing the failure
  // would lose an adult's open/click permanently (the suppression path
  // above uses the same release-and-500 pattern).
  let owner: { birthYear: number | null } | null
  try {
    owner = await prisma.user.findUnique({ where: { id: send.userId }, select: { birthYear: true } })
  } catch (err) {
    console.error('[resend] webhook owner lookup', (err as Error).message)
    await prisma.emailWebhookEvent.delete({ where: { id } }).catch(() => {})
    return NextResponse.json({ error: 'Not stored' }, { status: 500 })
  }
  if (!owner || ageState(owner.birthYear) !== 'adult') return NextResponse.json({ ok: true })

  if (notice.kind === 'open') {
    await prisma.newsletterSend.updateMany({
      where: { id: send.id, openedAt: null },
      data: { openedAt: new Date() },
    }).catch(() => {})
  } else {
    await prisma.newsletterClick.create({
      data: { sendId: send.id, placement: 'resend', target: 'detail' },
    }).catch(() => {})
  }
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
