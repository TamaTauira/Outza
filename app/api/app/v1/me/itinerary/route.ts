import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import {
  classifyItineraryWrite,
  ITINERARY_WRITE_HOUR_CAP,
  itineraryAgeGate,
  judgeItineraryItems,
  mergeJudgedItineraryWrite,
  type StoredItineraryForWrite,
} from '@/lib/app-itinerary'
import { cleanItineraryItems, cleanTombstones } from '@/lib/itinerary-sync'
import { readJsonBodyCharCapped } from '@/lib/request-body'
import { SNAPSHOT_EVENT_SELECT, SNAPSHOT_LOCAL_SELECT } from '@/lib/snapshot-judge'
import { takeRateLimit } from '@/lib/upload-rate-limit'
import {
  handleItineraryGet,
  handleItineraryPut,
} from '@/app/api/me/itinerary/route'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }
/** The web handler's body bound, mirrored for the gate peek. */
const MAX_BODY_CHARS = 1_000_000

function json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  return NextResponse.json(body, { status: init?.status, headers: { ...NO_STORE, ...init?.headers } })
}

/**
 * Itinerary for the native app — the web /api/me/itinerary
 * handlers behind the app bearer token instead of the cookie
 * session. The delegation is literal: the same whole-list
 * PUT, the same owner guard (the client still names its
 * account, owner on GET and ownerId on PUT, so a write queued
 * under one account can never land in another's — 409
 * stale-owner), the same removal tombstones merged per-id-max
 * and lifted re-adds. Guest itineraries stay web-localStorage:
 * the app requires sign-in, so there is no device-only list
 * to leak into the next account.
 *
 * App-door additions, mirroring the follow/collections doors:
 * adding a stop is age-gated (403 age_declaration_required /
 * below_minimum_age; removals, renames, reorders, note edits
 * and reads are never gated), every response is no-store,
 * and refusals carry a machine-readable code. Classification
 * is by content against the stored stops and their judged
 * projection, so repurposing an existing id is an addition
 * (RED itinerary M3), and a write-back of the judged
 * projection preserves the stored snapshot fields underneath
 * it instead of destroying them (M1). Judged event stops ride
 * back minimally — id/kind/date/addedAt/order plus note, no
 * title — and are rehydrated from the stored row by id
 * before clean/classify/merge (final C1), so a whole-list
 * PUT carrying them can never delete them server-side; an
 * unknown minimal id is malformed and fail-closed. Reads
 * additionally
 * judge every event stop against its live row
 * (lib/app-itinerary): held-back, cancelled, hidden,
 * duplicate and unknown listings collapse to tombstones
 * instead of painting their stored snapshot, Local stops
 * rebuild under the feed's own pin/redaction rule (M2), and
 * a lookup failure answers unavailable rather than
 * tombstoning from an outage or leaking unjudged fields.
 *
 * Rate posture (RED itinerary L1): every authenticated PUT
 * attempt counts against the per-person hourly write cap —
 * valid, invalid, stale-owner and age-refused attempts alike
 * — so the cap cannot be dodged by malformed writes. GET
 * carries no read cap, consistent with the collections /
 * following / saved app doors: it is an authenticated read
 * of the person's own row, answered no-store.
 */

type AppMe = NonNullable<Awaited<ReturnType<typeof authenticateAppRequest>>>

function depsFor(me: AppMe) {
  return {
    getSessionUser: async () => ({
      id: me.id,
      role: me.role ?? 'CONSUMER',
      email: me.email ?? '',
      name: me.name ?? '',
      verified: !!me.emailVerified,
    }),
    prisma,
  }
}

/** The web handlers' answers, with the app door's no-store and
 *  code posture applied. A refusal whose error is already a
 *  machine-readable slug (stale-owner) gains it as its code;
 *  prose errors keep the code the handler set. */
async function appResponse(res: Response): Promise<Response> {
  const text = await res.text()
  let body: unknown = null
  try {
    body = JSON.parse(text)
  } catch {
    body = null
  }
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const record = body as Record<string, unknown>
    if (
      typeof record.error === 'string' &&
      /^[a-z][a-z0-9_-]*$/.test(record.error) &&
      typeof record.code !== 'string'
    ) {
      record.code = record.error
    }
    return json(record, { status: res.status })
  }
  return new Response(text, {
    status: res.status,
    headers: { ...NO_STORE, 'content-type': res.headers.get('content-type') ?? 'application/json' },
  })
}

export async function GET(req: Request) {
  try {
    const me = await authenticateAppRequest(req)
    if (!me) return json({ error: 'Please sign in to do that.', code: 'unauthorized' }, { status: 401 })
    const res = await handleItineraryGet(req, depsFor(me))
    if (res.status !== 200) return await appResponse(res)
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
    if (!body || body.available !== true || !Array.isArray(body.items)) {
      // Store unavailable (available:false): pass the web
      // handler's honest shape through, no-store applied.
      return json(body ?? { available: false, items: [], label: null, tombstones: {}, updatedAt: null }, { status: 200 })
    }
    const items = cleanItineraryItems(body.items)
    const eventIds = [...new Set(items.filter((item) => item.kind === 'event').map((item) => item.id))]
    let judged = items
    if (eventIds.length) {
      try {
        const [rows, locals] = await Promise.all([
          prisma.event.findMany({ where: { id: { in: eventIds } }, select: SNAPSHOT_EVENT_SELECT }),
          prisma.localListing.findMany({ where: { id: { in: eventIds } }, select: { ...SNAPSHOT_LOCAL_SELECT, lat: true, lng: true } }),
        ])
        judged = judgeItineraryItems(items, rows as never, locals as never)
      } catch (err) {
        // Never paint unjudged snapshots, and never tombstone
        // from an outage: unavailable, like the web read's
        // store-down shape.
        console.error('[app itinerary] judgement lookup failed', err instanceof Error ? err.message : err)
        return json(
          { available: false, items: [], label: null, tombstones: {}, updatedAt: null, code: 'itinerary_unavailable' },
          { status: 503 },
        )
      }
    } else {
      judged = judgeItineraryItems(items, [], [])
    }
    return json({ ...body, items: judged }, { status: 200 })
  } catch (err) {
    console.error('[app itinerary] read failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.', code: 'internal_error' }, { status: 500 })
  }
}

export async function PUT(req: Request) {
  try {
    const me = await authenticateAppRequest(req)
    if (!me) return json({ error: 'Please sign in to do that.', code: 'unauthorized' }, { status: 401 })

    // Write cap first, on every authenticated attempt (RED
    // itinerary L1): invalid, stale-owner and age-refused
    // PUTs count exactly like valid ones, so malformed writes
    // cannot dodge the cap. Fail-open on counter errors like
    // the rest of the limiter family: a broken counter must
    // not take the itinerary down with it.
    const verdict = await takeRateLimit(
      `itinerary:write:${me.id}`,
      ITINERARY_WRITE_HOUR_CAP,
      60 * 60 * 1000,
    ).catch(() => null)
    if (verdict && !verdict.allowed) {
      return json(
        {
          error: 'Too many itinerary changes. Try again in a little while.',
          code: 'itinerary_rate_limited',
          retryAfterSec: verdict.retryAfterSec,
        },
        { status: 429, headers: { 'retry-after': String(verdict.retryAfterSec) } },
      )
    }

    // Peek at a clone for the gate/merge decisions; an
    // oversized, unparseable, stale-owner or unrecognisable
    // body delegates the original request untouched, so the
    // web handler's 413/409/400 shapes are exactly the web's
    // and the gate never pre-empts them. (The attempt has
    // already counted against the cap above.)
    const capped = await readJsonBodyCharCapped(req.clone(), MAX_BODY_CHARS)
    const body =
      capped.ok && capped.value && typeof capped.value === 'object' && !Array.isArray(capped.value)
        ? (capped.value as Record<string, unknown>)
        : null
    if (!body || body.ownerId !== me.id || classifyItineraryWrite(body, null) === 'invalid') {
      return await appResponse(await handleItineraryPut(req, depsFor(me)))
    }

    // A recognisable write from the owner: read the stored
    // stops and judge the ones this write carries, so the
    // age gate can classify by content and the merge can
    // preserve snapshot fields under the judged projection.
    // A lookup failure fails closed as unavailable — writing
    // the judged form over the snapshot because the stored
    // copy could not be read is the destruction M1 exists to
    // prevent, and the web handler would answer its own 503
    // for a store it cannot read either.
    let stored: StoredItineraryForWrite
    try {
      const row = await prisma.userItinerary.findUnique({
        where: { userId: me.id },
        select: { items: true, tombstones: true },
      })
      const items = cleanItineraryItems(row?.items)
      // Carried ids come from the raw wire, not the clean:
      // a minimal judged stop has no title for clean to keep
      // (C1), and its stored stop must still be read and
      // judged so classify/merge can rehydrate it by id.
      const incomingIds = new Set(
        (body.items as unknown[]).flatMap((raw) =>
          raw && typeof raw === 'object' && !Array.isArray(raw)
            && typeof (raw as Record<string, unknown>).id === 'string'
            ? [(raw as Record<string, unknown>).id as string]
            : []),
      )
      const carried = items.filter((item) => incomingIds.has(item.id))
      const eventIds = [...new Set(carried.filter((item) => item.kind === 'event').map((item) => item.id))]
      let judged = judgeItineraryItems(carried, [], [])
      if (eventIds.length) {
        const [rows, locals] = await Promise.all([
          prisma.event.findMany({ where: { id: { in: eventIds } }, select: SNAPSHOT_EVENT_SELECT }),
          prisma.localListing.findMany({
            where: { id: { in: eventIds } },
            select: { ...SNAPSHOT_LOCAL_SELECT, lat: true, lng: true },
          }),
        ])
        judged = judgeItineraryItems(carried, rows as never, locals as never)
      }
      stored = { items, tombstones: cleanTombstones(row?.tombstones), judged }
    } catch (err) {
      console.error('[app itinerary] stored read failed', err instanceof Error ? err.message : err)
      return json({ ok: false, unavailable: true, code: 'itinerary_unavailable' }, { status: 503 })
    }

    const gate = itineraryAgeGate(me.birthYear)
    if (gate && classifyItineraryWrite(body, stored) === 'addition') {
      return json(
        { error: gate.error, code: gate.code, ageState: gate.ageState },
        { status: gate.status },
      )
    }

    // Delegate with the merged items: judged-projection fields
    // restore the stored snapshot, genuine edits apply, and
    // addedAt is clamped (lib/app-itinerary). Label,
    // tombstones and lifted ride exactly as sent, so the web
    // handler's whole-list, owner and tombstone semantics are
    // unchanged.
    const headers = new Headers(req.headers)
    headers.delete('content-length')
    const mergedReq = new Request(req.url, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        ...body,
        items: mergeJudgedItineraryWrite(body.items as unknown[], stored),
      }),
    })
    return await appResponse(await handleItineraryPut(mergedReq, depsFor(me)))
  } catch (err) {
    console.error('[app itinerary] write failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.', code: 'internal_error' }, { status: 500 })
  }
}

// Explicit 405s: the framework default carries a public cache header.
export async function POST() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD, PUT' } }) }
export async function PATCH() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD, PUT' } }) }
export async function DELETE() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD, PUT' } }) }
export async function OPTIONS() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD, PUT' } }) }
