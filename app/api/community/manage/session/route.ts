import { NextResponse } from 'next/server'
import { updateOwnedListing } from '@/lib/community'
import { getSessionUser, unauthorized } from '@/lib/session'

export const dynamic = 'force-dynamic'

/**
 * The in-product manage route for a signed-in owner — the counterpart to the
 * emailed-link PATCH /api/community/manage. Ownership is checked server-side
 * on every call (see loadOwnedListing in lib/community); a listing that isn't
 * the caller's reads as not found.
 */
export async function PATCH(req: Request) {
  try {
    const me = await getSessionUser().catch(() => null)
    if (!me?.email) return unauthorized()
    const body = await req.json().catch(() => ({}))
    const eventId = String(body?.eventId ?? '')
    if (!eventId) return NextResponse.json({ error: 'Missing listing.' }, { status: 400 })
    const result = await updateOwnedListing({ id: me.id, email: me.email, verified: me.verified }, eventId, body)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    return NextResponse.json(result)
  } catch (err: unknown) {
    console.error('community session manage failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not update that listing.' }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'PATCH', 'cache-control': 'no-store' } })
}
