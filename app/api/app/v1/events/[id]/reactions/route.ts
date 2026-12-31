import { NextResponse } from 'next/server'
import { authenticateAppRequest } from '@/lib/app-auth'
import { isReactionKind } from '@/lib/reactions'
import { reactionState, setReaction } from '@/lib/reactions-store'
import { REACTION_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function json(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, { status: init?.status, headers: NO_STORE })
}

/**
 * The native app's reactions door — a token-auth mirror of the web
 * /api/events/[id]/reactions. The shared store (lib/reactions-store)
 * owns the semantics: the five kinds (GOING also writes Attendance),
 * the per-person hourly write cap, local-listing targets via the
 * per-date save id, and the feature flag (when reactions are off,
 * non-GOING kinds no-op server-side and the state says so).
 *
 * GET is readable signed-out on the web; here the app always has a
 * session, but the handler still treats auth as optional so the
 * state shape matches the web's exactly (mine = [] when anonymous).
 * POST requires the app token, as every app write does.
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const me = await authenticateAppRequest(req).catch(() => null)
  const state = await reactionState(me?.id ?? null, id)
  return json(state)
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const me = await authenticateAppRequest(req)
  if (!me) return json({ error: 'Please sign in to do that.' }, { status: 401 })
  const { id } = await params
  const capped = await readJsonBodyCapped(req, REACTION_BODY_MAX_BYTES)
  if (!capped.ok && capped.tooLarge) {
    return json({ error: 'That request is too large.' }, { status: 413 })
  }
  const body = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as { kind?: unknown; on?: unknown }
  if (!isReactionKind(body.kind) || typeof body.on !== 'boolean') {
    return json({ error: 'Unknown reaction' }, { status: 400 })
  }
  const result = await setReaction(me.id, id, body.kind, body.on)
  if (result.status !== 200) {
    return json({ error: result.error }, { status: result.status })
  }
  return json(result)
}

// Explicit OPTIONS 405: the framework default carries a public
// cache header, which no account/sensitive/write door may emit.
export async function OPTIONS() {
  return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST', 'cache-control': 'no-store' } })
}
