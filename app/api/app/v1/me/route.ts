import { NextResponse } from 'next/server'
import { authenticateAppRequest } from '@/lib/app-auth'
import { appUserPayload } from '@/lib/app-auth-core'

export const dynamic = 'force-dynamic'

/**
 * The signed-in account for the native app, resolved from the bearer
 * token (never the web cookie — the app surface authenticates only its
 * own tokens). Field names match the web /api/me payload, with
 * emailVerified as a boolean and the derived ageState the app routes
 * its age step on.
 */
export async function GET(req: Request) {
  const me = await authenticateAppRequest(req)
  if (!me) return NextResponse.json({ error: 'Please sign in to do that.' }, { status: 401, headers: { 'cache-control': 'no-store' } })
  return NextResponse.json({ user: appUserPayload(me) }, { headers: { 'cache-control': 'no-store' } })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
