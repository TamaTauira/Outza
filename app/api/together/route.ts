import { NextResponse } from 'next/server'
import { actor, createPlan, listMyPlans } from '@/lib/together-server'
import { parseSchema, togetherCreateBody } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

export async function GET() {
  const who = await actor()
  const plans = await listMyPlans(who)
  return NextResponse.json({
    plans: plans.map((plan) => ({
      token: plan.token,
      name: plan.name,
      city: plan.city,
      planDate: plan.planDate ? plan.planDate.toISOString().slice(0, 10) : null,
      items: plan._count.items,
      votes: plan._count.votes,
    })),
    truncated: plans.some((plan) => plan.truncated),
  })
}

export async function POST(req: Request) {
  const who = await actor()
  const rawBody = await req.json().catch(() => ({}))
  const parsedBody = parseSchema(togetherCreateBody, rawBody)
  if (!parsedBody.ok) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const body = parsedBody.data
  const result = await createPlan(who, body)
  if ('error' in result) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
