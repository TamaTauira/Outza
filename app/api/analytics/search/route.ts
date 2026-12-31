import { NextResponse } from 'next/server'
import { analyticsAllowed, audienceRecordingAllowed, ensureVisitor, quietly, recordSearch } from '@/lib/audience-track'
import { analyticsSearchBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

/** Records that a search ran. The query text is not stored. Ascertained adults only (P0-PLAN §2). */
export async function POST(req: Request) {
  if (!analyticsAllowed(req)) return new NextResponse(null, { status: 204 })
  if (!(await audienceRecordingAllowed())) return new NextResponse(null, { status: 204 })
  const rawBody = await req.json().catch(() => null)
  const parsedBody = rawBody == null ? null : parseSchema(analyticsSearchBody, rawBody)
  // Beacon semantics are unchanged: a body that does not match the schema
  // records nothing, exactly as a missing/odd body did before.
  const queryKey = parsedBody?.ok ? parsedBody.data.h ?? '' : ''
  const visitorId = await ensureVisitor()
  await quietly(() => recordSearch(visitorId, queryKey))
  return new NextResponse(null, { status: 204 })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
