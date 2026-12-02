import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { cleanItineraryItems, MAX_ITINERARY_ITEMS } from '@/lib/itinerary-sync'

export const dynamic = 'force-dynamic'

/**
 * The Itinerary is account data (B10 / R-40): one row per person,
 * holding the whole stop list as JSON — the UserCollection pattern
 * (E2E-38). The table lands via prisma/sql/20261203_user_itinerary.sql;
 * until it is applied the route answers "not available" instead of
 * erroring, and the client keeps its per-account device cache as the
 * only copy, exactly as before.
 *
 * The client names the account its copy belongs to (`owner` on GET,
 * `ownerId` on PUT). Cookies are shared across a browser's tabs, so a
 * sync queued under one account can fire after another account has
 * signed in on a second tab; the route refuses that with 409 instead
 * of writing one person's plan into another's account.
 *
 * Writes are whole-list: the itinerary is one small document per
 * person, edited on one device at a time in practice, and the client
 * merges by stop id before it writes (lib/itinerary-sync), so a list
 * pushed from a second device never silently drops stops.
 */

const MAX_BODY_CHARS = 1_000_000

async function read(userId: string) {
  try {
    const row = await prisma.userItinerary.findUnique({ where: { userId } })
    return NextResponse.json({
      available: true,
      items: cleanItineraryItems(row?.items),
      label: row?.label ?? null,
      updatedAt: row ? row.updatedAt.getTime() : null,
    })
  } catch (err) {
    console.error('Itinerary read failed:', err)
    return NextResponse.json({ available: false, items: [], label: null, updatedAt: null })
  }
}

export async function GET(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const owner = new URL(req.url).searchParams.get('owner')
  if (owner !== me.id) return NextResponse.json({ error: 'stale-owner', available: false, items: [] }, { status: 409 })
  return read(me.id)
}

export async function PUT(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const text = await req.text().catch(() => '')
  if (text.length > MAX_BODY_CHARS) return NextResponse.json({ error: 'That itinerary is too large.' }, { status: 413 })
  let b: Record<string, unknown> = {}
  try {
    b = JSON.parse(text) as Record<string, unknown>
  } catch {
    b = {}
  }
  if (b?.ownerId !== me.id) return NextResponse.json({ error: 'stale-owner' }, { status: 409 })
  if (!Array.isArray(b?.items) || b.items.length > MAX_ITINERARY_ITEMS) {
    return NextResponse.json({ error: 'That itinerary could not be saved.' }, { status: 400 })
  }
  const items = cleanItineraryItems(b.items)
  const label = typeof b.label === 'string' ? b.label.trim().slice(0, 80) || null : null
  try {
    const row = await prisma.userItinerary.upsert({
      where: { userId: me.id },
      create: { userId: me.id, items, label },
      update: { items, label },
    })
    return NextResponse.json({ ok: true, updatedAt: row.updatedAt.getTime() })
  } catch (err) {
    console.error('Itinerary write failed:', err)
    return NextResponse.json({ ok: false, unavailable: true }, { status: 503 })
  }
}
