import { NextResponse } from 'next/server'
import { getSessionUser, unauthorized } from '@/lib/session'
import { ageDeclarationGate } from '@/lib/account-flow'
import { confirmCheckoutSession } from '@/lib/sponsorship-billing'

export const dynamic = 'force-dynamic'

/** Server-side check of a Stripe Checkout session after the browser returns. Idempotent with the webhook. */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const body = await req.json().catch(() => ({}))
  const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
  if (!sessionId.startsWith('cs_')) return NextResponse.json({ error: 'Missing checkout session.' }, { status: 400 })
  try {
    const result = await confirmCheckoutSession(sessionId, me.id)
    return NextResponse.json(result, { status: result.ok ? 200 : 402 })
  } catch (error) {
    console.error('[sponsorship] confirm', error)
    return NextResponse.json({ error: 'Could not confirm that payment yet.' }, { status: 502 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
