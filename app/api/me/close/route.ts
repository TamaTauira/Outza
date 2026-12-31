import { NextResponse } from 'next/server'
import { getSessionUser, unauthorized } from '@/lib/session'
import { deleteAccountWithData } from '@/lib/account-close'
import { CLOSE_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

/**
 * Permanently deletes the signed-in account. The body must repeat the account email.
 *
 * The deletion itself — scrubbing and detaching everything that can
 * hold the person's data without a cascade or SetNull rule, then the
 * user delete, all in one transaction — lives in lib/account-close,
 * shared with the Children's Code age step. The account-closed email
 * is sent only after the transaction has committed: a failed delete
 * must never be announced as a closed account.
 */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const capped = await readJsonBodyCapped(req, CLOSE_BODY_MAX_BYTES)
  if (!capped.ok && capped.tooLarge) {
    return NextResponse.json({ error: 'That request is too large.' }, { status: 413 })
  }
  const b = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as { confirm?: unknown }
  const confirm = String(b.confirm ?? '').trim().toLowerCase()
  if (!me.email || confirm !== me.email.toLowerCase()) {
    return NextResponse.json({ error: 'Type your account email to close it' }, { status: 400 })
  }
  try {
    await deleteAccountWithData({ id: me.id, email: me.email, name: me.name })
  } catch (err) {
    console.error('[account] close failed', err instanceof Error ? err.message : err)
    return NextResponse.json({ error: 'Could not close account' }, { status: 500 })
  }
  const { sendAccountClosed } = await import('@/lib/customer-mail')
  await sendAccountClosed(me.email).catch((err) => console.error('[account] closed mail', err instanceof Error ? err.message : err))
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
