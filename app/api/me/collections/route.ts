import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { readJsonBodyCharCapped } from '@/lib/request-body'
import { safeHttpUrl } from '@/lib/safe-url'
import { PUBLIC_JUDGEMENT_SELECT, savedRowTombstoned } from '@/lib/community-shared'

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
    imageUrl: safeHttpUrl(str(e.imageUrl, 1000)),
    isFree: e.isFree === true,
    price: str(e.price, 80),
    href: (() => { const h = str(e.href, 500)?.trim(); return h && /^\/(events|local)\//.test(h) && !h.includes('\\') ? h : null })(),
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

/**
 * Snapshot re-judge (RED #788 M8): a stored snapshot is re-judged
 * against the live row on every read/write — a listing pulled,
 * cancelled, duplicated or held back since it was collected
 * collapses to a tombstone snapshot; unknown ids keep only
 * their id/date with href/image stripped.
 */
async function rejudge(events: CleanEvent[]): Promise<CleanEvent[]> {
  if (!events.length) return events
  const rows = await prisma.event.findMany({
    where: { id: { in: events.map((e) => e.id) } },
    select: { id: true, ...PUBLIC_JUDGEMENT_SELECT },
  }).catch(() => [])
  const byId = new Map(rows.map((row) => [row.id, row]))
  return events.map((event) => {
    const row = byId.get(event.id)
    if (row && !savedRowTombstoned(row)) return event
    if (!row && event.href?.startsWith('/local/')) return event
    return { ...event, title: 'Listing no longer available', venueName: '', suburb: null, city: null, category: null, imageUrl: null, price: null, href: null }
  })
}

async function list(userId: string) {
  try {
    const rows = await prisma.userCollection.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
    })
    const collections = await Promise.all(rows.map(async (row) => ({
      id: row.id,
      name: row.name,
      events: await rejudge((Array.isArray(row.events) ? row.events : []).map(cleanEvent).filter((e): e is CleanEvent => !!e)),
      updatedAt: row.updatedAt.getTime(),
    })))
    return NextResponse.json({ available: true, collections })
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
    const judged = await rejudge(clean.events)
    await prisma.userCollection.upsert({
      where: { userId_id: { userId: me.id, id: clean.id } },
      create: { userId: me.id, id: clean.id, name: clean.name, events: judged },
      update: { name: clean.name, events: judged },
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
