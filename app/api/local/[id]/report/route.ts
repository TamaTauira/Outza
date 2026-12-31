import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser } from '@/lib/session'
import { reportReasonLabel } from '@/lib/trust-shared'
import { localListingHold, localReportSummary, parseLocalReportInput } from '@/lib/local-report'
import { queueTrustItem } from '@/lib/ops/queue'
import { bumpCounter } from '@/lib/data-health'
import { checkReportRateLimit, claimGuestReportAck, clientIpFromHeaders, reportLimitMessage } from '@/lib/report-rate-limit'
import { normaliseEmailIdentity } from '@/lib/email-normalise'
import { sendReportThanks } from '@/lib/customer-mail'
import { parseSchema, reportBody } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

/** body: { reason, details?, email? } — anyone can report a Local listing, with the
 *  same validation and dedupe as an event report. Reports are resolved when an
 *  admin re-approves the listing (see /api/admin/local). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    const rawBody = await req.json().catch(() => ({}))
    const parsedBody = parseSchema(reportBody, rawBody)
    if (!parsedBody.ok) return NextResponse.json({ error: 'Please choose what is wrong.' }, { status: 400 })
    const b = parsedBody.data
    const parsed = parseLocalReportInput(b)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const { reason, details, email } = parsed

    const me = await getSessionUser().catch(() => null)

    const reportIp = clientIpFromHeaders((n) => req.headers.get(n))
    const outcome = await prisma.$transaction(async (tx) => {
      const listing = await tx.localListing.findFirst({
        where: { id, status: 'APPROVED', expiresAt: { gte: new Date() } },
        select: { id: true, title: true, flags: true, reviewNote: true },
      })
      if (!listing) return { status: 404 as const }

      // Light abuse guard, same as event reports: one open report per reason per listing
      // from the same signed-in user or email.
      if (me?.id) {
        const dupe = await tx.localListingReport.findFirst({ where: { listingId: listing.id, reason, status: 'OPEN', userId: me.id }, select: { id: true } })
        if (dupe) return { status: 'duplicate' as const, title: listing.title }
      } else if (email) {
        // Guest dedupe on normalised inbox identity (plus-tag / Gmail
        // dot variants are the same reporter), as on the event route.
        const identity = normaliseEmailIdentity(email)
        const open = await tx.localListingReport.findMany({
          where: { listingId: listing.id, reason, status: 'OPEN', email: { not: null } },
          select: { email: true },
          take: 5000,
        })
        if (open.some((r) => normaliseEmailIdentity(r.email) === identity)) {
          return { status: 'duplicate' as const, title: listing.title }
        }
      }
      // Rate limit (lib/report-rate-limit): identified reporters are counted
      // from their stored reports across both report tables, anonymous
      // reporters by client IP. A duplicate above creates nothing, so it
      // never consumes allowance.
      const limit = await checkReportRateLimit({ userId: me?.id ?? null, email: email || null, ip: reportIp })
      if (!limit.allowed) return { status: 'limited' as const, retryAfterSec: limit.retryAfterSec, limitedBy: limit.limitedBy }
      const report = await tx.localListingReport.create({ data: { listingId: listing.id, userId: me?.id ?? null, reason, details, email: email || me?.email || null } })

      // Keep the admin Local queue fed (count + note, newest kept) and hold the listing
      // once three distinct identified reporters have open reports — the threshold
      // community events use, counted per reporter so nobody unpublishes a listing alone.
      const open = await tx.localListingReport.findMany({
        where: { listingId: listing.id, status: 'OPEN' },
        select: { userId: true, email: true },
        orderBy: { createdAt: 'desc' },
        take: 5000,
      })
      await tx.localListing.update({
        where: { id: listing.id },
        data: {
          reportCount: { increment: 1 },
          reviewNote: [listing.reviewNote, `Report: ${reportReasonLabel(reason)}`].filter(Boolean).join(' · ').slice(-1000),
          ...(localListingHold(open) ? { status: 'PENDING', flags: [...new Set([...listing.flags, 'REPORTED'])] } : {}),
        },
      })
      return { status: 'created' as const, title: listing.title, reportId: report.id }
    })

    if (outcome.status === 404) return NextResponse.json({ error: 'We couldn’t find that listing.' }, { status: 404 })
    if (outcome.status === 'duplicate') return NextResponse.json({ ok: true, duplicate: true })
    if (outcome.status === 'limited') {
      return NextResponse.json(
        { error: reportLimitMessage(outcome.limitedBy), retryAfterSec: outcome.retryAfterSec },
        { status: 429, headers: { 'Retry-After': String(outcome.retryAfterSec) } },
      )
    }

    await bumpCounter('invalid_reports').catch((e) => console.error('report counter failed', e?.message))
    await queueTrustItem({
      kind: 'LOCAL_REPORT',
      targetType: 'local_listing_report',
      // One open digest item per listing, not per report: repeat reports refresh it.
      targetId: id,
      summary: localReportSummary(reason, outcome.title),
    })
    // S4, same discipline as the event report route: created reports
    // only (duplicates and rate-limited attempts return earlier). A
    // signed-in reporter is thanked at their account address; a guest
    // who supplied an email (stored on the report) is thanked at that
    // address, bounded by the dedupe and rate limit above and sent via
    // sendTemplate, which honours suppression and excludes QA/fixture
    // addresses.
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
    console.error('Local report failed:', err?.message)
    return NextResponse.json({ error: 'Could not send your report' }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
