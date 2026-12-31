import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { eventPath } from '@/lib/seo'
import { siteUrl } from '@/lib/site-url'
import { METRIC, recordProductMetrics } from '@/lib/product-metrics'
import { codeParam, parseSchema } from '@/lib/api-schemas'
import { PUBLIC_JUDGEMENT_SELECT, savedRowTombstoned } from '@/lib/community-shared'

export const dynamic = 'force-dynamic'

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly/i

/** Tracked promoter link. Counts the visit, then opens the event. */
export async function GET(req: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code: rawCode } = await params
  const parsedParam = parseSchema(codeParam, { code: rawCode })
  if (!parsedParam.ok) return NextResponse.redirect(siteUrl())
  const code = parsedParam.data.code
  if (!/^[a-z0-9]{6,12}$/.test(code)) return NextResponse.redirect(siteUrl())
  const link = await prisma.shareLink.findUnique({
    where: { code },
    select: { id: true, eventId: true, event: { select: { id: true, ...PUBLIC_JUDGEMENT_SELECT } } },
  }).catch(() => null)
  // A pulled/held-back event's title slug is not disclosed by
  // redirect; cancelled/duplicate mains still resolve on the
  // event page, which states their state (duplicate gate M-H).
  if (!link || (savedRowTombstoned(link.event) && link.event.status !== 'CANCELLED' && !link.event.duplicateOfId)) return NextResponse.redirect(siteUrl())
  const ua = req.headers.get('user-agent') ?? ''
  if (!BOT.test(ua)) {
    await prisma.shareLink.update({ where: { id: link.id }, data: { visits: { increment: 1 } } }).catch(() => {})
    await recordProductMetrics([{ name: METRIC.shareVisit, subjectId: link.eventId, subjectKind: 'event', dim: code }])
  }
  return NextResponse.redirect(`${siteUrl()}${eventPath(link.event)}`)
}

// Explicit OPTIONS 405: this GET counts a visit (a side effect),
// so it is not a declared public read.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
