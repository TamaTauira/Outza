export const dynamic = 'force-dynamic'

import { NextRequest, NextResponse } from 'next/server'
import { getEventDetail } from '@/lib/event-detail'
import { idFromEventParam } from '@/lib/seo'
import { idParam, parseSchema } from '@/lib/api-schemas'

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id: rawId } = await params
    const parsedParam = parseSchema(idParam, { id: rawId })
    if (!parsedParam.ok) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    const id = parsedParam.data.id
    const data = (await getEventDetail(id, { countView: false })) ?? (id.includes('-') ? await getEventDetail(idFromEventParam(id), { countView: false }) : null)
    if (!data) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    }
    return NextResponse.json(data)
  } catch (err: any) {
    console.error('Error fetching event:', err?.message)
    return NextResponse.json({ error: 'Server error' }, { status: 500 })
  }
}

// Explicit OPTIONS 405 (RED #789 M-A): the detail loader queues
// a near-start recheck after the response, so this door is not
// a side-effect-free declared public read.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
