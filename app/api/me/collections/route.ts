import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { readJsonBodyCharCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

/**
 * Collections are account data (E2E-38): one row per collection, holding
 * the client's event snapshots as JSON. The table lands via
 * prisma/sql/20261130_user_collections.sql; until it is applied the route
 * answers "not available" instead of erroring, and the client keeps its
 * per-account device cache and pending queue untouched.
 *
 * The client names the account its queue belongs to (`owner` on GET,
 * `ownerId` on POST). Cookies are shared across a browser's tabs, so a
 * drain queued under one account can fire after another account has
 * signed in on a second tab; the route refuses that with 409 instead
 * of writing one person's collections into another's account.
 */

const MAX_COLLECTIONS = 100
const MAX_EVENTS = 500
const MAX_BODY_CHARS = 4_000_000

type CleanEvent = {
  id: string
  title: string
  date: string
  time: string | null
  venueName: string
  suburb: string | null
  city: string | null
  category: string | null
  imageUrl: string | null
  isFree: boolean
  price: string | null
  href: string | null
}

const str = (v: unknown, max: number): string | null => (typeof v === 'string' ? v.slice(0, max) : null)

function cleanEvent(raw: unknown): CleanEvent | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  const id = str(e.id, 120)
  const title = str(e.title, 300)
  const date = str(e.date, 10)
  const venueName = str(e.venueName, 200)
  if (!id || !title || !date || venueName === null) return null
  return {
    id,
    title,
    date,
    time: str(e.time, 40),
    venueName,
    suburb: str(e.suburb, 120),
    city: str(e.city, 60),
    category: str(e.category, 60),
    imageUrl: str(e.imageUrl, 1000)?.trim() || null,
    isFree: e.isFree === true,
    price: str(e.price, 80),
    href: str(e.href, 500),
  }
}

/**
 * Strict on purpose: an oversized or malformed collection is refused
 * whole (400) rather than silently truncated, so the client keeps its
 * queued copy instead of losing events it believes were saved.
 */
function cleanCollection(raw: unknown): { id: string; name: string; events: CleanEvent[] } | null {
  if (!raw || typeof raw !== 'object') return null
  const c = raw as Record<string, unknown>
  const id = str(c.id, 80)
  const name = typeof c.name === 'string' ? c.name.trim().slice(0, 80) : ''
  if (!id || !name || !Array.isArray(c.events) || c.events.length > MAX_EVENTS) return null
  const events: CleanEvent[] = []
  for (const rawEvent of c.events) {
    const clean = cleanEvent(rawEvent)
    if (!clean) return null
    events.push(clean)
  }
  return { id, name, events }
}

async function list(userId: string) {
  try {
    const rows = await prisma.userCollection.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    })
    return NextResponse.json({
      available: true,
      collections: rows.map((row) => ({
        id: row.id,
        name: row.name,
        events: Array.isArray(row.events) ? row.events : [],
        updatedAt: row.updatedAt.getTime(),
      })),
    })
  } catch (err) {
    console.error('Collections list failed:', err)
    return NextResponse.json({ available: false, collections: [] })
  }
}

export async function GET(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const owner = new URL(req.url).searchParams.get('owner')
  if (owner !== me.id) return NextResponse.json({ error: 'stale-owner', available: false, collections: [] }, { status: 409 })
  return list(me.id)
}

/**
 * One change at a time, like /api/me/saved: { collection } upserts a whole
 * collection (its snapshot array rides along), { deleteId } removes one.
 * A bulk list import is refused for the same reason saved refuses it —
 * it could carry one account's data into another's.
 */
export async function POST(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  // Streaming char cap: the limit is a character count (the stored
  // snapshot's size rule), preserved exactly — declared oversize
  // refused sight-unseen, chars counted while streaming and aborted
  // past the max, parse only on a body known to fit. A plain byte
  // cap at 3x would have loosened this to a 12 MB ASCII body.
  const capped = await readJsonBodyCharCapped(req, MAX_BODY_CHARS)
  if (!capped.ok && capped.tooLarge) return NextResponse.json({ error: 'That collection is too large.' }, { status: 413 })
  const b = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as Record<string, unknown>
  if (b?.ownerId !== me.id) {
    return NextResponse.json({ error: 'stale-owner' }, { status: 409 })
  }
  if (Array.isArray(b?.collections)) {
    return NextResponse.json({ error: 'Save one collection at a time.' }, { status: 400 })
  }
  try {
    if (typeof b?.deleteId === 'string' && b.deleteId) {
      await prisma.userCollection.deleteMany({ where: { userId: me.id, id: b.deleteId.slice(0, 80) } })
      return NextResponse.json({ ok: true })
    }
    const clean = cleanCollection(b?.collection)
    if (!clean) return NextResponse.json({ error: 'That collection could not be saved.' }, { status: 400 })
    const existing = await prisma.userCollection.findUnique({
      where: { userId_id: { userId: me.id, id: clean.id } },
      select: { id: true },
    })
    if (!existing) {
      const count = await prisma.userCollection.count({ where: { userId: me.id } })
      if (count >= MAX_COLLECTIONS) return NextResponse.json({ error: 'Collection limit reached.' }, { status: 400 })
    }
    await prisma.userCollection.upsert({
      where: { userId_id: { userId: me.id, id: clean.id } },
      create: { userId: me.id, id: clean.id, name: clean.name, events: clean.events },
      update: { name: clean.name, events: clean.events },
    })
    return NextResponse.json({ ok: true })
  } catch (err) {
    console.error('Collections write failed:', err)
    return NextResponse.json({ ok: false, unavailable: true }, { status: 503 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
