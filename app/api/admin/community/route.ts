import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { communityAdminSnapshot, moderateCommunity } from '@/lib/community'
import { adminCommunityBody, parseSchema } from '@/lib/api-schemas'

export const dynamic = 'force-dynamic'

async function adminId() {
  const session = await auth()
  const user = session?.user as { id?: string; role?: string } | undefined
  if (!user?.id || user.role !== 'ADMIN') return null
  return user.id
}

export async function GET() {
  const id = await adminId()
  if (!id) return NextResponse.json({ error: 'Admins only' }, { status: 403 })
  const snapshot = await communityAdminSnapshot()
  return NextResponse.json(snapshot)
}

export async function POST(req: Request) {
  const id = await adminId()
  if (!id) return NextResponse.json({ error: 'Admins only' }, { status: 403 })
  const parsed = parseSchema(adminCommunityBody, await req.json().catch(() => ({})))
  if (!parsed.ok) return NextResponse.json({ error: 'Choose approve, reject or remove.' }, { status: 400 })
  const body = parsed.data
  const action = body?.action
  if (action !== 'approve' && action !== 'reject' && action !== 'remove') {
    return NextResponse.json({ error: 'Choose approve, reject or remove.' }, { status: 400 })
  }
  const result = await moderateCommunity(String(body?.id ?? ''), action, id, typeof body?.note === 'string' ? body.note : null)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(result)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
