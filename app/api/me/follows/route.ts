import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { getSessionUser, unauthorized } from '@/lib/session'
import { CATEGORIES } from '@/lib/categories'
import { venueKey } from '@/lib/together'
import { FOLLOWS_BODY_MAX_BYTES, readJsonBodyCapped } from '@/lib/request-body'
import {
  followAgeGate,
  followMetricAllowed,
  setVenueFollow,
} from '@/lib/app-follows'
import { takeFollowAllowance } from '@/lib/follow-allowance'
import { PUBLIC_EVENT_AND } from '@/lib/community-shared'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'cache-control': 'no-store' }

function json(body: unknown, init?: { status?: number }) {
  return NextResponse.json(body, { status: init?.status, headers: NO_STORE })
}

const names = new Set(CATEGORIES.map((c) => c.name))

export async function GET() {
  try {
    return await get()
  } catch (err) {
    console.error('[web follows] failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.' }, { status: 500 })
  }
}

async function get() {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const user = await prisma.user.findUnique({
    where: { id: me.id },
    select: {
      preferredCategories: true,
      reminderOptIn: true,
      emailOptIn: true,
      emailFrequency: true,
      venueFollows: {
        orderBy: [{ createdAt: 'desc' }, { venueKey: 'asc' }],
        take: 501,
        select: { venueKey: true, venueName: true, city: true },
      },
      _count: { select: { venueFollows: true } },
    },
  })
  if (!user) return unauthorized()
  const truncated = user.venueFollows.length > 500
  return json({
    tags: user.preferredCategories,
    venues: user.venueFollows.slice(0, 500),
    venuesTotal: user._count.venueFollows,
    venuesTruncated: truncated,
    reminderOptIn: user.reminderOptIn,
    emailOptIn: user.emailOptIn,
    emailFrequency: user.emailFrequency,
  })
}

/**
 * { kind: 'tag' | 'venue', value, city?, follow } — tags update
 * preferredCategories so the newsletter stays in step. Adding a
 * follow runs through the same gates as the app doors
 * (lib/app-follows): a strict boolean (every web client sends one;
 * a missing flag no longer defaults to follow), the age gate, the
 * hourly cap for venue follows, and the aggregate metric only for
 * an adult and only when the follow actually changed. Unfollowing
 * is never gated and always works, including for a venue whose
 * record has since been renamed or removed. A venue add must name
 * a public target: a venue record, or a venue named on a public
 * listing (the event-page chip's case) — an invented name is a 404,
 * not a watchlist row.
 */
export async function POST(req: Request) {
  try {
    return await post(req)
  } catch (err) {
    console.error('[web follows] failed', err instanceof Error ? err.message : err)
    return json({ error: 'Something went wrong. Try again.' }, { status: 500 })
  }
}

async function post(req: Request) {
  const me = await getSessionUser()
  if (!me) return unauthorized()
  const capped = await readJsonBodyCapped(req, FOLLOWS_BODY_MAX_BYTES)
  if (!capped.ok && capped.tooLarge) {
    return json({ error: 'That request is too large.' }, { status: 413 })
  }
  const body = (capped.ok && capped.value && typeof capped.value === 'object' ? capped.value : {}) as Record<string, any>
  if (typeof body.follow !== 'boolean') {
    return json({ error: 'Say whether to follow.' }, { status: 400 })
  }
  const follow = body.follow

  // Birth year from the account row, never the session copy; only
  // adding consults the gate.
  const account = follow
    ? await prisma.user.findUnique({ where: { id: me.id }, select: { birthYear: true } })
    : null
  if (follow) {
    const ageGate = followAgeGate(account?.birthYear)
    if (ageGate) {
      return json(
        { error: ageGate.error, code: ageGate.code, ageState: ageGate.ageState },
        { status: ageGate.status },
      )
    }
  }
  const metricAllowed = followMetricAllowed(account?.birthYear)

  if (body.kind === 'tag') {
    const tag = typeof body.value === 'string' ? body.value.trim() : ''
    if (!names.has(tag)) return json({ error: 'Unknown interest' }, { status: 400 })
    const user = await prisma.user.findUnique({ where: { id: me.id }, select: { preferredCategories: true } })
    const current = new Set(user?.preferredCategories ?? [])
    const changed = follow ? !current.has(tag) : current.has(tag)
    if (follow) current.add(tag)
    else current.delete(tag)
    if (changed) {
      await prisma.user.update({ where: { id: me.id }, data: { preferredCategories: [...current] } })
    }
    if (follow && changed && metricAllowed) {
      const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
      await recordProductMetrics([{ name: METRIC.followCategory, subjectId: '', subjectKind: 'catalog', dim: tag }])
    }
    return json({ ok: true, tags: [...current] })
  }
  if (body.kind === 'venue') {
    const venueName = typeof body.value === 'string' ? body.value.trim().slice(0, 160) : ''
    if (venueName.length < 2) return json({ error: 'Name the venue' }, { status: 400 })
    const city = typeof body.city === 'string' ? body.city.trim().slice(0, 40) : null
    const key = venueKey(venueName, city)
    if (!follow) {
      await setVenueFollow(prisma, {
        userId: me.id, key, keys: [key], venueName, city, follow: false,
        takeAllowance: () => takeFollowAllowance(me.id),
      })
      return json({ ok: true })
    }
    // Public target: a venue record under either key spelling (its
    // canonical name/city/key win, so spelling variants cannot
    // duplicate the follow), or a venue named on a public listing.
    const record = await prisma.venue.findFirst({
      where: { OR: [{ key }, { name: { equals: venueName, mode: 'insensitive' }, ...(city ? { city: { equals: city, mode: 'insensitive' } } : {}) }] },
      orderBy: { id: 'asc' },
      select: { key: true, name: true, city: true },
    })
    let writeKey = key
    let keys = [key]
    let writeName = venueName
    let writeCity = city
    if (record) {
      writeKey = venueKey(record.name, record.city)
      keys = [...new Set([writeKey, record.key, key])]
      writeName = record.name
      writeCity = record.city
    } else {
      const listed = await prisma.event.findFirst({
        where: {
          AND: [
            ...PUBLIC_EVENT_AND,
            { duplicateOfId: null, status: { not: 'CANCELLED' } },
            { venueName: { equals: venueName, mode: 'insensitive' } },
          ],
        },
        select: { id: true },
      })
      if (!listed) return json({ error: 'Venue not found' }, { status: 404 })
    }
    const result = await setVenueFollow(prisma, {
      userId: me.id, key: writeKey, keys, venueName: writeName, city: writeCity, follow: true,
      takeAllowance: () => takeFollowAllowance(me.id),
    })
    if (result.status !== 200) return json({ error: result.error, code: result.code }, { status: result.status })
    if (result.changed && metricAllowed) {
      const { METRIC, recordProductMetrics } = await import('@/lib/product-metrics')
      await recordProductMetrics([{ name: METRIC.followVenue, subjectId: '', subjectKind: 'catalog', dim: writeKey.slice(0, 80) }])
    }
    return json({ ok: true })
  }
  return json({ error: 'Say whether this is a tag or a venue' }, { status: 400 })
}
