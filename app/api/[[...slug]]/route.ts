import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/** Unknown /api paths must be an API 404, not the city catch-all HTML page. */
function miss() {
  return NextResponse.json({ error: 'Not found' }, { status: 404 })
}

export const GET = miss
export const POST = miss
export const PUT = miss
export const PATCH = miss
export const DELETE = miss
export const HEAD = miss

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, POST, PUT, PATCH, DELETE, HEAD', 'cache-control': 'no-store' } })
}
