import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { readJsonBodyCharCapped } from '@/lib/request-body'
import { safeHttpUrl } from '@/lib/safe-url'
import { judgeCollectionSnapshots, makeSnapshotJudge, SNAPSHOT_EVENT_SELECT, SNAPSHOT_LOCAL_SELECT } from '@/lib/snapshot-judge'
import { isDateStr, isTimeStr } from '@/lib/local-shared'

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
  const id = typeof e.id === 'string' && /^[\w-]{1,120}$/.test(e.id) ? e.id : null
  const title = str(e.title, 300)
  const date = isDateStr(e.date) ? e.date : null
  const venueName = str(e.venueName, 200)
  if (!id || !title || !date || venueName === null) return null
  if (e.time != null && !isTimeStr(e.time)) return null
  if (e.isFree != null && typeof e.isFree !== 'boolean') return null
  return {
    id,
    title,
    date,
    time: isTimeStr(e.time) ? e.time : null,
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
  const id = typeof c.id === 'string' && /^[\w-]{1,80}$/.test(c.id) ? c.id : null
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
 * Snapshot re-judge (RED #788 M8, rebuilt RED #789 M-D): every
 * snapshot is rebuilt from the live row's public fields on
 * read/write; pulled/cancelled/duplicate/held-back and unknown
 * ids — local included — fail closed to a tombstone. A lookup
 * error tombstones rather than trusting stored fields.
 */
type CollectionsDeps = {
  getSessionUser: typeof getSessionUser
  prisma: typeof prisma
}
const defaultDeps: CollectionsDeps = { getSessionUser, prisma }

async function rejudge(events: CleanEvent[], deps: CollectionsDeps = defaultDeps): Promise<CleanEvent[]> {
  // Transient lookup failure propagates (RED #790 M3): callers
  // answer unavailable / 503 and never overwrite stored snapshots
  // with tombstones minted from an outage.
  if (!events.length) return events
  const ids = [...new Set(events.map((e) => e.id))].slice(0, MAX_EVENTS)
  const [rows, locals] = await Promise.all([
    deps.prisma.event.findMany({ where: { id: { in: ids } }, select: SNAPSHOT_EVENT_SELECT }),
    deps.prisma.localListing.findMany({ where: { id: { in: ids } }, select: SNAPSHOT_LOCAL_SELECT }),
  ])
  return judgeCollectionSnapshots(events, rows as never, locals as never)
}

async function list(userId: string, deps: CollectionsDeps = defaultDeps, offset = 0) {
  try {
    const rows = await deps.prisma.userCollection.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      // Paged list (RED 793 H3): a large account pages through
      // 10-collection pages (max 500 snapshots each, inside the
      // list budget) instead of wedging on one truncated read.
      skip: offset,
      take: 11,
    })
    // One judge lookup for the whole list (RED 791 M3), maps
    // built once, total snapshots bounded: per-collection
    // rejudge was up to 101 collections x 2 queries.
    const MAX_LIST_EVENTS = 5000
    let budget = MAX_LIST_EVENTS
    let listTruncated = false
    const hasMore = rows.length > 10
    const cleaned = rows.slice(0, 10).map((row) => {
      const stored = Array.isArray(row.events) ? row.events : []
      if (stored.length > MAX_EVENTS) listTruncated = true
      const events = stored.slice(0, MAX_EVENTS)
        .map(cleanEvent).filter((e): e is CleanEvent => !!e)
      if (events.length < Math.min(stored.length, MAX_EVENTS)) listTruncated = true
      const kept = events.slice(0, Math.max(budget, 0))
      if (kept.length < events.length) listTruncated = true
      budget -= kept.length
      return { row, events: kept }
    })
    const ids = [...new Set(cleaned.flatMap((c) => c.events.map((e) => e.id)))]
    const [liveRows, liveLocals] = ids.length ? await Promise.all([
      deps.prisma.event.findMany({ where: { id: { in: ids } }, select: SNAPSHOT_EVENT_SELECT }),
      deps.prisma.localListing.findMany({ where: { id: { in: ids } }, select: SNAPSHOT_LOCAL_SELECT }),
    ]) : [[], []]
    const judgeOne = makeSnapshotJudge(liveRows as never, liveLocals as never)
    const collections = cleaned.map(({ row, events }) => ({
      id: row.id,
      name: row.name,
      events: events.map(judgeOne),
      updatedAt: row.updatedAt.getTime(),
    }))
    return NextResponse.json({ available: true, collections, truncated: hasMore, incomplete: listTruncated, nextOffset: hasMore ? offset + 10 : null })
  } catch (err) {
    console.error('Collections list failed:', err)
    return NextResponse.json({ available: false, collections: [] })
  }
}

export async function handleCollectionsGet(req: Request, deps: CollectionsDeps = defaultDeps) {
  const { getSessionUser } = deps
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const owner = new URL(req.url).searchParams.get('owner')
  if (owner !== me.id) return NextResponse.json({ error: 'stale-owner', available: false, collections: [] }, { status: 409 })
  const offsetRaw = Number(new URL(req.url).searchParams.get('offset') ?? 0)
  const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 && offsetRaw <= 100_000 ? offsetRaw : 0
  return list(me.id, deps, offset)
}

export async function GET(req: Request) {
  return handleCollectionsGet(req)
}

/**
 * One change at a time, like /api/me/saved: { collection } upserts a whole
 * collection (its snapshot array rides along), { deleteId } removes one.
 * A bulk list import is refused for the same reason saved refuses it —
 * it could carry one account's data into another's.
 */
export async function handleCollectionsPost(req: Request, deps: CollectionsDeps = defaultDeps) {
  const { getSessionUser } = deps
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
      if (!/^[\w-]{1,80}$/.test(b.deleteId)) return NextResponse.json({ error: 'That collection could not be saved.' }, { status: 400 })
      await deps.prisma.userCollection.deleteMany({ where: { userId: me.id, id: b.deleteId } })
      return NextResponse.json({ ok: true })
    }
    const clean = cleanCollection(b?.collection)
    if (!clean) return NextResponse.json({ error: 'That collection could not be saved.' }, { status: 400 })
    const existing = await deps.prisma.userCollection.findUnique({
      where: { userId_id: { userId: me.id, id: clean.id } },
      select: { id: true },
    })
    if (!existing) {
      const count = await deps.prisma.userCollection.count({ where: { userId: me.id } })
      if (count >= MAX_COLLECTIONS) return NextResponse.json({ error: 'Collection limit reached.' }, { status: 400 })
    }
    const judged = await rejudge(clean.events, deps)
    await deps.prisma.userCollection.upsert({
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

export async function POST(req: Request) {
  return handleCollectionsPost(req)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
