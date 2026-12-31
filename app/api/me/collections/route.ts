import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { readJsonBodyCharCapped } from '@/lib/request-body'
import { safeHttpUrl } from '@/lib/safe-url'
import { judgeCollectionSnapshots, makeSnapshotJudge, SNAPSHOT_EVENT_SELECT, SNAPSHOT_LOCAL_SELECT } from '@/lib/snapshot-judge'
import { isDateStr, isTimeStr } from '@/lib/local-shared'
import { canonicalJson } from '@/lib/canonical-json'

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

type PageCursor = { u: number; c: number; i: string; b: number; t?: number }
/** Client-stamp sanity bound (RED 797 H1): a stamp further in
 * the future than a small clock-skew allowance is refused, so
 * a future-dated upsert/delete can never overwrite/remove a
 * newer server row. */
export const COLLECTIONS_CLOCK_SKEW_MS = 5 * 60_000
const stampWithinSkew = (at: number) => at <= Date.now() + COLLECTIONS_CLOCK_SKEW_MS
const encodeCursor = (row: { updatedAt: Date; createdAt?: Date; id: string }, bound: number, total?: number) =>
  Buffer.from(JSON.stringify({ u: row.updatedAt.getTime(), c: row.createdAt?.getTime() ?? row.updatedAt.getTime(), i: row.id, b: bound, ...(total !== undefined ? { t: total } : {}) })).toString('base64url')
function decodeCursor(raw: string | null): PageCursor | null {
  if (!raw || raw.length > 512) return null
  try {
    const v = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<PageCursor>
    if (!Number.isFinite(v.u) || !Number.isFinite(v.c) || typeof v.i !== 'string' || !/^[\w-]{1,80}$/.test(v.i)) return null
    // Legacy cursors carry no snapshot bound: their page time
    // is the bound, so a shifted set still signals incomplete.
    const bound = Number.isFinite(v.b) ? v.b as number : v.u as number
    // Crafted future cursor (RED 797 M-c): a bound past the
    // skew allowance would page a set that does not exist yet.
    if (!stampWithinSkew(bound) || !stampWithinSkew(v.u as number)) return null
    return { u: v.u as number, c: v.c as number, i: v.i, b: bound, ...(Number.isFinite(v.t) ? { t: v.t as number } : {}) }
  } catch { return null }
}

async function list(userId: string, deps: CollectionsDeps = defaultDeps, offset = 0, cursor: PageCursor | null = null) {
  try {
    // Cursor paging (RED 795 H3): keyset on the sort tuple, so
    // a concurrent edit cannot shift rows between pages into
    // duplicates or gaps the way offset paging did. Offset is
    // still accepted for older clients.
    // Snapshot bound (RED 796 H-C): paging sorts by mutable
    // updatedAt, so a row edited mid-sync jumps ahead of the
    // cursor and would be missed silently. Every page is
    // bounded to rows as of the first page's bound, and any
    // row edited past the bound during the sync sets
    // incomplete — the client keeps its cache and re-syncs
    // instead of overwriting with a set that shifted.
    const bound = cursor?.b ?? Date.now()
    if (!stampWithinSkew(bound)) {
      return NextResponse.json({ error: 'invalid-cursor', available: false, collections: [] }, { status: 400 })
    }
    // Total at the bound (RED 797 M-c): recorded on the first
    // page and carried in the cursor, so a mid-sync DELETION
    // (invisible to an updatedAt>bound count) shifts the total
    // and signals incomplete instead of silently dropping a row
    // from the client's cache overwrite.
    let totalAtBound = cursor?.t
    let totalFailed = false
    if (totalAtBound === undefined && !cursor) {
      // Fail closed (RED 798 M4): a first-page total failure
      // silently disabled mid-sync deletion detection. Like
      // cursor pages, it is incomplete — never a clean set.
      try {
        totalAtBound = await deps.prisma.userCollection.count({
          where: { userId, updatedAt: { lte: new Date(bound) } },
        })
      } catch { totalFailed = true }
    }
    const cursorWhere = cursor ? {
      OR: [
        { updatedAt: { lt: new Date(cursor.u) } },
        { updatedAt: new Date(cursor.u), createdAt: { lt: new Date(cursor.c) } },
        { updatedAt: new Date(cursor.u), createdAt: new Date(cursor.c), id: { gt: cursor.i } },
      ],
    } : {}
    const rows = await deps.prisma.userCollection.findMany({
      where: { userId, updatedAt: { lte: new Date(bound) }, ...cursorWhere },
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
      skip: cursor ? 0 : offset,
      take: 11,
    })
    // Page payload bound (RED 795 H3): at most 10 collections,
    // 500 snapshots and ~512KB of snapshot JSON per page, at
    // least one collection however large it is.
    const MAX_PAGE_EVENTS = 500
    const MAX_PAGE_BYTES = 512_000
    let budget = MAX_PAGE_EVENTS
    let byteBudget = MAX_PAGE_BYTES
    let listTruncated = false
    // Per-collection quarantine (RED 796 H-C): one malformed
    // stored snapshot quarantines ITS collection (cleaned
    // events ride, flagged) instead of setting incomplete
    // forever and wedging every sync/drain. Recovery: the
    // client keeps its local copy of a quarantined collection
    // and the next whole-collection upsert repairs the row.
    const quarantined: string[] = []
    const cleaned: { row: (typeof rows)[number]; events: CleanEvent[]; quarantined: boolean }[] = []
    for (const row of rows.slice(0, 10)) {
      const stored = Array.isArray(row.events) ? row.events : []
      let rowQuarantined = false
      if (!Array.isArray(row.events)) rowQuarantined = true
      // Oversized stored collection (RED 797 M-c): quarantine
      // THIS collection with its first MAX_EVENTS snapshots
      // riding, instead of incomplete:true forever wedging
      // every sync. Recovery: the client keeps its local copy
      // (quarantine path) and the next whole-collection upsert
      // at or under the cap repairs the row. Declared state
      // (RED 800 L-f): until that repair — a merge that fits
      // under the cap, or an explicit acknowledge dropping
      // the tail — the row stays quarantined on every read
      // and the tail is invisible to a fresh device; the
      // storedEventCount + quarantined flag are the signal,
      // and the client surfaces a sync issue on a signalled
      // merge-over-cap refusal prompting that choice.
      if (stored.length > MAX_EVENTS) rowQuarantined = true
      const events = stored.slice(0, MAX_EVENTS)
        .map(cleanEvent).filter((e): e is CleanEvent => !!e)
      if (events.length < Math.min(stored.length, MAX_EVENTS)) rowQuarantined = true
      const bytes = JSON.stringify(events).length + row.name.length + 64
      if (cleaned.length && (events.length > budget || bytes > byteBudget)) break
      budget -= events.length
      byteBudget -= bytes
      if (rowQuarantined) quarantined.push(row.id)
      cleaned.push({ row, events, quarantined: rowQuarantined })
    }
    // Shift detection: rows edited/created past the bound
    // while paging mean this set is not the whole account.
    let shifted = false
    if (cursor) {
      // Fail closed (RED 797 M-c): a shift-count error is
      // incomplete, never a clean set.
      try {
        const moved = await deps.prisma.userCollection.count({
          where: { userId, updatedAt: { gt: new Date(bound) } },
        })
        shifted = moved > 0
        if (totalAtBound !== undefined) {
          const nowTotal = await deps.prisma.userCollection.count({
            where: { userId, updatedAt: { lte: new Date(bound) } },
          })
          if (nowTotal !== totalAtBound) shifted = true
        }
      } catch { shifted = true }
    }
    const hasMore = rows.length > cleaned.length
    const ids = [...new Set(cleaned.flatMap((c) => c.events.map((e) => e.id)))]
    const [liveRows, liveLocals] = ids.length ? await Promise.all([
      deps.prisma.event.findMany({ where: { id: { in: ids } }, select: SNAPSHOT_EVENT_SELECT }),
      deps.prisma.localListing.findMany({ where: { id: { in: ids } }, select: SNAPSHOT_LOCAL_SELECT }),
    ]) : [[], []]
    const judgeOne = makeSnapshotJudge(liveRows as never, liveLocals as never)
    const collections = cleaned.map(({ row, events, quarantined: rowQuarantined }) => ({
      id: row.id,
      name: row.name,
      events: events.map(judgeOne),
      updatedAt: row.updatedAt.getTime(),
      // Quarantine contract (RED 798 L3): the stored count
      // rides so a fresh device knows its copy is truncated
      // and signals that on upsert instead of dropping the tail.
      // Honest stored count (RED 799 L2): non-array storage
      // has no count — null says unknown, never the cleaned
      // length dressed as the stored length.
      ...(rowQuarantined ? { quarantined: true, storedEventCount: Array.isArray(row.events) ? row.events.length : null } : {}),
    }))
    const last = cleaned[cleaned.length - 1]?.row
    return NextResponse.json({
      available: true, collections, truncated: hasMore,
      incomplete: listTruncated || shifted || totalFailed,
      quarantined,
      nextOffset: hasMore ? offset + cleaned.length : null,
      nextCursor: hasMore && last ? encodeCursor(last, bound, totalAtBound) : null,
    })
  } catch (err) {
    console.error('Collections list failed:', err instanceof Error ? err.name : 'unknown')
    return NextResponse.json({ available: false, collections: [] })
  }
}

export async function handleCollectionsGet(req: Request, deps: CollectionsDeps = defaultDeps) {
  const { getSessionUser } = deps
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const params = new URL(req.url).searchParams
  const owner = params.get('owner')
  if (owner !== me.id) return NextResponse.json({ error: 'stale-owner', available: false, collections: [] }, { status: 409 })
  const offsetRaw = Number(params.get('offset') ?? 0)
  const offset = Number.isInteger(offsetRaw) && offsetRaw >= 0 && offsetRaw <= 100_000 ? offsetRaw : 0
  const cursor = decodeCursor(params.get('cursor'))
  if (params.has('cursor') && !cursor) {
    return NextResponse.json({ error: 'invalid-cursor', available: false, collections: [] }, { status: 400 })
  }
  return list(me.id, deps, offset, cursor)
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
      if (!/^[\w-]{1,80}$/.test(b.deleteId)) return NextResponse.json({ error: 'That collection could not be saved.', code: 'invalid_delete' }, { status: 400 })
      // Version-checked delete (RED 795 H3): a delete queued
      // before a newer edit on another device does not remove
      // that edit; the newer version wins and the op retires.
      const deleteAt = typeof b.deleteUpdatedAt === 'number' && Number.isFinite(b.deleteUpdatedAt) && b.deleteUpdatedAt > 0 ? b.deleteUpdatedAt : null
      // Unstamped delete (RED 796 H-C): a legacy delete with no
      // version cannot remove a stamped server row — the newer
      // edit wins and the op retires as stale.
      // Skew-edge delete cap (RED 798 M4): a stamp at the +5min
      // skew edge must not delete edits made minutes after the
      // delete was queued; the effective stamp caps at
      // server-now, like the stored upsert token (RED 799 L3
      // removed the +1s epsilon both caps carried).
      const effectiveDeleteAt = deleteAt ? Math.min(deleteAt, Date.now()) : null
      const deleted = effectiveDeleteAt && stampWithinSkew(deleteAt as number) ? await deps.prisma.userCollection.deleteMany({
        where: { userId: me.id, id: b.deleteId, updatedAt: { lte: new Date(effectiveDeleteAt) } },
      }) : { count: 0 }
      if (deleted.count === 0) {
        const still = await deps.prisma.userCollection.findUnique({
          where: { userId_id: { userId: me.id, id: b.deleteId } }, select: { id: true },
        }).catch(() => null)
        if (still) return NextResponse.json({ ok: true, stale: true, code: 'stale_delete' })
      }
      return NextResponse.json({ ok: true })
    }
    const clean = cleanCollection(b?.collection)
    if (!clean) return NextResponse.json({ error: 'That collection could not be saved.', code: 'invalid_collection' }, { status: 400 })
    const clientAtRaw = typeof (b.collection as Record<string, unknown>)?.updatedAt === 'number'
      ? (b.collection as Record<string, unknown>).updatedAt as number : null
    const clientAt = clientAtRaw && Number.isFinite(clientAtRaw) && clientAtRaw > 0 ? clientAtRaw : null
    const judged = await rejudge(clean.events, deps)
    // Atomic version-checked write (RED 796 H-C): the write is
    // a compare-and-swap on the exact updatedAt read before it
    // — a newer edit landing during rejudge changes updatedAt,
    // the CAS matches nothing, and the stale upsert is refused
    // instead of overwriting. An unstamped (legacy, clientAt
    // 0/missing) upsert cannot overwrite a stamped row whose
    // content differs. An identical retry passes without a
    // write. Create races resolve through the same CAS once.
    for (let attempt = 0; attempt < 2; attempt++) {
      const existing = await deps.prisma.userCollection.findUnique({
        where: { userId_id: { userId: me.id, id: clean.id } },
        select: { id: true, name: true, events: true, updatedAt: true },
      })
      if (existing) {
        // Identical retry compares against the JUDGED form the
        // server stored (RED 797 M-c): an unstamped retry of a
        // collection whose snapshots were judged/redacted on
        // write is identical, not a stale overwrite.
        // Canonical comparison (RED 798 M3): stored events are
        // jsonb key-reordered; stringify order is not identity.
        const identical = existing.name === clean.name
          && (canonicalJson(existing.events) === canonicalJson(judged)
            || canonicalJson(existing.events) === canonicalJson(clean.events))
        if (identical) return NextResponse.json({ ok: true })
        if (!clientAt || !stampWithinSkew(clientAt) || existing.updatedAt.getTime() > clientAt) {
          return NextResponse.json({ error: 'A newer version exists.', code: 'stale_version' }, { status: 409 })
        }
        if (existing.updatedAt.getTime() === clientAt) {
          // Equal-stamp different content (RED 797 H1): never a
          // silent win. Deterministic tie-break on the judged
          // content hash order — the greater form wins, the
          // lesser is refused stale, on every device alike.
          const incoming = canonicalJson({ name: clean.name, events: judged })
          const stored = canonicalJson({ name: existing.name, events: existing.events })
          if (incoming <= stored) {
            return NextResponse.json({ error: 'A newer version exists.', code: 'stale_version' }, { status: 409 })
          }
        }
        // Explicit version token (RED 797 H1): the CAS write
        // SETS updatedAt — never resting on Prisma @updatedAt
        // firing for a bulk updateMany. The token is the
        // bounded client stamp (so a commit queued during
        // another tab's drain, stamped later, still wins),
        // advanced past the prior token on a tie-break win.
        // Quarantined-tail guard (RED 798 L3): a stored
        // collection past the cap rides truncated to a fresh
        // device; its first whole-collection upsert must not
        // drop the tail. Contract: the client signals
        // quarantinedTruncated and the server merge-preserves
        // the stored tail (judged) behind the incoming events;
        // without the signal the upsert is refused unless the
        // client explicitly acknowledges the truncation.
        const storedEvents = Array.isArray(existing.events) ? existing.events : []
        let writeEvents = judged
        // Quarantine guard, all classes (RED 799 L2): oversized
        // stored tail, malformed stored snapshots at any size,
        // and non-array storage. An un-signalled upsert would
        // silently drop stored events the client never saw, so
        // it is refused; the client derives the signal from
        // its guard read's quarantined list. Signalled: an
        // oversized tail merge-preserves (below); malformed /
        // non-array storage writes the incoming cleaned copy —
        // the signal is the client's acknowledgement that its
        // cleaned copy is the basis, and the malformed rows
        // (unrenderable, unjudgeable) drop explicitly, never
        // silently. acknowledgeQuarantinedTruncation drops an
        // oversized tail explicitly instead of preserving it.
        const storedMalformed = !Array.isArray(existing.events)
          || storedEvents.some((e: unknown) => !cleanEvent(e))
        if ((storedEvents.length > MAX_EVENTS || storedMalformed) && judged.length <= MAX_EVENTS) {
          if (b.acknowledgeQuarantinedTruncation === true) {
            writeEvents = judged
          } else if (b.quarantinedTruncated === true) {
            if (storedEvents.length > MAX_EVENTS) {
              const incomingIds = new Set(judged.map((e) => e.id))
              // Dedupe by event id (RED 799 L2): a tail copy of
              // a head event is a duplicate, not a resurrection
              // — if the client deleted that event, the tail
              // copy must not bring it back; duplicates within
              // the tail itself keep first occurrence only.
              const headIds = new Set(storedEvents.slice(0, MAX_EVENTS)
                .map((e: unknown) => (e as { id?: unknown })?.id).filter((id: unknown): id is string => typeof id === 'string'))
              const seenTail = new Set<string>()
              const tail = storedEvents.slice(MAX_EVENTS)
                .map(cleanEvent).filter((e): e is CleanEvent => {
                  if (!e || incomingIds.has(e.id) || headIds.has(e.id) || seenTail.has(e.id)) return false
                  seenTail.add(e.id)
                  return true
                })
              const merged = [...judged, ...(await rejudge(tail, deps))]
              // Merge-over-cap repair path (RED 800 L-f): a
              // merge-preserve write past MAX_EVENTS would
              // perpetuate quarantine on every read/upsert —
              // the tail stays invisible to fresh devices and
              // acknowledge is the only exit, with no surface
              // prompting it. Refuse instead, with the counts:
              // the client surfaces a sync issue prompting
              // acknowledge (drop the tail explicitly) or
              // trimming the incoming copy so the merged set
              // fits under the cap (then merge-preserve lands
              // and quarantine clears). Nothing is silently
              // trimmed and no over-cap row is written.
              if (merged.length > MAX_EVENTS) {
                return NextResponse.json({
                  error: 'That collection is quarantined; sync before saving.',
                  code: 'quarantined_truncated', reason: 'merge_over_cap',
                  storedEventCount: storedEvents.length,
                  mergedEventCount: merged.length, maxEvents: MAX_EVENTS,
                }, { status: 409 })
              }
              writeEvents = merged
            }
          } else {
            return NextResponse.json({ error: 'That collection is quarantined; sync before saving.', code: 'quarantined_truncated' }, { status: 409 })
          }
        }
        // Stored token (RED 798 M4 cap, RED 799 L3 monotonic):
        // token = max(existing + 1, min(clientAt, server-now)).
        // A skew-edge client stamp (+5min) is accepted as a
        // write but never stored whole — correctly-clocked
        // devices would 409 for five minutes — and the token
        // NEVER goes backwards: the old min(max(...), now+1s)
        // rewound a legacy future token, re-admitting stale
        // writers it had already refused, and same-millisecond
        // capped writes did not advance. Declared legacy
        // lockout: while a legacy future token stands (it can
        // be at most the +5min skew bound past its write,
        // because clientAt must beat it to write at all),
        // correctly-clocked writes 409 stale until server-now
        // passes it — self-healing within five minutes, and
        // the alternative (rewinding) silently re-admits the
        // stale writers the token exists to refuse.
        const token = new Date(Math.max(
          existing.updatedAt.getTime() + 1,
          Math.min(clientAt, Date.now()),
        ))
        const written = await deps.prisma.userCollection.updateMany({
          where: { userId: me.id, id: clean.id, updatedAt: existing.updatedAt },
          data: { name: clean.name, events: writeEvents, updatedAt: token },
        })
        if (written.count === 1) return NextResponse.json({ ok: true })
        continue // lost the CAS race: re-read and re-judge staleness
      }
      const count = await deps.prisma.userCollection.count({ where: { userId: me.id } })
      if (count >= MAX_COLLECTIONS) return NextResponse.json({ error: 'Collection limit reached.', code: 'collection_limit' }, { status: 400 })
      try {
        // Create-stamp bounds (RED 798 M4): an arbitrarily past
        // clientAt made a mid-sync creation invisible to shift
        // and total-at-bound detection. The create token is
        // server-anchored: client stamps inside a bounded past
        // window (the skew allowance) keep their order, older
        // or future stamps floor/cap to server-now, so a
        // creation during a sync always lands past its bound.
        const nowMs = Date.now()
        const createAt = clientAt && stampWithinSkew(clientAt)
          && clientAt >= nowMs - COLLECTIONS_CLOCK_SKEW_MS
          ? Math.min(clientAt, nowMs)
          : nowMs
        await deps.prisma.userCollection.create({
          data: {
            userId: me.id, id: clean.id, name: clean.name, events: judged,
            updatedAt: new Date(createAt),
          },
        })
        return NextResponse.json({ ok: true })
      } catch (err) {
        if ((err as { code?: string })?.code === 'P2002' && attempt === 0) continue
        throw err
      }
    }
    return NextResponse.json({ error: 'A newer version exists.', code: 'stale_version' }, { status: 409 })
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
