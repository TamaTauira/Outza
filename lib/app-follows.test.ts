import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  boardCardPayload,
  followAgeGate,
  followMetricAllowed,
  followRateLimited,
  parseFollowBody,
  publicPromoterPayload,
  publicVenuePayload,
  resolvePublicPromoter,
  setPromoterFollow,
  setVenueFollow,
  type FollowDb,
  type PublicPromoterDb,
} from './app-follows'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// A fixed "now" so conservative ages are exact: on 2026-06-15 the
// youngest age for a birth year is 2026 - year - 1.
const NOW = new Date('2026-06-15T00:00:00Z')

test('the follow body is strict: exactly one boolean, nothing defaulted', () => {
  assert.deepEqual(parseFollowBody({ follow: true }), { follow: true })
  assert.deepEqual(parseFollowBody({ follow: false }), { follow: false })
  for (const bad of [
    null, undefined, 'follow', 1, [], {},
    { follow: 'true' }, { follow: 1 }, { follow: null },
    { follow: true, extra: 1 }, { following: true },
  ]) {
    assert.equal(parseFollowBody(bad), null, JSON.stringify(bad))
  }
})

test('the age gate: undeclared and under-15 cannot add, 15-17 and adults can', () => {
  const undeclared = followAgeGate(null, NOW)
  assert.equal(undeclared?.status, 403)
  assert.equal(undeclared?.code, 'age_declaration_required')
  assert.equal(undeclared?.ageState, 'unascertained')
  assert.equal(followAgeGate(undefined, NOW)?.code, 'age_declaration_required')

  // Youngest possible age 14: a frozen legacy account.
  const under15 = followAgeGate(2011, NOW)
  assert.equal(under15?.status, 403)
  assert.equal(under15?.code, 'below_minimum_age')

  assert.equal(followAgeGate(2010, NOW), null, 'youngest 15 may follow')
  assert.equal(followAgeGate(2008, NOW), null, 'youngest 17 may follow')
  assert.equal(followAgeGate(2007, NOW), null, 'youngest 18 may follow')
  assert.equal(followAgeGate(1990, NOW), null)
})

test('the aggregate follow metric is adult-only', () => {
  assert.equal(followMetricAllowed(1990, NOW), true)
  assert.equal(followMetricAllowed(2008, NOW), false, 'child')
  assert.equal(followMetricAllowed(null, NOW), false, 'unascertained')
})

test('the hourly cap matches the reactions precedent', () => {
  assert.equal(followRateLimited(29), false)
  assert.equal(followRateLimited(30), true)
})

type PromoterRow = { followerId: string; promoterId: string; createdAt: Date }
type VenueRow = { userId: string; venueKey: string; venueName: string; city: string | null; createdAt: Date }

function fakeDb() {
  const promoterRows: PromoterRow[] = []
  const venueRows: VenueRow[] = []
  const db = {
    promoterFollow: {
      async findUnique({ where }: any) {
        const w = where.followerId_promoterId
        const row = promoterRows.find((r) => r.followerId === w.followerId && r.promoterId === w.promoterId)
        return row ? { followerId: row.followerId } : null
      },
      async createMany({ data }: any) {
        let count = 0
        for (const d of data) {
          if (!promoterRows.some((r) => r.followerId === d.followerId && r.promoterId === d.promoterId)) {
            promoterRows.push({ ...d, createdAt: new Date() })
            count++
          }
        }
        return { count }
      },
      async deleteMany({ where }: any) {
        const before = promoterRows.length
        for (let i = promoterRows.length - 1; i >= 0; i--) {
          if (promoterRows[i].followerId === where.followerId && promoterRows[i].promoterId === where.promoterId) {
            promoterRows.splice(i, 1)
          }
        }
        return { count: before - promoterRows.length }
      },
      async count({ where }: any) {
        return promoterRows.filter((r) =>
          (where.followerId === undefined || r.followerId === where.followerId) &&
          (where.promoterId === undefined || r.promoterId === where.promoterId) &&
          (where.createdAt === undefined || r.createdAt >= where.createdAt.gte),
        ).length
      },
    },
    venueFollow: {
      async findFirst({ where }: any) {
        const row = venueRows.find((r) => r.userId === where.userId && where.venueKey.in.includes(r.venueKey))
        return row ? { venueKey: row.venueKey } : null
      },
      async upsert({ where, create, update }: any) {
        const w = where.userId_venueKey
        const row = venueRows.find((r) => r.userId === w.userId && r.venueKey === w.venueKey)
        if (row) Object.assign(row, update)
        else venueRows.push({ ...create, createdAt: new Date() })
        return {}
      },
      async deleteMany({ where }: any) {
        const before = venueRows.length
        for (let i = venueRows.length - 1; i >= 0; i--) {
          if (venueRows[i].userId === where.userId && where.venueKey.in.includes(venueRows[i].venueKey)) {
            venueRows.splice(i, 1)
          }
        }
        return { count: before - venueRows.length }
      },
      async count({ where }: any) {
        return venueRows.filter((r) =>
          (where.userId === undefined || r.userId === where.userId) &&
          (where.createdAt === undefined || r.createdAt >= where.createdAt.gte),
        ).length
      },
    },
  }
  return { db: db as unknown as FollowDb, promoterRows, venueRows }
}

test('promoter follow is idempotent in both directions', async () => {
  const { db, promoterRows } = fakeDb()
  const on = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p1', follow: true })
  assert.deepEqual(on, { status: 200, following: true, changed: true })
  const again = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p1', follow: true })
  assert.deepEqual(again, { status: 200, following: true, changed: false })
  assert.equal(promoterRows.length, 1)

  const off = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p1', follow: false })
  assert.deepEqual(off, { status: 200, following: false, changed: true })
  const offAgain = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p1', follow: false })
  assert.deepEqual(offAgain, { status: 200, following: false, changed: false })
  assert.equal(promoterRows.length, 0)
})

test('venue follow honours both keys and never doubles the row', async () => {
  const { db, venueRows } = fakeDb()
  const input = {
    userId: 'u1', key: 'sydney|enmore theatre',
    keys: ['sydney|enmore theatre', 'enmore-theatre-sydney'],
    venueName: 'Enmore Theatre', city: 'Sydney',
  }
  const on = await setVenueFollow(db, { ...input, follow: true })
  assert.deepEqual(on, { status: 200, following: true, changed: true })
  assert.equal(venueRows[0].venueKey, 'sydney|enmore theatre', 'written under the web key')

  // A follow recorded under the venue's own key is the same follow:
  // re-asserting must not mint a second row under the primary key.
  venueRows[0].venueKey = 'enmore-theatre-sydney'
  const again = await setVenueFollow(db, { ...input, follow: true })
  assert.deepEqual(again, { status: 200, following: true, changed: false })
  assert.equal(venueRows.length, 1)

  const off = await setVenueFollow(db, { ...input, follow: false })
  assert.deepEqual(off, { status: 200, following: false, changed: true })
  assert.equal(venueRows.length, 0, 'unfollow clears either spelling')
})

test('new follows past the hourly cap refuse; unfollows never do', async () => {
  const { db, promoterRows } = fakeDb()
  for (let i = 0; i < 30; i++) {
    promoterRows.push({ followerId: 'u1', promoterId: `p${i}`, createdAt: new Date() })
  }
  const blocked = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p-new', follow: true })
  assert.equal(blocked.status, 429)
  if (blocked.status === 429) assert.equal(blocked.code, 'follow_rate_limited')
  assert.equal(promoterRows.length, 30, 'nothing written')

  const off = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p0', follow: false })
  assert.equal(off.status, 200)
  const reassert = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p1', follow: true })
  assert.deepEqual(reassert, { status: 200, following: true, changed: false }, 're-assert spends nothing')
})

function fakePromoterDb(user: Record<string, unknown> | null, published: number) {
  const db = {
    user: { async findUnique() { return user } },
    event: { async count() { return published } },
  }
  return db as unknown as PublicPromoterDb
}

const publicUser = {
  id: 'p1', name: 'Ada Lovelace', orgName: 'Harbour Nights',
  email: 'bookings@harbournights.com.au', bio: 'Gigs.', website: 'https://example.com',
  image: null, homeCity: 'Sydney', role: 'PROMOTER',
}

test('only a public promoter resolves; everyone else is the same null', async () => {
  const resolved = await resolvePublicPromoter(fakePromoterDb(publicUser, 2), 'p1')
  assert.deepEqual(resolved, {
    id: 'p1', orgName: 'Harbour Nights', bio: 'Gigs.',
    website: 'https://example.com', image: null, homeCity: 'Sydney',
  })
  assert.equal(await resolvePublicPromoter(fakePromoterDb(null, 0), 'nope'), null, 'nonexistent')
  assert.equal(
    await resolvePublicPromoter(fakePromoterDb({ ...publicUser, role: 'CONSUMER' }, 2), 'p1'),
    null, 'consumer',
  )
  assert.equal(
    await resolvePublicPromoter(fakePromoterDb({ ...publicUser, role: 'ADMIN' }, 2), 'p1'),
    null, 'admin is not a public organiser',
  )
  assert.equal(await resolvePublicPromoter(fakePromoterDb(publicUser, 0), 'p1'), null, 'unpublished')
  assert.equal(
    await resolvePublicPromoter(fakePromoterDb({ ...publicUser, orgName: null }, 2), 'p1'),
    null, 'personal name only',
  )
  assert.equal(
    await resolvePublicPromoter(fakePromoterDb({ ...publicUser, orgName: 'QA Test Promoter' }, 2), 'p1'),
    null, 'test profile',
  )
  assert.equal(await resolvePublicPromoter(fakePromoterDb(publicUser, 2), ''), null, 'empty id')
})

test('the promoter payload carries public fields only', () => {
  const payload = publicPromoterPayload(
    { id: 'p1', orgName: ' Harbour Nights ', bio: null, website: null, image: null, homeCity: 'Sydney' },
    { claimed: true, followers: 12, following: false },
  )
  assert.deepEqual(Object.keys(payload).sort(), [
    'bio', 'claimed', 'followers', 'following', 'homeCity', 'id', 'image', 'name', 'orgName', 'website',
  ])
  assert.equal(payload.name, 'Harbour Nights')
  const unsafe = publicPromoterPayload(
    { id: 'p1', orgName: 'Harbour Nights', bio: null, website: 'javascript:alert(1)', image: 'data:text/html,x', homeCity: 'Sydney' },
    { claimed: false, followers: 0, following: false },
  )
  assert.equal(unsafe.website, null, 'non-http links never leave')
  assert.equal(unsafe.image, null)
})

test('the venue payload drops contact email, completeness and the follower tally', () => {
  const payload = publicVenuePayload(
    {
      id: 'v1', name: 'Enmore Theatre', city: 'Sydney', address: '118-132 Enmore Rd',
      website: null, description: null, contactPhone: null, instagram: null, facebook: null,
      categories: [], facilities: [], accessibilityInfo: null, gettingThere: null,
      hoursNote: null, logoUrl: null, photos: [], announcement: null,
      openTime: '09:00', closeTime: '23:00', latitude: null, longitude: null, managed: true,
    },
    { following: true },
  )
  const keys = Object.keys(payload)
  for (const banned of ['contactEmail', 'completeness', 'claimStatus', 'key', 'officialDomain']) {
    assert.ok(!keys.includes(banned), `${banned} never leaves`)
  }
  assert.equal(payload.followers, null, 'manager-only count stays off the public door')
  assert.equal(payload.hours, 'Open 09:00–23:00')
  assert.equal(payload.following, true)
})

test('the event card is picked field by field: no tier, status or source', () => {
  const card = boardCardPayload({
    id: 'e1', title: 'Gig', date: '2026-07-01T00:00:00.000Z', endDate: null,
    time: '20:00', endTime: null, allDay: false, startsAt: null, endsAt: null,
    venueName: 'Enmore Theatre', venueAddress: null, suburb: 'Newtown', city: 'Sydney',
    isOnline: false, category: 'Music', subTags: [], isLGBTI: false, isFree: false,
    price: '$50', priceMin: 50, priceMax: 50, ticketUrl: null, sourceUrl: null,
    imageUrl: null, latitude: null, longitude: null,
    // Board-row extras that must not ride along:
    ...({ status: 'SCHEDULED', source: 'ticketmaster', promoTier: 'spotlight', friendsGoing: ['x'] } as any),
  })
  const keys = Object.keys(card)
  for (const banned of ['status', 'source', 'promoTier', 'friendsGoing', 'going', 'sponsored']) {
    assert.ok(!keys.includes(banned), `${banned} never leaves`)
  }
  assert.equal(card.title, 'Gig')
})

test('the doors are wired to the shared core, auth and capped bodies', () => {
  const promoterPage = read('../app/api/app/v1/promoters/[id]/route.ts')
  assert.ok(promoterPage.includes('resolvePublicPromoter(prisma, id)'))
  assert.ok(promoterPage.includes('promoterId: promoter.id'), 'events scoped by the board feed')
  assert.ok(promoterPage.includes('authenticateAppRequest(req).catch(() => null)'), 'optional auth')

  const promoterFollow = read('../app/api/app/v1/promoters/[id]/follow/route.ts')
  assert.ok(promoterFollow.includes('readJsonBodyCapped(req, FOLLOWS_BODY_MAX_BYTES)'))
  assert.ok(promoterFollow.includes('parseFollowBody(capped.value)'))
  assert.ok(promoterFollow.includes('followAgeGate(me.birthYear)'))
  assert.ok(
    promoterFollow.indexOf('if (!body.follow)') < promoterFollow.indexOf('followAgeGate(me.birthYear)'),
    'unfollow is judged before the age gate, so it is never gated',
  )
  assert.ok(promoterFollow.includes("code: 'self_follow'"))

  const venuePage = read('../app/api/app/v1/venues/[id]/route.ts')
  assert.ok(venuePage.includes('publicVenue(routeParam)'), 'web resolution order')
  assert.ok(venuePage.includes('venueId: venue.id'), 'events scoped by the board feed')
  assert.ok(!venuePage.includes('contactEmail'), 'no contact email at the door')

  const venueFollow = read('../app/api/app/v1/venues/[id]/follow/route.ts')
  assert.ok(venueFollow.includes('readJsonBodyCapped(req, FOLLOWS_BODY_MAX_BYTES)'))
  assert.ok(venueFollow.includes('venueKey(venue.name, venue.city)'), 'the web follow key')
  assert.ok(venueFollow.includes('followMetricAllowed(me.birthYear)'), 'metric is adult-only')
  assert.ok(
    venueFollow.indexOf('if (body.follow)') < venueFollow.indexOf('followAgeGate(me.birthYear)'),
    'only adding a follow is age-gated',
  )

  const following = read('../app/api/app/v1/me/following/route.ts')
  assert.ok(following.includes('isPublicPromoterProfile({'), 'same public predicate, batched')
  assert.ok(following.includes('PUBLIC_EVENT_AND'), 'next events use the public gate')

  const board = read('./board-feed.ts')
  assert.ok(board.includes('if (a.venueId) where.venueId = a.venueId'))
  assert.ok(!board.includes("sp.get('venueId')"), 'venue scope is never a public query param')
})
