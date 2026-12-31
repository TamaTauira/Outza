import { NextResponse } from 'next/server'
import { loadManagedListing, templatesForEmail } from '@/lib/community'
import { getSessionUser } from '@/lib/session'

export const dynamic = 'force-dynamic'

/** Templates for the signed-in email, or for the email on a valid manage link. */
export async function GET(req: Request) {
  const url = new URL(req.url)
  const token = url.searchParams.get('token')
  const me = await getSessionUser().catch(() => null)
  const managed = token ? await loadManagedListing(token).catch(() => null) : null
  const email = managed?.contactEmail || me?.email || ''
  if (!email) return NextResponse.json({ templates: [] })
  const templates = await templatesForEmail(email).catch(() => [])
  return NextResponse.json({ templates })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
