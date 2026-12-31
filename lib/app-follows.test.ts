import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  boardCardPayload,
  followAgeGate,
  nextEventPayload,
  safeHttpUrl,
  safeSocialUrl,
  followMetricAllowed,
  followRateLimited,
  parseFollowBody,
  publicPromoterPayload,
  publicVenuePayload,
  nextEventEligibility,
  resolveListedVenue,
  resolveVenueRecord,
  compareNextEventCandidates,
  resolvePublicPromoter,
  setPromoterFollow,
  setTagFollow,
  setVenueFollow,
  type FollowDb,
  type PublicPromoterDb,
} from './app-follows'
import { AllowanceTxAbortedError, withAllowanceSavepoint } from './follow-allowance'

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
  // Serialising $transaction fake: parallel calls queue behind one
  // another exactly as the advisory lock serialises them in Postgres.
  let chain: Promise<unknown> = Promise.resolve()
  const store = {
    ...db,
    $transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      const run = chain.then(() => fn({ ...db, $executeRaw: async () => 1 }))
      chain = run.catch(() => undefined)
      return run
    },
  }
  return { db: store as unknown as FollowDb, promoterRows, venueRows }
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


test('corrupt birth years read unascertained at the gate and the metric', () => {
  for (const bad of [0, -5, 1800, 3000, 2027]) {
    assert.equal(followAgeGate(bad, NOW)?.code, 'age_declaration_required', String(bad))
    assert.equal(followMetricAllowed(bad, NOW), false, String(bad))
  }
})

test('the allowance counts attempts: unfollow never refunds, duplicates spend once', async () => {
  const { db, promoterRows } = fakeDb()
  let spent = 0
  const takeAllowance = async () => { spent += 1; return spent <= 2 }
  const on = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p1', follow: true, takeAllowance })
  assert.deepEqual(on, { status: 200, following: true, changed: true })
  const again = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p1', follow: true, takeAllowance })
  assert.equal(again.status === 200 && again.changed, false, 're-assert spends nothing')
  assert.equal(spent, 1)
  await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p1', follow: false, takeAllowance })
  const reAdd = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p1', follow: true, takeAllowance })
  assert.equal(reAdd.status, 200)
  assert.equal(spent, 2, 'the re-add spent a fresh allowance; the unfollow refunded nothing')
  await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p1', follow: false, takeAllowance })
  const blocked = await setPromoterFollow(db, { followerId: 'u1', promoterId: 'p2', follow: true, takeAllowance })
  assert.equal(blocked.status, 429, 'cap reached on attempts, not surviving rows')
  assert.equal(promoterRows.length, 0)
})

test('parallel duplicate follows serialise: one changed, one allowance', async () => {
  const { db, promoterRows } = fakeDb()
  let spent = 0
  const takeAllowance = async () => { spent += 1; return true }
  const input = { followerId: 'u1', promoterId: 'p1', follow: true, takeAllowance }
  const [a, b] = await Promise.all([setPromoterFollow(db, input), setPromoterFollow(db, input)])
  const changed = [a, b].filter((r) => r.status === 200 && r.changed)
  assert.equal(changed.length, 1, 'exactly one call actually inserted')
  assert.equal(spent, 1, 'exactly one allowance spent')
  assert.equal(promoterRows.length, 1)

  const venueInput = {
    userId: 'u1', key: 'sydney|enmore theatre', keys: ['sydney|enmore theatre'],
    venueName: 'Enmore Theatre', city: 'Sydney', follow: true, takeAllowance,
  }
  const [c, d] = await Promise.all([setVenueFollow(db, venueInput), setVenueFollow(db, venueInput)])
  assert.equal([c, d].filter((r) => r.status === 200 && r.changed).length, 1)
  assert.equal(spent, 2, 'venue duplicate spent no second allowance')
})

const nextRow = (over: Record<string, unknown> = {}) => ({
  id: 'e1', title: 'School Fete', date: new Date('2027-03-01T00:00:00Z'), endDate: null,
  time: '10:00', endTime: '14:00', allDay: false, startsAt: null, endsAt: null,
  venueName: '12 Smith Street Hall', venueAddress: '12 Smith Street', suburb: 'Newtown',
  city: 'Sydney', imageUrl: 'https://img.example/kids.jpg', promoterId: 'submitter1', venueId: null,
  communityKey: 'school-fundraisers', locationVisibility: 'PRECISE',
  childrenInImage: true, imageKidSafe: false, communityFlags: [],
  ...over,
}) as any

test('nextEvent redacts a community school listing and holds back private gatherings', () => {
  const shaped = nextEventPayload(nextRow(), NOW)
  assert.ok(shaped)
  assert.equal(shaped.imageUrl, null, 'children image never surfaces')
  assert.ok(!shaped.venueName.includes('12 Smith'), 'street address never surfaces')
  assert.equal(nextEventPayload(nextRow({ title: 'Private Party — invite only', communityKey: null }), NOW), null)
  assert.equal(nextEventPayload(nextRow({ title: 'School Formal', communityKey: null }), NOW), null)
  const plain = nextEventPayload(nextRow({
    title: 'Gig', communityKey: null, venueName: 'Enmore Theatre', childrenInImage: false,
  }), NOW)
  assert.equal(plain?.venueName, 'Enmore Theatre')
  assert.equal(plain?.imageUrl, 'https://img.example/kids.jpg')
})

test('card manifests are sanitised nested: no base on redaction, no internals ever', () => {
  const base = {
    id: 'e1', title: 'Gig', date: '2027-03-01T00:00:00.000Z', endDate: null,
    time: '20:00', endTime: null, allDay: false, startsAt: null, endsAt: null,
    venueName: 'Enmore Theatre', venueAddress: null, suburb: 'Newtown', city: 'Sydney',
    isOnline: false, category: 'Music', subTags: [], isLGBTI: false, isFree: false,
    price: null, priceMin: null, priceMax: null,
    ticketUrl: 'javascript:alert(1)', sourceUrl: '//evil.example/x',
    latitude: null, longitude: null,
  }
  const redacted = boardCardPayload({
    ...base, imageUrl: null,
    imageDisplay: { v: 1, base: 'https://cdn.example/kids', widths: [480], attempts: 2, hash: 'kids' },
    imageAsset: { status: 'OK', width: 800, height: 600, variants: { base: 'https://cdn.example/kids', sizes: { card: [400] } } },
  } as any)
  assert.equal(redacted.imageDisplay, null, 'redacted image has no derivative base')
  assert.equal(redacted.imageAsset, null)
  assert.equal(redacted.ticketUrl, null)
  assert.equal(redacted.sourceUrl, null)

  const kept = boardCardPayload({
    ...base, ticketUrl: 'https://tickets.example/x', sourceUrl: '/events/e1',
    imageUrl: 'https://img.example/poster.jpg',
    imageDisplay: { v: 1, base: 'https://cdn.example/poster', widths: [480, 960], pending: false, attempts: 3, hash: 'poster', sourceUrl: 'https://img.example/poster.jpg' },
    imageAsset: { status: 'OK', width: 800, height: 600, sourceUrl: 'https://img.example/poster.jpg', variants: { base: 'https://cdn.example/poster', sizes: { card: [400, 800] }, v: 1 } },
  } as any)
  assert.deepEqual(kept.imageDisplay, { v: 1, base: 'https://cdn.example/poster', widths: [480, 960] })
  assert.deepEqual(kept.imageAsset, {
    width: 800, height: 600,
    variants: { base: 'https://cdn.example/poster', sizes: { card: [400, 800] }, v: 1 },
  })
  assert.ok(!JSON.stringify(kept).includes('secret-hash'))
  assert.ok(!JSON.stringify(kept).includes('attempts'))
  assert.equal(kept.sourceUrl, '/events/e1', 'site-relative links pass')
})

test('safe urls: relative passes, protocol-relative and schemes refuse, handles normalise', () => {
  assert.equal(safeHttpUrl('/placeholders/card.webp'), '/placeholders/card.webp')
  assert.equal(safeHttpUrl('//evil.example/x'), null)
  assert.equal(safeHttpUrl('javascript:alert(1)'), null)
  assert.equal(safeSocialUrl('@enmoretheatre', 'instagram.com'), 'https://instagram.com/enmoretheatre')
  assert.equal(safeSocialUrl('enmore.theatre', 'facebook.com'), 'https://facebook.com/enmore.theatre')
  assert.equal(safeSocialUrl('a/b', 'instagram.com'), null)
  // Host allowlist per network, userinfo tricks refused.
  assert.equal(safeSocialUrl('https://www.instagram.com/enmore/', 'instagram.com'), 'https://www.instagram.com/enmore/')
  assert.equal(safeSocialUrl('https://m.facebook.com/enmore', 'facebook.com'), 'https://m.facebook.com/enmore')
  assert.equal(safeSocialUrl('https://instagram.com@evil.example/enmore', 'instagram.com'), null)
  assert.equal(safeSocialUrl('https://user:pass@instagram.com/enmore', 'instagram.com'), null)
  assert.equal(safeSocialUrl('https://instagram.com.evil.example/enmore', 'instagram.com'), null)
  assert.equal(safeSocialUrl('https://evilinstagram.com/enmore', 'instagram.com'), null)
  assert.equal(safeSocialUrl('https://facebook.com/enmore', 'instagram.com'), null, 'wrong network host')
  assert.equal(safeSocialUrl('https://instagram.com:8443/enmore', 'instagram.com'), null, 'social URLs refuse explicit ports (RED 793 M9)')
})

test('payload text and lists are bounded', () => {
  const promoter = publicPromoterPayload(
    { id: 'p1', orgName: 'Harbour Nights', bio: 'x'.repeat(5000), website: null, image: null, homeCity: 'Sydney' },
    { claimed: false, followers: 0, following: false },
  )
  assert.equal(promoter.bio?.length, 2000)
  const venue = publicVenuePayload(
    {
      id: 'v1', name: 'Enmore Theatre', city: 'Sydney', address: null,
      website: null, description: 'y'.repeat(9000), contactPhone: null,
      instagram: '@enmore', facebook: null,
      categories: Array.from({ length: 60 }, () => 'Music'), facilities: [],
      accessibilityInfo: null, gettingThere: null, hoursNote: null,
      logoUrl: null, photos: [], announcement: 'z'.repeat(3000),
      openTime: null, closeTime: null, latitude: null, longitude: null, managed: true,
    },
    { following: false },
  )
  assert.equal(venue.description?.length, 4000)
  assert.equal(venue.announcement?.length, 1000)
  assert.equal(venue.categories.length, 24)
  assert.equal(venue.instagram, 'https://instagram.com/enmore')
})

test('the web doors run through the same core and gates as the app doors', () => {
  const webPromoter = read('../app/api/promoters/[id]/follow/route.ts')
  assert.ok(webPromoter.includes('parseFollowBody(capped.value)'), 'strict body, no default-true')
  assert.ok(webPromoter.includes('resolvePublicPromoter(prisma, id)'), 'public target only')
  assert.ok(webPromoter.includes('followAgeGate(account?.birthYear)'), 'age gate from the account row')
  assert.ok(webPromoter.includes('takeFollowAllowance(me.id, tx)'), 'hourly cap')
  assert.ok(
    webPromoter.indexOf('if (!body.follow)') < webPromoter.indexOf('followAgeGate(account?.birthYear)'),
    'unfollow judged before the age gate',
  )
  assert.ok(!webPromoter.includes("role !== 'ADMIN'"), 'admin accounts are not followable targets')

  const webFollows = read('../app/api/me/follows/route.ts')
  assert.ok(webFollows.includes("typeof body.follow !== 'boolean'"), 'strict boolean')
  assert.ok(webFollows.includes('followAgeGate(account?.birthYear)'))
  assert.ok(webFollows.includes('setVenueFollow(prisma,'), 'shared venue core')
  assert.ok(webFollows.includes('takeFollowAllowance(me.id, tx)'))
  assert.ok(webFollows.includes('result.changed && metricAllowed'), 'metric only on actual change, adults only')
  assert.ok(webFollows.includes('PUBLIC_EVENT_AND'), 'venue add needs a public target')
  assert.ok(!webFollows.includes('body.follow !== false'), 'no default-true')

  const appPromoter = read('../app/api/app/v1/promoters/[id]/follow/route.ts')
  const appVenue = read('../app/api/app/v1/venues/[id]/follow/route.ts')
  assert.ok(appPromoter.includes('takeFollowAllowance(me.id, tx)'))
  assert.ok(appVenue.includes('takeFollowAllowance(me.id, tx)'))
  assert.ok(
    appVenue.indexOf('if (!venue && body.follow)') < appVenue.indexOf('followAgeGate(me.birthYear)'),
    'venue unfollow judged before resolve/age gate, so a deleted venue still unfollows',
  )

  const following = read('../app/api/app/v1/me/following/route.ts')
  assert.ok(following.includes('nextEventPayload(event)'), 'next events shaped, not raw')
  assert.ok(following.includes('communityKey: true'), 'redaction fields selected')
  assert.ok(following.includes('organiserNamesClaimed(promoterIds)'), 'claimed flags batched')
  assert.ok(following.includes('truncated'), 'truncation is declared, not silent')
})

test('safe urls refuse backslash host swaps and dot handles', () => {
  assert.equal(safeHttpUrl('/\\evil.example/x'), null)
  assert.equal(safeHttpUrl('\\/evil.example/x'), null)
  assert.equal(safeHttpUrl('https:\\\\evil.example/x'), null)
  assert.equal(safeHttpUrl('https://example.com/a\\b'), null)
  assert.equal(safeHttpUrl('/events/e1'), '/events/e1')
  assert.equal(safeSocialUrl('..', 'instagram.com'), null)
  assert.equal(safeSocialUrl('.', 'instagram.com'), null)
  assert.equal(safeSocialUrl('.enmore', 'instagram.com'), null)
  assert.equal(safeSocialUrl('enmore.', 'instagram.com'), null)
  assert.equal(safeSocialUrl('enmore..theatre', 'instagram.com'), null)
  assert.equal(safeSocialUrl('enmore.theatre', 'instagram.com'), 'https://instagram.com/enmore.theatre')
})

test('listed venue: city must agree, canonical spelling wins, no-city is deterministic', () => {
  const rows = [
    { venueName: 'Enmore Theatre', city: 'Sydney' },
    { venueName: 'Enmore Theatre', city: 'Sydney' },
  ]
  assert.equal(resolveListedVenue(rows, 'Perth'), null, 'invented name+city pair refused')
  assert.deepEqual(resolveListedVenue(rows, 'sydney'), { venueName: 'Enmore Theatre', city: 'Sydney' })
  const multi = [
    { venueName: 'The Tivoli', city: 'Sydney' },
    { venueName: 'The Tivoli', city: 'Brisbane' },
  ]
  assert.deepEqual(resolveListedVenue(multi, null), { venueName: 'The Tivoli', city: 'Brisbane' }, 'declared rule: first city alphabetical')
  assert.deepEqual(resolveListedVenue(multi, 'Sydney'), { venueName: 'The Tivoli', city: 'Sydney' })
  assert.equal(resolveListedVenue([], null), null)
})

test('tag toggles serialise: parallel adds change once, no lost update', async () => {
  const { db } = fakeDb()
  let tags: string[] = []
  const store = {
    ...(db as any),
    user: {
      async findUnique() { return { preferredCategories: [...tags] } },
      async update({ data }: any) { tags = [...data.preferredCategories]; return {} },
    },
  }
  // The fake $transaction spreads the follow delegates only; wrap so
  // the tx also carries the user delegate, as Prisma's does.
  const origTx = (db as any).$transaction.bind(db)
  store.$transaction = (fn: any) => origTx((tx: any) => fn({ ...tx, user: store.user }))
  const [a, b] = await Promise.all([
    setTagFollow(store, { userId: 'u1', tag: 'Music', follow: true }),
    setTagFollow(store, { userId: 'u1', tag: 'Music', follow: true }),
  ])
  assert.equal([a, b].filter((r) => r.changed).length, 1, 'exactly one change, one metric')
  const [c, d] = await Promise.all([
    setTagFollow(store, { userId: 'u1', tag: 'Arts', follow: true }),
    setTagFollow(store, { userId: 'u1', tag: 'Food', follow: true }),
  ])
  assert.ok(c.changed && d.changed)
  assert.deepEqual([...tags].sort(), ['Arts', 'Food', 'Music'], 'neither parallel update lost')
})

test('next-event eligibility carries the null-endsAt ongoing arm', () => {
  const floor = new Date('2026-06-14T00:00:00Z')
  const where = nextEventEligibility(floor, NOW)
  assert.ok(
    where.OR.some((arm: any) => arm.endsAt === null && arm.endDate?.gte === floor),
    'ongoing multi-day run with no endsAt qualifies inside its span',
  )
})

test('follow doors carry explicit no-store 405s and web 401s are no-store', () => {
  for (const rel of [
    '../app/api/app/v1/promoters/[id]/follow/route.ts',
    '../app/api/app/v1/venues/[id]/follow/route.ts',
    '../app/api/app/v1/promoters/[id]/route.ts',
    '../app/api/app/v1/venues/[id]/route.ts',
    '../app/api/app/v1/me/following/route.ts',
    '../app/api/promoters/[id]/follow/route.ts',
    '../app/api/me/follows/route.ts',
  ]) {
    const src = read(rel)
    for (const method of ['PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      assert.ok(src.includes(`export async function ${method}()`), `${rel} ${method} explicit`)
    }
    assert.ok(src.includes("'cache-control': 'no-store'"), `${rel} no-store`)
  }
  const session = read('./session.ts')
  assert.ok(session.includes("status: 401, headers: { 'cache-control': 'no-store' }"), 'web unauthorized() is no-store')
  const webFollows = read('../app/api/me/follows/route.ts')
  assert.ok(webFollows.includes('resolveListedVenue(listedRows, city)'), 'listed arm judges city agreement')
  assert.ok(webFollows.includes('setTagFollow(prisma,'), 'tag arm under the follow lock')
  const following = read('../app/api/app/v1/me/following/route.ts')
  assert.ok(following.includes('nextEventEligibility(floor)'), 'ongoing arm wired')
  assert.ok(following.includes('promoterCandidates') && following.includes('venueCandidates'), 'per-kind candidate windows')
})

test('detail, related, home and featured shaping sanitise manifests nested', () => {
  const detail = read('./event-detail.ts')
  assert.ok(detail.includes('sanitisePublicImage(presentListing(rest))'), 'detail event sanitised')
  assert.ok(detail.includes('sanitisePublicImage(presentListing(redactCommunityPublic(row)))'), 'related rows sanitised')
  assert.ok(detail.includes("'event-core-v33'"), 'detail cache key bumped past raw manifests')
  const home = read('../app/api/me/home/route.ts')
  assert.ok(home.includes('sanitisePublicImage(presentListing(opened))'), 'home rail sanitised')
  const featured = read('../app/api/featured/route.ts')
  assert.ok(featured.includes('sanitisePublicImage(rest'), 'featured asset sanitised, null-image included')
  assert.ok(featured.includes('redactCommunityPublic(row'), 'featured redaction on every arm')
  assert.ok(featured.includes('AND: [...FEATURED_AND]'), 'promotions arm discovery-filtered (cheap prefilter + JS judgement, RED 801 M2)')
  assert.ok(featured.includes("'featured-v26'"), 'featured cache key bumped')
  const boosts = read('./sponsorship-store.ts')
  assert.ok(boosts.includes('CHEAP_NOT_CANCELLED_PREFILTER'), 'featuredBoosts discovery-filtered (cheap prefilter + JS judgement, RED 801 M2)')
  const listing = read('../app/local/listing-load.ts')
  assert.ok(listing.includes('publicImageAsset(imageAsset, imagePath ? publicUrl(imagePath) : sourceImageUrl)'), 'local detail asset public or null')
  assert.ok(!listing.includes('as ClientImage'), 'local detail never casts the raw asset into the payload')
  const seo = read('./seo-server.ts')
  assert.ok(seo.includes('presentListing(redactCommunityPublic(f))'), 'landing rows redacted once at construction')
  assert.ok(seo.includes('stripCommunityGateFields(sanitisePublicImage(e))'), 'landing slice sanitised, never re-redacted')
  assert.ok(seo.includes("'landing-data-v12'"), 'landing cache key bumped')
  const board = read('./board-feed.ts')
  assert.ok(board.includes("'board-events-v30'"), 'board cache key bumped past blur fields')
})

test('board card clears blur/colour/dims with a redacted image, keeps them when present', () => {
  const base = {
    id: 'e1', title: 'Gig', date: '2026-12-05', endDate: null, time: '19:00', endTime: null,
    allDay: false, startsAt: null, endsAt: null, venueName: 'Hall', venueAddress: null,
    suburb: null, city: 'Sydney', isOnline: false, category: 'Music', subTags: [],
    isLGBTI: false, isFree: true, price: null, priceMin: null, priceMax: null,
    ticketUrl: null, sourceUrl: null, latitude: null, longitude: null,
    imageWidth: 800, imageHeight: 600, imageColor: '#123', imageBlur: 'data:,KIDS',
    imageDisplay: { v: 1, base: 'https://cdn.example/kids', widths: [480], hash: 'kids' },
    imageAsset: { status: 'OK', width: 800, height: 600, variants: { base: 'https://cdn.example/kids', sizes: { card: [400] } } },
  }
  const redacted = boardCardPayload({ ...base, imageUrl: null } as any)
  assert.equal(redacted.imageBlur, null)
  assert.equal(redacted.imageColor, null)
  assert.equal(redacted.imageWidth, null)
  assert.equal(redacted.imageHeight, null)
  assert.equal(redacted.imageDisplay, null)
  assert.equal(redacted.imageAsset, null)
  assert.ok(!JSON.stringify(redacted).includes('KIDS'))
  const kept = boardCardPayload({ ...base, imageUrl: 'https://img.example/p.jpg' } as any)
  assert.equal(kept.imageBlur, 'data:,KIDS', 'present image keeps placeholder contract')
  assert.ok(!JSON.stringify(kept).includes('hash'))
})

test('venue record resolution: exact key wins, else declared alphabetical rule', () => {
  const rows = [
    { key: 'perth|enmore theatre', name: 'Enmore Theatre', city: 'Perth' },
    { key: 'sydney|enmore theatre', name: 'Enmore Theatre', city: 'Sydney' },
    { key: 'adelaide|enmore theatre', name: 'Enmore Theatre', city: 'Adelaide' },
  ]
  assert.equal(resolveVenueRecord(rows, { key: 'sydney|enmore theatre', city: null })?.city, 'Sydney', 'exact key')
  assert.equal(resolveVenueRecord(rows, { key: 'enmore theatre', city: null })?.city, 'Adelaide', 'no city: first city alphabetical, as listed arm')
  assert.equal(resolveVenueRecord(rows, { key: 'enmore theatre', city: 'Perth' })?.city, 'Perth')
  assert.equal(resolveVenueRecord(rows, { key: 'enmore theatre', city: 'Darwin' }), null)
})

test('next-event ordering: upcoming today before ongoing from an earlier date', () => {
  const today = new Date('2026-12-31T00:00:00Z')
  const ongoing = { id: 'a', date: new Date('2026-12-28T00:00:00Z'), time: '10:00' }
  const tonight = { id: 'b', date: today, time: '20:00' }
  const tomorrow = { id: 'c', date: new Date('2027-01-01T00:00:00Z'), time: '09:00' }
  const sorted = [ongoing, tomorrow, tonight].sort((x, y) => compareNextEventCandidates(x, y, today))
  assert.deepEqual(sorted.map((r) => r.id), ['b', 'c', 'a'])
})

test('allowance counter failure inside the transaction fails open via savepoint rollback', async () => {
  const statements: string[] = []
  const client = {
    $queryRaw: async () => { throw new Error('counter down') },
    $executeRaw: async (strings: TemplateStringsArray) => { statements.push(strings.join('?')); return 1 },
  }
  const allowed = await withAllowanceSavepoint(client as any, async () => { throw new Error('counter down') })
  assert.equal(allowed, true, 'fail open')
  assert.deepEqual(statements, [
    'SAVEPOINT follow_allowance',
    'ROLLBACK TO SAVEPOINT follow_allowance',
    'RELEASE SAVEPOINT follow_allowance',
  ], 'aborted state cleared so the follow insert can commit')
  statements.length = 0
  assert.equal(await withAllowanceSavepoint(client as any, async () => false), false, 'cap verdict passes through')
  assert.deepEqual(statements, ['SAVEPOINT follow_allowance', 'RELEASE SAVEPOINT follow_allowance'])
})

test('social allowlist: plausible hosts pass, http and non-profile paths refuse', () => {
  assert.equal(safeSocialUrl('https://web.facebook.com/enmore', 'facebook.com'), 'https://web.facebook.com/enmore')
  assert.equal(safeSocialUrl('https://l.facebook.com/enmore', 'facebook.com'), null, 'redirector host is never a profile')
  assert.equal(safeSocialUrl('https://www.threads.com/@enmore', 'threads.net'), 'https://www.threads.com/@enmore')
  assert.equal(safeSocialUrl('https://threads.net/@enmore', 'threads.net'), 'https://threads.net/@enmore')
  assert.equal(safeSocialUrl('https://youtu.be/abc123', 'youtube.com'), null, 'youtu.be is a video shortlink, not a channel profile')
  assert.equal(safeSocialUrl('https://au.linkedin.com/company/enmore', 'linkedin.com'), 'https://au.linkedin.com/company/enmore')
  assert.equal(safeSocialUrl('https://m.instagram.com/enmore', 'instagram.com'), 'https://m.instagram.com/enmore')
  assert.equal(safeSocialUrl('http://instagram.com/enmore', 'instagram.com'), null, 'https only')
  assert.equal(safeSocialUrl('https://instagram.com/', 'instagram.com'), null, 'root is not a profile')
  assert.equal(safeSocialUrl('https://instagram.com/login', 'instagram.com'), null, 'reserved path')
  assert.equal(safeSocialUrl('https://facebook.com/sharer/sharer.php', 'facebook.com'), null, 'share path')
  assert.equal(safeSocialUrl('https://linkedin.com/feed', 'linkedin.com'), null, 'linkedin needs a profile path')
  assert.equal(safeSocialUrl('https://youtube.com/watch?v=abc', 'youtube.com'), null, 'watch path is not a channel')
  assert.equal(safeSocialUrl('https://youtube.com/@enmore', 'youtube.com'), 'https://youtube.com/@enmore')
  assert.equal(safeSocialUrl('https://evil.au.linkedin.com/company/x', 'linkedin.com'), null, 'deep subdomain refused')
})

test('venue record ambiguity: duplicate exact keys and collation resolve deterministically', () => {
  const dupes = [
    { id: 'v2', key: 'sydney|hall', name: 'Hall', city: 'Sydney' },
    { id: 'v1', key: 'sydney|hall', name: 'Hall', city: 'Sydney' },
  ]
  assert.equal(resolveVenueRecord(dupes, { key: 'sydney|hall', city: null })?.id, 'v1', 'duplicate exact keys by id, not row order')
  assert.equal(resolveVenueRecord([...dupes].reverse(), { key: 'sydney|hall', city: null })?.id, 'v1')
  const rows = [
    { id: 'b', key: 'perth|hall', name: 'Hall', city: 'Perth' },
    { id: 'a', key: 'adelaide|hall', name: 'Hall', city: 'Adelaide' },
  ]
  assert.equal(resolveVenueRecord(rows, { key: 'hall', city: null })?.city, 'Adelaide', 'folded codepoint order, no locale collation')
})

test('next-event ordering: city-local bucket and numeric time', () => {
  const perthToday = new Date('2026-12-31T00:00:00Z')
  const sydneyToday = new Date('2027-01-01T00:00:00Z')
  const todayFor = (city?: string | null) => city === 'Perth' ? perthToday : sydneyToday
  const perthTonight = { id: 'p', city: 'Perth', date: perthToday, time: '9:00' }
  const sydneyOngoing = { id: 's', city: 'Sydney', date: perthToday, time: '10:00' }
  const sorted = [sydneyOngoing, perthTonight].sort((x, y) => compareNextEventCandidates(x, y, todayFor))
  assert.deepEqual(sorted.map((r) => r.id), ['p', 's'], 'Perth row is upcoming on its own city today')
  const nine = { id: 'nine', city: 'Sydney', date: sydneyToday, time: '9:00' }
  const ten = { id: 'ten', city: 'Sydney', date: sydneyToday, time: '10:00' }
  assert.deepEqual([ten, nine].sort((x, y) => compareNextEventCandidates(x, y, todayFor)).map((r) => r.id), ['nine', 'ten'], '9:00 before 10:00 numerically')
})

test('allowance savepoint: every throw point fails open, cap verdict survives release failure', async () => {
  const failing = (failOn: string[]) => ({
    $executeRaw: async (strings: TemplateStringsArray) => {
      const sql = strings.join('?')
      if (failOn.some((f) => sql.startsWith(f))) throw new Error(`down: ${sql}`)
      return 1
    },
  })
  assert.equal(await withAllowanceSavepoint(failing(['SAVEPOINT']) as any, async () => false), true, 'savepoint throws: fail open')
  assert.equal(await withAllowanceSavepoint(failing(['ROLLBACK', 'RELEASE']) as any, async () => { throw new Error('take down') }), true, 'take + housekeeping throw: fail open')
  assert.equal(await withAllowanceSavepoint(failing(['RELEASE']) as any, async () => true), true, 'release throws after allow: allow stands')
  assert.equal(await withAllowanceSavepoint(failing(['RELEASE']) as any, async () => false), false, 'release throws after cap verdict: cap stands, never bypassed')
  assert.equal(await withAllowanceSavepoint(failing(['SAVEPOINT', 'ROLLBACK', 'RELEASE']) as any, async () => false), true, 'all housekeeping throws: fail open')
})

test('social links are profile-shaped only, redirectors refused', () => {
  assert.equal(safeSocialUrl('https://l.facebook.com/l.php?u=https://evil.example', 'facebook.com'), null, 'redirector')
  assert.equal(safeSocialUrl('https://www.facebook.com/events/123', 'facebook.com'), null, 'event is not a profile')
  assert.equal(safeSocialUrl('https://www.facebook.com/profile.php?id=61596638167228', 'facebook.com'), 'https://www.facebook.com/profile.php?id=61596638167228')
  assert.equal(safeSocialUrl('https://www.instagram.com/p/ABC123/', 'instagram.com'), null, 'post is not a profile')
  assert.equal(safeSocialUrl('https://www.instagram.com/reel/ABC123/', 'instagram.com'), null)
  assert.equal(safeSocialUrl('https://www.linkedin.com/in/', 'linkedin.com'), null, 'empty typed prefix')
  assert.equal(safeSocialUrl('https://www.linkedin.com/in/jane-doe', 'linkedin.com'), 'https://www.linkedin.com/in/jane-doe')
  assert.equal(safeSocialUrl('https://www.linkedin.com/company/', 'linkedin.com'), null)
  assert.equal(safeSocialUrl('https://www.youtube.com/@', 'youtube.com'), null, 'bare @')
  assert.equal(safeSocialUrl('https://www.youtube.com/@vibepeep', 'youtube.com'), 'https://www.youtube.com/@vibepeep')
  assert.equal(safeSocialUrl('https://www.youtube.com/channel/', 'youtube.com'), null)
  assert.equal(safeSocialUrl('https://www.youtube.com/watch?v=abc', 'youtube.com'), null)
  assert.equal(safeSocialUrl('events', 'facebook.com'), null, 'reserved bare handle')
})

test('allowance savepoint: an unrecoverable aborted transaction is declared, not failed open', async () => {
  const client = {
    $executeRaw: async (strings: TemplateStringsArray) => { throw new Error(`down: ${strings.join('?')}`) },
  }
  await assert.rejects(
    withAllowanceSavepoint(client as any, async () => true),
    AllowanceTxAbortedError,
  )
})
