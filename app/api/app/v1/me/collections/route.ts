import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import {
  COLLECTIONS_WRITE_HOUR_CAP,
  classifyCollectionsWrite,
  collectionsAgeGate,
  storedEventIds,
  upsertCollectionId,
} from '@/lib/app-collections'
import { readJsonBodyCharCapped } from '@/lib/request-body'
import { takeRateLimit } from '@/lib/upload-rate-limit'
import {
  handleCollectionsGet,
  handleCollectionsPost,
} from '@/app/api/me/collections/route'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }
/** The web handler's body bound, mirrored for the gate peek. */
const MAX_BODY_CHARS = 4_000_000

function json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  return NextResponse.json(body, { status: init?.status, headers: { ...NO_STORE, ...init?.headers } })
}

/**
 * Collections for the native app — the web /api/me/collections
 * handlers behind the app bearer token instead of the cookie
 * session. The delegation is literal: the same list paging
 * (cursor, snapshot bound, quarantine flags), the same
 * whole-collection upsert and version-checked delete, the same
 * snapshot sanitisation (imageUrl only among media fields; no
 * gate fields, address, pin or description ever stored) and the
 * same re-judgement on read, where held-back, cancelled, hidden,
 * duplicate and unknown listings collapse to tombstones. Filing
 * an event into a collection does not save it, exactly as on
 * the web. Guest collections stay web-localStorage: the app
 * requires sign-in, so there is no device-only list to leak
 * into the next account.
 *
 * App-door additions, mirroring the follow doors: adding to a
 * collection is age-gated (403 age_declaration_required /
 * below_minimum_age; removals and deletes are never gated),
 * writes are rate-capped per person, every response is
 * no-store, and refusals carry a machine-readable code. The
 * client still names its account (owner / ownerId) as the web
 * client does, so a write queued under one account can never
 * land in another's — the web handler's 409 stale-owner stands.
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
 *  machine-readable slug (stale-owner, invalid-cursor) gains it
 *  as its code; prose errors keep the code the handler set. */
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
    return await appResponse(await handleCollectionsGet(req, depsFor(me)))
  } catch (err) {
    console.error('[app collections] list failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.', code: 'internal_error' }, { status: 500 })
  }
}

export async function POST(req: Request) {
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
      const kind = classifyCollectionsWrite(body, null)
      if (kind !== 'invalid') {
        if (kind === 'addition') {
          const gate = collectionsAgeGate(me.birthYear)
          if (gate) {
            // A removal/rename of a stored collection is never
            // gated; only now is the stored set worth reading.
            const id = upsertCollectionId(body)
            const stored = id
              ? await prisma.userCollection
                  .findUnique({
                    where: { userId_id: { userId: me.id, id } },
                    select: { events: true },
                  })
                  .catch(() => null)
              : null
            const judged = classifyCollectionsWrite(
              body,
              stored ? storedEventIds(stored.events) : null,
            )
            if (judged === 'addition') {
              return json(
                { error: gate.error, code: gate.code, ageState: gate.ageState },
                { status: gate.status },
              )
            }
          }
        }
        // Write cap, fail-open on counter errors like the rest
        // of the limiter family: a broken counter must not take
        // collections down with it.
        const verdict = await takeRateLimit(
          `collections:write:${me.id}`,
          COLLECTIONS_WRITE_HOUR_CAP,
          60 * 60 * 1000,
        ).catch(() => null)
        if (verdict && !verdict.allowed) {
          return json(
            {
              error: 'Too many collection changes. Try again in a little while.',
              code: 'collections_rate_limited',
              retryAfterSec: verdict.retryAfterSec,
            },
            { status: 429, headers: { 'retry-after': String(verdict.retryAfterSec) } },
          )
        }
      }
    }
    return await appResponse(await handleCollectionsPost(req, depsFor(me)))
  } catch (err) {
    console.error('[app collections] write failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.', code: 'internal_error' }, { status: 500 })
  }
}

// Explicit 405s: the framework default carries a public
// cache header. Every 405 carries Allow (collections
// L5): a 405 without it does not tell the client which
// methods the door does accept.
export async function PUT() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD, POST' } }) }
export async function PATCH() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD, POST' } }) }
export async function DELETE() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD, POST' } }) }
export async function OPTIONS() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'GET, HEAD, POST' } }) }
