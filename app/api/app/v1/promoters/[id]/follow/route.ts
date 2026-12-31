import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { authenticateAppRequest } from '@/lib/app-auth'
import {
  followAgeGate,
  parseFollowBody,
  resolvePublicPromoter,
  setPromoterFollow,
} from '@/lib/app-follows'
import { FOLLOWS_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'
import { takeFollowAllowance } from '@/lib/follow-allowance'
import { publicFollowerFilter } from '@/lib/public-promoter'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  return NextResponse.json(body, { status: init?.status, headers: { ...NO_STORE, ...init?.headers } })
}

/**
 * Follow / unfollow a public promoter from the native app — the web
 * POST /api/promoters/[id]/follow convention (one POST, { follow })
 * behind the app bearer token, writing the same PromoterFollow row.
 * Differences are deliberate and stricter: the body is strict and
 * capped, only a promoter with a public profile can be followed (a
 * private/test/consumer id is the same 404 as the public page), an
 * undeclared-age or under-15 account cannot add a follow, and new
 * follows are rate-limited. Unfollowing is never age-gated and works
 * even if the promoter has since left the public directory, so a
 * stated preference can always be taken back. The write itself
 * sends no email or push and enrols nobody in anything; following
 * widens no Going/attendance visibility.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    return await post(req, params)
  } catch (err) {
    console.error('[app promoter follow] failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.', code: 'internal_error' }, { status: 500 })
  }
}

export async function GET() {
  return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 })
}

async function post(req: Request, params: Promise<{ id: string }>) {
  const me = await authenticateAppRequest(req)
  if (!me) return json({ error: 'Please sign in to do that.', code: 'unauthorized' }, { status: 401 })
  const { id } = await params
  const capped = await readJsonBodyCapped(req, FOLLOWS_BODY_MAX_BYTES)
  if (!capped.ok && capped.tooLarge) {
    return json({ error: 'That request is too large.', code: 'body_too_large' }, { status: 413 })
  }
  const body = capped.ok ? parseFollowBody(capped.value) : null
  if (!body) {
    return json({ error: 'Say whether to follow.', code: 'invalid_body' }, { status: 400 })
  }

  if (!body.follow) {
    const result = await setPromoterFollow(prisma, {
      followerId: me.id, promoterId: id, follow: false,
      takeAllowance: (tx) => takeFollowAllowance(me.id, tx),
    })
    if (result.status !== 200) return json({ error: result.error, code: result.code }, { status: result.status })
    const promoter = await resolvePublicPromoter(prisma, id)
    const followers = promoter
      ? await prisma.promoterFollow.count({ where: { promoterId: id, ...publicFollowerFilter() } })
      : null
    return json({ following: false, followers })
  }

  if (id === me.id) {
    return json({ error: 'You cannot follow yourself', code: 'self_follow' }, { status: 400 })
  }
  const ageGate = followAgeGate(me.birthYear)
  if (ageGate) {
    return json(
      { error: ageGate.error, code: ageGate.code, ageState: ageGate.ageState },
      { status: ageGate.status },
    )
  }
  const promoter = await resolvePublicPromoter(prisma, id)
  if (!promoter) return json({ error: 'Promoter not found', code: 'promoter_not_found' }, { status: 404 })

  const result = await setPromoterFollow(prisma, {
    followerId: me.id, promoterId: id, follow: true,
    takeAllowance: (tx) => takeFollowAllowance(me.id, tx),
  })
  if (result.status !== 200) return json({ error: result.error, code: result.code }, { status: result.status })
  const followers = await prisma.promoterFollow.count({ where: { promoterId: id, ...publicFollowerFilter() } })
  return json({ following: true, followers })
}

// Explicit 405s: the framework default carries a public cache header.
export async function PUT() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function PATCH() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function DELETE() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405 }) }
export async function OPTIONS() { return json({ error: 'Method not allowed', code: 'method_not_allowed' }, { status: 405, headers: { Allow: 'POST' } }) }
