import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { cleanItineraryItems, cleanTombstones, isTombstoned, mergeTombstones, MAX_ITINERARY_ITEMS } from '@/lib/itinerary-sync'
import { readJsonBodyCharCapped } from '@/lib/request-body'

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
 * Writes are whole-list, and every client write reconciles first
 * (GET, union-merge, then PUT — lib/itinerary.ts), so a list pushed
 * from a second device never silently drops stops. Removals travel
 * as tombstones and are merged per-id-max here, never replaced: a
 * stale in-flight PUT cannot resurrect a stop another device has
 * since cleared, because every read filters by the tombstones.
 */

const MAX_BODY_CHARS = 1_000_000

/**
 * Injectable for the app door (app/api/app/v1/me/itinerary),
 * the collections pattern: the bearer user stands in for the
 * cookie session and the same handlers answer, so whole-list
 * PUT, owner guard and tombstone semantics cannot drift
 * between surfaces. The web exports below keep the cookie
 * session and the shared prisma client.
 */
type ItineraryDeps = {
  getSessionUser: typeof getSessionUser
  prisma: typeof prisma
}
const defaultDeps: ItineraryDeps = { getSessionUser, prisma }

async function read(userId: string, deps: ItineraryDeps) {
  try {
    const row = await deps.prisma.userItinerary.findUnique({ where: { userId } })
    const tombstones = cleanTombstones(row?.tombstones)
    const items = cleanItineraryItems(row?.items).filter((item) => !isTombstoned(item, tombstones))
    return NextResponse.json({
      available: true,
      items,
      label: row?.label ?? null,
      tombstones,
      updatedAt: row ? row.updatedAt.getTime() : null,
    })
  } catch (err) {
    console.error('Itinerary read failed:', err)
    return NextResponse.json({ available: false, items: [], label: null, tombstones: {}, updatedAt: null })
  }
}

export async function handleItineraryGet(req: Request, deps: ItineraryDeps = defaultDeps) {
  const { getSessionUser } = deps
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const owner = new URL(req.url).searchParams.get('owner')
  if (owner !== me.id) return NextResponse.json({ error: 'stale-owner', available: false, items: [] }, { status: 409 })
  return read(me.id, deps)
}

export async function GET(req: Request) {
  return handleItineraryGet(req)
}

export async function handleItineraryPut(req: Request, deps: ItineraryDeps = defaultDeps) {
  const { getSessionUser } = deps
  const me = await getSessionUser()
  if (!me) return unauthorized()
  // Streaming char cap, as collections: the character limit is
  // preserved exactly, counted while streaming, parse only on a
  // body known to fit — never a 3x byte loosening.
  const capped = await readJsonBodyCharCapped(req, MAX_BODY_CHARS)
  if (!capped.ok && capped.tooLarge) return NextResponse.json({ error: 'That itinerary is too large.' }, { status: 413 })
  const b = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as Record<string, unknown>
  if (b?.ownerId !== me.id) return NextResponse.json({ error: 'stale-owner' }, { status: 409 })
  if (!Array.isArray(b?.items) || b.items.length > MAX_ITINERARY_ITEMS) {
    return NextResponse.json({ error: 'That itinerary could not be saved.' }, { status: 400 })
  }
  const items = cleanItineraryItems(b.items)
  const label = typeof b.label === 'string' ? b.label.trim().slice(0, 80) || null : null
  const incomingTombstones = cleanTombstones(b.tombstones)
  // Stops this device re-added after removing them: their tombstones
  // are lifted (deleted), so the re-add survives regardless of the
  // two devices' clocks. Only ids actually present in the pushed
  // list can be lifted.
  const lifted = Array.isArray(b.lifted)
    ? b.lifted.filter((id): id is string => typeof id === 'string').slice(0, 200)
    : []
  try {
    const existing = await deps.prisma.userItinerary.findUnique({ where: { userId: me.id }, select: { tombstones: true } })
    const tombstones = mergeTombstones(cleanTombstones(existing?.tombstones), incomingTombstones)
    if (lifted.length) {
      const present = new Set(items.map((item) => item.id))
      for (const id of lifted) if (present.has(id)) delete tombstones[id]
    }
    const row = await deps.prisma.userItinerary.upsert({
      where: { userId: me.id },
      create: { userId: me.id, items, label, tombstones },
      update: { items, label, tombstones },
    })
    return NextResponse.json({ ok: true, updatedAt: row.updatedAt.getTime() })
  } catch (err) {
    console.error('Itinerary write failed:', err)
    return NextResponse.json({ ok: false, unavailable: true }, { status: 503 })
  }
}

export async function PUT(req: Request) {
  return handleItineraryPut(req)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, PUT', 'cache-control': 'no-store' } })
}
