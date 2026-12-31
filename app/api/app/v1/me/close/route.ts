import { NextResponse } from 'next/server'
import { authenticateAppRequest } from '@/lib/app-auth'
import { deleteAccountWithData } from '@/lib/account-close'
import { CLOSE_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

/**
 * Permanently deletes the signed-in account — the app door to the
 * same flow as the web POST /api/me/close (an App Store / Play
 * requirement once the app ships). The body must repeat the account
 * email. The deletion itself lives in lib/account-close, shared with
 * the web close and the Children's Code age step; the account-closed
 * email is sent only after the transaction has committed.
 */
export async function POST(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) {
    return NextResponse.json(
      { error: 'Please sign in to do that.' },
      { status: 401, headers: { 'cache-control': 'no-store' } },
    )
  }
  const capped = await readJsonBodyCapped(req, CLOSE_BODY_MAX_BYTES)
  if (!capped.ok && capped.tooLarge) {
    return NextResponse.json(
      { error: 'That request is too large.' },
      { status: 413, headers: { 'cache-control': 'no-store' } },
    )
  }
  const b = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as { confirm?: unknown }
  const confirm = String(b.confirm ?? '').trim().toLowerCase()
  if (!me.email || confirm !== me.email.toLowerCase()) {
    return NextResponse.json(
      { error: 'Type your account email to close it' },
      { status: 400, headers: { 'cache-control': 'no-store' } },
    )
  }
  try {
    await deleteAccountWithData({ id: me.id, email: me.email, name: me.name })
  } catch (err) {
    console.error('[app account] close failed', err instanceof Error ? err.message : err)
    return NextResponse.json(
      { error: 'Could not close account' },
      { status: 500, headers: { 'cache-control': 'no-store' } },
    )
  }
  const { sendAccountClosed } = await import('@/lib/customer-mail')
  await sendAccountClosed(me.email).catch((err) =>
    console.error('[app account] closed mail', err instanceof Error ? err.message : err),
  )
  return NextResponse.json({ ok: true }, { headers: { 'cache-control': 'no-store' } })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
