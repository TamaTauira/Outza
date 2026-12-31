import { NextResponse, after } from 'next/server'
import { asBody, authenticateAppRequest, declareBirthYear } from '@/lib/app-auth'
import { sendWelcome } from '@/lib/customer-mail'
import { BIRTH_YEAR_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

/**
 * The age step for the native app (lib/app-auth's declareBirthYear
 * mirrors the web age step in PATCH /api/me, same primitives, same
 * outcomes — including the under-15 first declaration closing the
 * shell account). A Google-created account completing its sign-up
 * here is owed its welcome exactly once; it sends via after(), the
 * web route's pattern, so mail never holds the response.
 */
export async function POST(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401, headers: NO_STORE })
  const capped = await readJsonBodyCapped(req, BIRTH_YEAR_BODY_MAX_BYTES)
  if (!capped.ok && capped.tooLarge) {
    return NextResponse.json({ error: 'That request is too large.' }, { status: 413, headers: NO_STORE })
  }
  const body = asBody(capped.ok ? capped.value : null)
  const result = await declareBirthYear(me.id, body.birthYear, req.headers.get('x-vercel-ip-country'))
  if (!result.ok) {
    return NextResponse.json(
      result.accountClosed ? { error: result.error, accountClosed: true } : { error: result.error },
      { status: result.status, headers: NO_STORE },
    )
  }
  if (result.welcome) {
    const welcome = result.welcome
    after(() => sendWelcome(welcome.email, welcome.name).catch((err) => {
      console.error('[app-age-step] welcome mail', err instanceof Error ? err.message : err)
    }))
  }
  return NextResponse.json({ user: result.user }, { headers: NO_STORE })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
