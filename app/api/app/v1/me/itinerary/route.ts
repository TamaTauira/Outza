import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import {
  classifyItineraryWrite,
  ITINERARY_WRITE_HOUR_CAP,
  itineraryAgeGate,
  judgeItineraryItems,
  visibleStoredItineraryIds,
} from '@/lib/app-itinerary'
import { cleanItineraryItems } from '@/lib/itinerary-sync'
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
 * and reads are never gated), writes are rate-capped per
 * person, every response is no-store, and refusals carry a
 * machine-readable code. Reads additionally judge every event
 * stop against its live row (lib/app-itinerary): held-back,
 * cancelled, hidden, duplicate and unknown listings collapse
 * to tombstones instead of painting their stored snapshot,
 * and a lookup failure answers unavailable rather than
 * tombstoning from an outage or leaking unjudged fields.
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
          prisma.localListing.findMany({ where: { id: { in: eventIds } }, select: SNAPSHOT_LOCAL_SELECT }),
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

    // Peek at a clone for the gate/rate decisions; the original
    // request rides into the web handler untouched, so its body
    // cap, owner check and error shapes are exactly the web's.
    // An oversized or unparseable body delegates straight away —
    // the handler's 413/409/400 is the honest answer, and the
    // gate never pre-empts it.
    const capped = await readJsonBodyCharCapped(req.clone(), MAX_BODY_CHARS)
    const body =
      capped.ok && capped.value && typeof capped.value === 'object' && !Array.isArray(capped.value)
        ? (capped.value as Record<string, unknown>)
        : null
    if (body && body.ownerId === me.id) {
      const kind = classifyItineraryWrite(body, null)
      if (kind !== 'invalid') {
        const gate = itineraryAgeGate(me.birthYear)
        if (gate) {
          // A removal/rename/reorder of visible stored stops is
          // never gated; only now is the stored set worth reading.
          const stored = await prisma.userItinerary
            .findUnique({
              where: { userId: me.id },
              select: { items: true, tombstones: true },
            })
            .catch(() => null)
          const judged = classifyItineraryWrite(
            body,
            stored ? visibleStoredItineraryIds(stored.items, stored.tombstones) : new Set<string>(),
          )
          if (judged === 'addition') {
            return json(
              { error: gate.error, code: gate.code, ageState: gate.ageState },
              { status: gate.status },
            )
          }
        }
        // Write cap, fail-open on counter errors like the rest
        // of the limiter family: a broken counter must not take
        // the itinerary down with it.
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
      }
    }
    return await appResponse(await handleItineraryPut(req, depsFor(me)))
  } catch (err) {
    console.error('[app itinerary] write failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.', code: 'internal_error' }, { status: 500 })
  }
}

// Explicit 405s: the framework default carries a public cache header.
export async function POST() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function PATCH() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function DELETE() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function OPTIONS() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD, PUT' } }) }
