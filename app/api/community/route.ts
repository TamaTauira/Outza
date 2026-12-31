import { NextResponse } from 'next/server'
import { submitCommunity } from '@/lib/community'
import { getSessionUser } from '@/lib/session'
import { unverifiedGate } from '@/lib/account-flow'
import { communityBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

export async function POST(req: Request) {
  try {
    const rawBody = await req.json().catch(() => ({}))
    const parsedBody = parseSchema(communityBody, rawBody)
    if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
    const body = parsedBody.data as Record<string, unknown>
    const me = await getSessionUser().catch(() => null)
    if (me) {
      const gate = await unverifiedGate(me.id)
      if (gate) return NextResponse.json({ error: gate.error }, { status: gate.status })
    }
    const result = await submitCommunity(body, req, me?.id ?? null)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json(result)
  } catch (err: unknown) {
    console.error('community submit failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not save your listing. Try again.' }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
