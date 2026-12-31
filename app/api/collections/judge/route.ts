import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { decodeCollectionLink, snapshotStatusHeld } from '@/lib/collection-link'
import { titleHeldBack } from '@/lib/community-shared'
import { isDateStr, isTimeStr } from '@/lib/local-shared'
import { readJsonBodyCapped } from '@/lib/request-body'
import { judgeCollectionSnapshots, SNAPSHOT_EVENT_SELECT, SNAPSHOT_LOCAL_SELECT, type CollectionSnapshot } from '@/lib/snapshot-judge'
import { COLLECTIONS_JUDGE_LIMIT_PER_MINUTE, PUBLIC_WINDOW_MINUTE_MS, publicRateLimitResponse, takePublicIpLimit } from '@/lib/public-rate-limit'

export const dynamic = 'force-dynamic'

const MAX_COLLECTIONS = 100
const MAX_EVENTS = 500
const MAX_TOTAL_EVENTS = 500
const MAX_BODY_BYTES = 256_000

const invalidPlaceholder = (): CollectionSnapshot => ({
  id: 'invalid-snapshot', title: '', date: '1970-01-01', time: null, venueName: '',
  suburb: null, city: null, category: null, imageUrl: null, isFree: false, price: null, href: null,
})

function cleanSnapshot(raw: unknown): CollectionSnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const e = raw as Record<string, unknown>
  if (typeof e.id !== 'string' || !/^[\w-]{1,128}$/.test(e.id) || !isDateStr(e.date)) return null
  const str = (v: unknown, max: number) => typeof v === 'string' ? v.slice(0, max) : null
  // Held status variants collapse before judging; live judge is final.
  const held = snapshotStatusHeld(e) || titleHeldBack(typeof e.title === 'string' ? e.title : '')
  return {
    id: held ? 'held-back-snapshot' : e.id,
    title: str(e.title, 300) ?? '', date: e.date,
    time: isTimeStr(e.time) ? e.time : null, venueName: str(e.venueName, 200) ?? '',
    suburb: str(e.suburb, 120), city: str(e.city, 80), category: str(e.category, 80),
    imageUrl: null, isFree: e.isFree === true, price: str(e.price, 80), href: null,
  }
}

/**
 * Live judge door for share-link and guest snapshots (RED #790 M4):
 * incoming snapshots are rebuilt from live public rows before the
 * client renders or saves them. Unknown/held ids tombstone; a
 * lookup failure answers unavailable and the client hides rather
 * than rendering raw snapshot fields.
 */
export async function POST(req: Request) {
  // Unauthenticated DB lookup door (RED 791 M4): per-IP rate
  // limit, tighter body cap, total ids cap below.
  const limit = await takePublicIpLimit(req, 'collections-judge', [{ limit: COLLECTIONS_JUDGE_LIMIT_PER_MINUTE, windowMs: PUBLIC_WINDOW_MINUTE_MS, label: 'minute' }])
  if (!limit.allowed) return publicRateLimitResponse('Too many requests', limit.retryAfterSec)
  const capped = await readJsonBodyCapped(req, MAX_BODY_BYTES)
  if (!capped.ok) return NextResponse.json({ available: false }, { status: capped.tooLarge ? 413 : 400, headers: { 'cache-control': 'no-store' } })
  const body = (capped.value && typeof capped.value === 'object' ? capped.value : {}) as Record<string, unknown>
  let collections: { id: string; name: string; events: CollectionSnapshot[]; updatedAt?: number }[] = []
  let droppedCollections = 0
  let invalidEvents = 0
  if (typeof body.token === 'string') {
    // Token cap before decode (RED 795 Low).
    if (body.token.length > 200_000) return NextResponse.json({ available: false, error: 'token-too-large' }, { status: 413, headers: { 'cache-control': 'no-store' } })
    const decoded = decodeCollectionLink(body.token)
    if (!decoded) return NextResponse.json({ available: false }, { status: 400, headers: { 'cache-control': 'no-store' } })
    if (decoded.events.length > MAX_TOTAL_EVENTS) return NextResponse.json({ available: false, error: 'too-many-events', totalEvents: decoded.events.length }, { status: 413, headers: { 'cache-control': 'no-store' } })
    const cleanedToken = decoded.events.map(cleanSnapshot)
    invalidEvents += cleanedToken.filter((e) => !e).length
    collections = [{ id: 'shared', name: decoded.name, events: cleanedToken.map((e) => e ?? invalidPlaceholder()) }]
  } else if (Array.isArray(body.collections)) {
    if (body.collections.length > MAX_COLLECTIONS) return NextResponse.json({ available: false }, { status: 413, headers: { 'cache-control': 'no-store' } })
    collections = body.collections.flatMap((raw) => {
      if (!raw || typeof raw !== 'object') { droppedCollections += 1; return [] }
      const c = raw as Record<string, unknown>
      // No truncated-id alignment (RED 793 H4): an id that
      // cannot ride whole drops the collection and says so.
      if (typeof c.id !== 'string' || !/^[\w-]{1,80}$/.test(c.id) || typeof c.name !== 'string' || !Array.isArray(c.events)) { droppedCollections += 1; return [] }
      // No silent slice (RED 792 Low): an oversized collection
      // refuses whole (413 below via the total) so the client
      // splits and retries instead of losing the tail.
      if (c.events.length > MAX_EVENTS) return [{ id: c.id, name: 'Collection', events: Array.from({ length: MAX_TOTAL_EVENTS + 1 }, () => cleanSnapshot({ id: 'oversized', date: '1970-01-01' })!), updatedAt: 0 }]
      const cleanedEvents = c.events.map(cleanSnapshot)
      invalidEvents += cleanedEvents.filter((e) => !e).length
      // Invalid events tombstone in place (RED 795 H4): a
      // placeholder keeps every later event at its own index.
      return [{ id: c.id, name: titleHeldBack(c.name) ? 'Collection' : c.name.slice(0, 80),
        events: cleanedEvents.map((e) => e ?? invalidPlaceholder()),
        updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : 0 }]
    })
  } else {
    return NextResponse.json({ available: false }, { status: 400, headers: { 'cache-control': 'no-store' } })
  }
  const total = collections.reduce((n, c) => n + c.events.length, 0)
  if (total > MAX_TOTAL_EVENTS) return NextResponse.json({ available: false }, { status: 413, headers: { 'cache-control': 'no-store' } })
  const ids = [...new Set(collections.flatMap((c) => c.events.map((e) => e.id)))]
  try {
    const [rows, locals] = await Promise.all([
      prisma.event.findMany({ where: { id: { in: ids } }, select: SNAPSHOT_EVENT_SELECT }),
      prisma.localListing.findMany({ where: { id: { in: ids } }, select: SNAPSHOT_LOCAL_SELECT }),
    ])
    const judged = collections.map((c) => ({ ...c, events: judgeCollectionSnapshots(c.events, rows as never, locals as never) }))
    return NextResponse.json({ available: true, collections: judged, collection: judged[0] ?? null, droppedCollections, invalidEvents },
      { headers: { 'cache-control': 'private, no-store' } })
  } catch (err) {
    console.error('Collection judge failed:', err)
    return NextResponse.json({ available: false }, { status: 503, headers: { 'cache-control': 'no-store' } })
  }
}

export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'POST', 'cache-control': 'no-store' } })
}
