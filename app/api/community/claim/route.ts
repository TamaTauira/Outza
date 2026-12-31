import { NextResponse } from 'next/server'
import { claimCommunityEvent } from '@/lib/community'
import { getSessionUser, unauthorized } from '@/lib/session'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  const me = await getSessionUser().catch(() => null)
  if (!me?.email) return unauthorized()
  const body = await req.json().catch(() => ({}))
  const result = await claimCommunityEvent(String(body?.eventId ?? ''), { id: me.id, email: me.email, verified: me.verified })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
