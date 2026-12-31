import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { friendsGoing } from '@/lib/social'
import { getSessionUser } from '@/lib/session'
import { boardArgsFromSearch, getBoardFeed } from '@/lib/board-feed'
import { liveBoostEventIds } from '@/lib/sponsorship-store'
import { hasSessionCookie, PRIVATE_NO_STORE, PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS, publicCacheHeaders } from '@/lib/http-cache'

export async function GET(request: NextRequest) {
  try {
    const args = boardArgsFromSearch(request.nextUrl.searchParams)
    const signedIn = hasSessionCookie(request.cookies.getAll())
    const board = await getBoardFeed(args)
    const me = signedIn ? await getSessionUser().catch(() => null) : null
    const ids = board.events.map((e) => e.id)
    const [friends, mine, saveRows] = await Promise.all([
      me && ids.length ? friendsGoing(me.id, ids) : Promise.resolve({} as Record<string, string[]>),
      me && ids.length ? prisma.attendance.findMany({ where: { userId: me.id, eventId: { in: ids } }, select: { eventId: true } }) : Promise.resolve([]),
      // One aggregate query for the whole page of events (R-49): real
      // SavedEvent counts, attached as saveCount. Never per-card queries.
      ids.length ? prisma.savedEvent.groupBy({ by: ['eventId'], where: { eventId: { in: ids } }, _count: { _all: true } }) : Promise.resolve([]),
    ])
    const going = new Set(mine.map((m) => m.eventId))
    const savesById = new Map(saveRows.map((r) => [r.eventId, r._count._all]))
    const boosts = await liveBoostEventIds(ids)
    const body = {
      events: board.events.map((e) => ({ ...e, friendsGoing: friends[e.id] ?? [], going: going.has(e.id), saveCount: savesById.get(e.id) ?? 0, sponsored: boosts.has(e.id) || !!e.promoTier })),
      total: board.total,
      // The map chip's scope counts (audit v2 H8): pinned / stated
      // total / unpinned for this exact query, from the feed's full
      // gathered set — null when the scan did not gather the whole set.
      mapCounts: board.mapCounts,
      // The same counts on the ended-shown basis (audit v3 B02b), so
      // the map chip can state the List's total when the board's
      // "Show ended" toggle is on. Null under the same condition.
      mapCountsWithEnded: board.mapCountsWithEnded,
      // total is an exact shaped count only when totalExact; in page mode
      // it is a lower bound (see board-feed), so totalPages then only
      // claims the pages known to exist instead of a derived page count.
      totalExact: board.totalExact,
      searchWordsTruncated: board.searchWordsTruncated,
      scanTruncated: board.scanTruncated,
      endedTotal: board.endedTotal,
      endedTotalExact: board.endedTotalExact,
      page: args.page,
      // Empty-page stop (RED 800 L-e): a page past the first
      // that served nothing never claims a further page, so a
      // capped/partial gather cannot paginate forever.
      totalPages: board.totalExact
        ? Math.max(1, Math.ceil(board.total / args.limit))
        : args.page + (board.hasMore && (args.page === 1 || board.events.length > 0) ? 1 : 0),
    }
    return NextResponse.json(body, { headers: me ? PRIVATE_NO_STORE : publicCacheHeaders(PUBLIC_S_MAXAGE_SECONDS, PUBLIC_SWR_SECONDS) })
  } catch (err: any) {
    console.error('Error fetching events:', err?.message)
    return NextResponse.json({ events: [], total: 0, mapCounts: null, page: 1, totalPages: 0 }, { status: 500 })
  }
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD', 'cache-control': 'no-store' } })
}
