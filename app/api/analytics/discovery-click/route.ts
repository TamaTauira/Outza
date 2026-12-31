import { NextResponse } from 'next/server'
import { analyticsAllowed, audienceRecordingAllowed, ensureVisitor, quietly, recordSearchClick } from '@/lib/audience-track'

export const dynamic = 'force-dynamic'

/** An event opened from Ask VibePeep or the map while a search is still warm. Ascertained adults only (P0-PLAN §2). */
export async function POST(req: Request) {
  if (!analyticsAllowed(req)) return new NextResponse(null, { status: 204 })
  if (!(await audienceRecordingAllowed())) return new NextResponse(null, { status: 204 })
  const visitorId = await ensureVisitor()
  await quietly(() => recordSearchClick(visitorId))
  return new NextResponse(null, { status: 204 })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
