import { NextResponse } from 'next/server'
import { analyticsAllowed, audienceRecordingAllowed, ensureVisitor, quietly, recordSearchClick } from '@/lib/audience-track'
import { bumpCounter } from '@/lib/data-health'

export const dynamic = 'force-dynamic'

/** Counts a click from search results. No personal data is stored. The
 * aggregate counter is operational telemetry and continues for everyone;
 * the per-visitor recording behind it is ascertained-adults only (P0-PLAN §2). */
export async function POST(req: Request) {
  await bumpCounter('search_result_clicks').catch((e) => console.error('search click failed', e?.message))
  if (analyticsAllowed(req) && (await audienceRecordingAllowed())) {
    const visitorId = await ensureVisitor()
    await quietly(() => recordSearchClick(visitorId))
  }
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
