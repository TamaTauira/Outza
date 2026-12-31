import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser } from '@/lib/session'
import { REPORT_REASONS, reportReasonLabel } from '@/lib/trust-shared'
import { queueTrustItem } from '@/lib/ops/queue'
import { noteCommunityReport } from '@/lib/community'
import { bumpCounter } from '@/lib/data-health'
import { checkReportRateLimit, claimGuestReportAck, clientIpFromHeaders, reportLimitMessage } from '@/lib/report-rate-limit'
import { normaliseEmailIdentity } from '@/lib/email-normalise'
import { sendReportThanks } from '@/lib/customer-mail'
import { parseSchema, reportBody } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

/** body: { reason, details?, email? } — anyone can report incorrect details. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const rawBody = await req.json().catch(() => ({}))
    const parsedBody = parseSchema(reportBody, rawBody)
    if (!parsedBody.ok) return NextResponse.json({ error: 'Please choose what is wrong.' }, { status: 400 })
    const b = parsedBody.data
    const reason = REPORT_REASONS.some((r) => r.key === b.reason) ? String(b.reason) : null
    if (!reason) return NextResponse.json({ error: 'Please choose what is wrong.' }, { status: 400 })
    const details = String(b.details ?? '').trim().slice(0, 2000) || null
    if (reason === 'OTHER' && !details) return NextResponse.json({ error: 'Please tell us what is wrong.' }, { status: 400 })
    const email = String(b.email ?? '').trim().slice(0, 200)
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return NextResponse.json({ error: 'That email address doesn’t look right' }, { status: 400 })

    const ev = await prisma.event.findUnique({ where: { id }, select: { id: true, title: true, city: true } })
    if (!ev) return NextResponse.json({ error: 'We couldn’t find that event.' }, { status: 404 })
    const me = await getSessionUser().catch(() => null)

    // Light abuse guard: one open report per reason per event from the same signed-in user or email.
    if (me?.id) {
      const dupe = await prisma.eventReport.findFirst({ where: { eventId: ev.id, reason, status: 'OPEN', userId: me.id }, select: { id: true } })
      if (dupe) return NextResponse.json({ ok: true, duplicate: true })
    } else if (email) {
      // Guest dedupe on normalised inbox identity: plus-tag / Gmail
      // dot variants of one inbox are the same reporter.
      const identity = normaliseEmailIdentity(email)
      const open = await prisma.eventReport.findMany({
        where: { eventId: ev.id, reason, status: 'OPEN', email: { not: null } },
        select: { email: true },
        take: 5000,
      })
      if (open.some((r) => normaliseEmailIdentity(r.email) === identity)) {
        return NextResponse.json({ ok: true, duplicate: true })
      }
    }
    // Rate limit (lib/report-rate-limit): identified reporters are counted from
    // their stored reports, anonymous reporters by client IP. A duplicate above
    // creates nothing, so it never consumes allowance.
    const reportIp = clientIpFromHeaders((n) => req.headers.get(n))
    const limit = await checkReportRateLimit({ userId: me?.id ?? null, email: email || null, ip: reportIp })
    if (!limit.allowed) {
      return NextResponse.json(
        { error: reportLimitMessage(limit.limitedBy), retryAfterSec: limit.retryAfterSec },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } },
      )
    }
    const report = await prisma.eventReport.create({ data: { eventId: ev.id, userId: me?.id ?? null, reason, details, email: email || me?.email || null } })
    await noteCommunityReport(ev.id).catch((err) => console.error('community report note failed', err?.message))
    await bumpCounter('invalid_reports').catch((e) => console.error('report counter failed', e?.message))
    await queueTrustItem({
      kind: 'EVENT_REPORT',
      targetType: 'event_report',
      targetId: report.id,
      summary: `Listing report: ${reportReasonLabel(reason)} — ${ev.title.slice(0, 80)}`,
    })
    // S4 (board email audit P2-7): thank the reporter at submission. Only
    // on a created report — duplicates and rate-limited attempts return
    // earlier and send nothing. A signed-in reporter is thanked at
    // their account address, exactly as before. A guest who supplied an
    // email (stored on the report) is thanked at that address: the
    // dedupe above (one open report per reason per event per email)
    // and the report rate limit bound how often any address can be
    // mailed this way, and sendReportThanks goes through sendTemplate,
    // which honours suppression and excludes QA/fixture addresses.
    const reporterEmail = me?.email ?? (email || null)
    // Guest acks mail an unverified typed address, so they claim
    // against the ack caps first (per-IP and per-normalised-
    // recipient; fail-closed). Signed-in reporters are thanked at
    // their account address exactly as before, uncapped by this.
    const ackAllowed = me?.email
      ? true
      : reporterEmail
        ? await claimGuestReportAck({ email: reporterEmail, ip: reportIp })
        : false
    if (reporterEmail && ackAllowed) {
      await sendReportThanks(reporterEmail).catch((err) => console.error('[email] report thanks', err instanceof Error ? err.message : err))
    }
    return NextResponse.json({ ok: true })
  } catch (err: any) {
    console.error('Report failed:', err?.message)
    return NextResponse.json({ error: 'Could not send your report' }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
