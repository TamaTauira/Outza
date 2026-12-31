import { NextResponse } from 'next/server'
import { publicEmailError } from '@/lib/email'
import { getSessionUser, unauthorized } from '@/lib/session'
import { sendWatchDigest } from '@/lib/watch-mail'

export const dynamic = 'force-dynamic'

export async function POST() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const result = await sendWatchDigest(me.id, { test: true })
  if (!result.ok) {
    if ('disabled' in result && result.disabled) return NextResponse.json({ error: 'Email sending is turned off.' }, { status: 503 })
    if ('skipped' in result && result.skipped) return NextResponse.json({ error: 'Save an event or follow a venue first, so the preview has something to say.' }, { status: 422 })
    const restricted = 'restricted' in result && result.restricted
    return NextResponse.json({ error: publicEmailError('error' in result ? result.error : undefined), restricted }, { status: restricted ? 403 : 502 })
  }
  return NextResponse.json({ ok: true })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
