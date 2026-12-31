import { NextResponse } from 'next/server'
import { eventPerformance } from '@/lib/event-performance'
import { getSessionUser, unauthorized } from '@/lib/session'
import { ageDeclarationGate } from '@/lib/account-flow'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const ageGate = await ageDeclarationGate(me)
  if (ageGate) return NextResponse.json({ error: ageGate.error }, { status: ageGate.status })
  const { id } = await params
  const result = await eventPerformance(me.id, id, me.role === 'ADMIN')
  if (result.status !== 200) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result.performance)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
