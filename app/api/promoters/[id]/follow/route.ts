import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import {
  followAgeGate,
  parseFollowBody,
  resolvePublicPromoter,
  setPromoterFollow,
} from '@/lib/app-follows'
import { takeFollowAllowance } from '@/lib/follow-allowance'
import { publicFollowerFilter } from '@/lib/public-promoter'
import { FOLLOWS_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
  return NextResponse.json(body, { status: init?.status, headers: { ...NO_STORE, ...init?.headers } })
}

/**
 * Follow / unfollow a promoter from the web — the same shared core
 * and gates as the app door (lib/app-follows): strict { follow }
 * body (the web client always sends the boolean; a missing flag no
 * longer defaults to follow), only a public promoter can be added
 * (private/test/admin/consumer ids are the same 404), adding is
 * age-gated and hourly-capped, unfollowing is never gated and works
 * even after the promoter leaves the directory. Response shape is
 * the web's existing { following, followers }.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    return await post(req, params)
  } catch (err) {
    console.error('[web promoter follow] failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.' }, { status: 500 })
  }
}

export async function GET() {
  return json({ error: 'Method not allowed' }, { status: 405 })
}

async function post(req: Request, params: Promise<{ id: string }>) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const { id } = await params
  const capped = await readJsonBodyCapped(req, FOLLOWS_BODY_MAX_BYTES)
  if (!capped.ok && capped.tooLarge) {
    return json({ error: 'That request is too large.' }, { status: 413 })
  }
  const body = capped.ok ? parseFollowBody(capped.value) : null
  if (!body) return json({ error: 'Say whether to follow.' }, { status: 400 })

  if (!body.follow) {
    await setPromoterFollow(prisma, {
      followerId: me.id, promoterId: id, follow: false,
      takeAllowance: (tx) => takeFollowAllowance(me.id, tx),
    })
    const followers = await prisma.promoterFollow.count({
      where: { promoterId: id, ...publicFollowerFilter() },
    })
    return json({ following: false, followers })
  }

  if (id === me.id) return json({ error: 'You cannot follow yourself' }, { status: 400 })
  // Birth year from the account row, never the session copy.
  const account = await prisma.user.findUnique({ where: { id: me.id }, select: { birthYear: true } })
  const ageGate = followAgeGate(account?.birthYear)
  if (ageGate) {
    return json(
      { error: ageGate.error, code: ageGate.code, ageState: ageGate.ageState },
      { status: ageGate.status },
    )
  }
  const promoter = await resolvePublicPromoter(prisma, id)
  if (!promoter) return json({ error: 'Promoter not found' }, { status: 404 })

  const result = await setPromoterFollow(prisma, {
    followerId: me.id, promoterId: id, follow: true,
    takeAllowance: (tx) => takeFollowAllowance(me.id, tx),
  })
  if (result.status !== 200) return json({ error: result.error, code: result.code }, { status: result.status })
  const followers = await prisma.promoterFollow.count({
    where: { promoterId: id, ...publicFollowerFilter() },
  })
  return json({ following: true, followers })
}

// Explicit 405s: the framework default carries a public cache header.
export async function PUT() { return json({ error: 'Method not allowed' }, { status: 405 }) }
export async function PATCH() { return json({ error: 'Method not allowed' }, { status: 405 }) }
export async function DELETE() { return json({ error: 'Method not allowed' }, { status: 405 }) }
export async function OPTIONS() { return json({ error: 'Method not allowed' }, { status: 405, headers: { Allow: 'POST' } }) }
