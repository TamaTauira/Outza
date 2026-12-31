import { NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/session'
import { ticketmasterEventDiagnostic } from '@/lib/ticketmaster'
import { takeRateLimit } from '@/lib/upload-rate-limit'

export const dynamic = 'force-dynamic'

/**
 * Admin-only Ticketmaster specimen diagnostic (P1-012): fetch ONE
 * Discovery event by id with the server-side key and return the
 * start/end fields, the venue timezone, and the localTime vs
 * dateTime comparison, so a start-time disagreement can be inspected
 * live instead of inferred from stored rows.
 *
 * The key never leaves the server: it is read from the environment,
 * placed only in the outbound request, and never returned, logged,
 * or included in an error. Errors are generic; the upstream status
 * is logged without the URL. A shared fixed-window limit bounds how
 * much Discovery quota this door can spend.
 */
const DIAGNOSTIC_LIMIT_PER_HOUR = 30
const DIAGNOSTIC_WINDOW_MS = 60 * 60 * 1000

export async function GET(req: Request) {
  const gate = await requireAdmin()
  if (gate) return gate

  const id = new URL(req.url).searchParams.get('id')?.trim() ?? ''
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
    return NextResponse.json({ error: 'Give one Ticketmaster event id.' }, { status: 400 })
  }

  try {
    const limit = await takeRateLimit('admin:ticketmaster-diagnostic', DIAGNOSTIC_LIMIT_PER_HOUR, DIAGNOSTIC_WINDOW_MS)
    if (!limit.allowed) {
      return NextResponse.json(
        { error: 'Too many diagnostic lookups. Try again in a little while.' },
        { status: 429, headers: { 'Retry-After': String(limit.retryAfterSec) } },
      )
    }
  } catch (err) {
    // The counter store failing must not take the diagnostic down with
    // it; the admin gate above is the real control. Generic log only.
    console.error('[ticketmaster-diagnostic] rate limit counter failed', err instanceof Error ? err.message : err)
  }

  const apiKey = process.env.TICKETMASTER_API_KEY
  if (!apiKey) {
    return NextResponse.json({ error: 'Ticketmaster diagnostic is not configured.' }, { status: 503 })
  }

  // redirect:'error' below: the key rides in the URL, so a redirect
  // must never carry it to another host; apikey is encodeURIComponent'd.
  let res: Response
  try {
    res = await fetch(
      `https://app.ticketmaster.com/discovery/v2/events/${encodeURIComponent(id)}.json?apikey=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(10_000), cache: 'no-store', redirect: 'error' },
    )
  } catch {
    console.error('[ticketmaster-diagnostic] upstream request failed')
    return NextResponse.json({ error: 'Ticketmaster lookup failed.' }, { status: 502 })
  }
  if (!res.ok) {
    console.error(`[ticketmaster-diagnostic] upstream returned ${res.status}`)
    return NextResponse.json(
      { error: res.status === 404 ? 'Ticketmaster has no event with that id.' : 'Ticketmaster lookup failed.' },
      { status: res.status === 404 ? 404 : 502 },
    )
  }
  // Bounded body read: one event payload is small; anything huge is
  // not the diagnostic we asked for.
  const text = await res.text().catch(() => '')
  if (text.length > 1_000_000) {
    console.error('[ticketmaster-diagnostic] upstream body too large')
    return NextResponse.json({ error: 'Ticketmaster lookup failed.' }, { status: 502 })
  }
  let ev: unknown = null
  try { ev = JSON.parse(text) } catch { ev = null }
  if (!ev || typeof ev !== 'object') {
    return NextResponse.json({ error: 'Ticketmaster lookup failed.' }, { status: 502 })
  }
  return NextResponse.json(ticketmasterEventDiagnostic(ev), { headers: { 'cache-control': 'no-store' } })
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
