import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

/**
 * TEMPORARY geo-diag: receives the Near Me geolocation refusal beacon
 * from components/map-view.tsx and writes it to the server log, so the
 * browser's exact refusal (code + message) can be read from the runtime
 * logs during the owner's device diagnosis — the phone's own console is
 * unreachable from here. The beacon carries error metadata only; no
 * coordinates exist on that path. Nothing is stored, nothing is written
 * to the DB, and no auth behaviour changes. Remove with the beacon in
 * map-view.tsx once the diagnosis lands.
 */
export async function POST(req: Request) {
  // sendBeacon posts as text/plain, so read the raw text and parse it
  // here rather than relying on req.json()'s content-type handling.
  const raw = await req.text().catch(() => '')
  try {
    console.log('[geo-diag]', JSON.stringify(JSON.parse(raw)))
  } catch {
    console.log('[geo-diag]', raw)
  }
  return new NextResponse(null, { status: 204 })
}
