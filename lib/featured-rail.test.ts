import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dateKeyOf, rankBoard } from './listing-window'
import {
  CROWD_FLOOR,
  CROWD_TARGET,
  buildFeaturedRail,
  isAllDayCard,
  isEveningDaypart,
  isTimedTonightCard,
  leadWithTimedTonight,
  orderPaidPlacements,
  type CrowdCard,
  type FeaturedRailInput,
} from './featured-rail'

const day = '2026-10-31'
const city = 'Sydney'

function card(over: Partial<CrowdCard> & { id: string }): CrowdCard {
  return {
    title: over.title ?? over.id,
    date: `${day}T00:00:00.000Z`,
    time: '20:00',
    endTime: '22:00',
    city,
    status: 'SCHEDULED',
    duplicateOfId: null,
    venueName: 'Venue',
    saves: 0,
    attendees: 0,
    views: 0,
    imageUrl: null,
    tier: 'HOT',
    sponsored: false,
    ...over,
  }
}

function paid(over: Partial<CrowdCard> & { id: string }): CrowdCard {
  return card({ sponsored: true, tier: 'GOLD', time: '19:00', endTime: '22:00', ...over })
}

function rail(over: Partial<FeaturedRailInput<CrowdCard>> & { nowMinutes: number }): CrowdCard[] {
  return buildFeaturedRail({
    today: [],
    upcoming: [],
    imaged: [],
    sponsored: [],
    day,
    city,
    ...over,
  })
}

function ids(rows: { id?: string }[]) {
  return rows.map((row) => row.id)
}

test('an empty now-window still returns popular upcoming events and paid placements', () => {
  const nowMinutes = 10 * 60
  const today = [
    card({ id: 'ended', time: '08:00', endTime: '09:00', saves: 500 }),
    card({ id: 'called-off', time: '19:00', endTime: '22:00', status: 'CANCELLED', saves: 500 }),
    card({ id: 'copy', time: '19:00', endTime: '22:00', duplicateOfId: 'ended', saves: 500 }),
  ]
  const upcoming = [
    card({ id: 'week-pop', date: '2026-11-06T00:00:00.000Z', time: '19:00', saves: 12, attendees: 3, views: 40 }),
    card({ id: 'later-pop', date: '2026-11-12T00:00:00.000Z', time: '19:00', saves: 80, attendees: 10, views: 90 }),
    card({ id: 'week-cancel', date: '2026-11-04T00:00:00.000Z', status: 'CANCELLED', saves: 200 }),
    card({ id: 'week-dup', date: '2026-11-05T00:00:00.000Z', duplicateOfId: 'week-pop', saves: 200 }),
  ]
  const sponsored = [
    paid({ id: 'paid-nov', date: '2026-11-07T00:00:00.000Z', tier: 'GOLD' }),
    paid({ id: 'paid-feb', date: '2027-02-14T00:00:00.000Z', tier: 'SILVER' }),
    paid({ id: 'paid-off', date: '2026-11-08T00:00:00.000Z', status: 'CANCELLED', tier: 'GOLD' }),
    paid({ id: 'paid-copy', date: '2026-11-09T00:00:00.000Z', duplicateOfId: 'paid-nov', tier: 'GOLD' }),
  ]
  const windowRows = [...today, ...upcoming, ...sponsored]
  const ranked = rankBoard(windowRows, { window: 'now', day, nowMinutes, dropEnded: true })
  const nowWindow = [...ranked.lead, ...ranked.soon, ...ranked.still, ...ranked.allday, ...ranked.possibly]
  assert.deepEqual(ids(nowWindow), [])

  const keptPaid = orderPaidPlacements(sponsored, { day, city, nowMinutes })
  assert.deepEqual(ids(keptPaid), ['paid-nov', 'paid-feb'])

  const items = rail({ today, upcoming, sponsored, nowMinutes })
  assert.equal(items[0]?.id, 'week-pop')
  assert.ok(items.some((row) => row.id === 'week-pop'))
  assert.ok(items.some((row) => row.id === 'later-pop'))
  assert.ok(items.findIndex((row) => row.id === 'week-pop') < items.findIndex((row) => row.id === 'later-pop'))
  const paidRows = items.filter((row) => row.sponsored)
  assert.ok(paidRows.length > 0)
  assert.equal(paidRows[0]?.id, 'paid-nov')
  assert.equal(paidRows[0]?.tier, 'GOLD')
  assert.ok(paidRows.length / items.length <= 1 / 3 + 1e-9)
  assert.equal(items.some((row) => ['ended', 'called-off', 'copy', 'week-cancel', 'week-dup', 'paid-off', 'paid-copy'].includes(row.id)), false)
})

test('crowd favourites fill on now, then today by saves, then the next week soonest', () => {
  const nowMinutes = 14 * 60
  const today = [
    card({ id: 'still-on', time: '09:00', endTime: '18:00', saves: 0 }),
    card({ id: 'soon', time: '16:30', endTime: '18:00', saves: 0 }),
    card({ id: 'going', time: '19:00', endTime: '21:00', saves: 5, attendees: 4, views: 1 }),
    card({ id: 'views', time: '18:00', endTime: '20:00', saves: 5, attendees: 0, views: 50 }),
    card({ id: 'tonight', time: '21:00', endTime: '23:00', saves: 2, attendees: 0, views: 0 }),
    card({ id: 'ended', time: '08:00', endTime: '09:00', saves: 100 }),
    card({ id: 'moved', time: '16:00', endTime: '18:00', status: 'RESCHEDULED', saves: 1 }),
  ]
  const upcoming = [
    card({ id: 'in-ten', date: '2026-11-10T00:00:00.000Z', saves: 100 }),
    card({ id: 'tomorrow-quiet', date: '2026-11-01T00:00:00.000Z', saves: 1 }),
    card({ id: 'tomorrow-loud', date: '2026-11-01T00:00:00.000Z', time: '21:00', saves: 30 }),
    card({ id: 'saturday', date: '2026-11-07T00:00:00.000Z', saves: 20 }),
  ]
  const organic = rail({ today, upcoming, nowMinutes }).filter((row) => !row.sponsored)
  assert.deepEqual(ids(organic), [
    'moved', 'soon', 'still-on',
    'going', 'views', 'tonight',
    'tomorrow-loud', 'saturday',
  ])
  assert.equal(organic.some((row) => row.id === 'ended' || row.id === 'tomorrow-quiet' || row.id === 'in-ten'), false)
  assert.equal(organic.length, CROWD_TARGET)
})

test('a thin rail fills to the floor with upcoming events that have images', () => {
  assert.equal(CROWD_FLOOR, 4)
  assert.equal(CROWD_TARGET, 8)
  const upcoming = [card({ id: 'only', date: '2026-11-06T00:00:00.000Z', saves: 4, imageUrl: null })]
  const imaged = [
    card({ id: 'pic-late', date: '2026-11-20T00:00:00.000Z', imageUrl: 'https://cdn.example/late.jpg' }),
    card({ id: 'pic-soon', date: '2026-11-02T00:00:00.000Z', imageUrl: 'https://cdn.example/soon.jpg' }),
    card({ id: 'pic-mid', date: '2026-11-04T00:00:00.000Z', imageAsset: { status: 'OK' }, imageUrl: null }),
    card({ id: 'blank', date: '2026-11-01T00:00:00.000Z', imageUrl: '   ' }),
    card({ id: 'failed', date: '2026-11-01T00:00:00.000Z', imageUrl: null, imageAsset: { status: 'FAILED' } }),
    card({ id: 'pic-extra', date: '2026-11-03T00:00:00.000Z', imageUrl: 'https://cdn.example/extra.jpg' }),
    card({ id: 'pic-fifth', date: '2026-11-05T00:00:00.000Z', imageUrl: 'https://cdn.example/fifth.jpg' }),
  ]
  const sponsored = [paid({ id: 'paid-nov', date: '2026-11-07T00:00:00.000Z' })]
  const items = rail({ upcoming, imaged, sponsored, nowMinutes: 10 * 60 })
  const organic = items.filter((row) => !row.sponsored)
  assert.deepEqual(ids(organic), ['only', 'pic-soon', 'pic-extra', 'pic-fifth'], 'asset-only pic-mid is not imaged: its asset nulls with the absent image')
  assert.equal(organic.length, CROWD_FLOOR)
  assert.ok(items.some((row) => row.id === 'paid-nov' && row.sponsored && row.tier === 'GOLD'))
  assert.equal(items.some((row) => ['blank', 'failed', 'pic-late', 'pic-mid'].includes(row.id)), false)
})

test('paid placements on now lead, and later paid placements stay in package order', () => {
  const nowMinutes = 10 * 60
  const sponsored = [
    paid({ id: 'later-gold', date: `${day}T00:00:00.000Z`, time: '21:00', endTime: '23:00', tier: 'GOLD' }),
    paid({ id: 'future-gold', date: '2026-11-07T00:00:00.000Z', tier: 'GOLD' }),
    paid({ id: 'now-silver', time: '09:30', endTime: '12:00', tier: 'SILVER' }),
    paid({ id: 'ended-gold', time: '08:00', endTime: '09:00', tier: 'GOLD' }),
  ]
  const ordered = orderPaidPlacements(sponsored, { day, city, nowMinutes })
  assert.deepEqual(ids(ordered), ['now-silver', 'later-gold', 'future-gold'])
  const items = rail({ sponsored, nowMinutes })
  assert.deepEqual(ids(items), ['now-silver', 'later-gold', 'future-gold'])
  assert.ok(items.every((row) => row.sponsored))
})

test('an overnight listing that finished this morning is not still hot', () => {
  const nowMinutes = 23 * 60 + 4
  const today = [
    card({
      id: 'ended-overnight',
      date: '2026-10-30T00:00:00.000Z',
      endDate: `${day}T00:00:00.000Z`,
      time: '20:30',
      endTime: '03:00',
      saves: 80,
    }),
    card({
      id: 'ended-late',
      date: '2026-10-30T00:00:00.000Z',
      endDate: `${day}T00:00:00.000Z`,
      time: '21:00',
      endTime: '04:00',
      saves: 40,
    }),
    card({
      id: 'still-today',
      date: '2026-10-30T00:00:00.000Z',
      endDate: `${day}T00:00:00.000Z`,
      time: '10:00',
      endTime: '23:30',
      saves: 2,
    }),
    card({ id: 'on-now', time: '20:30', endTime: '23:30', saves: 1 }),
  ]
  const items = rail({ today, nowMinutes })
  assert.deepEqual(ids(items), ['on-now', 'still-today'])
})

test('eight events on now leave no room for a later crowd favourite', () => {
  const today = Array.from({ length: 8 }, (_, i) => card({
    id: `live-${i}`,
    time: '09:00',
    endTime: '12:30',
    title: `Live ${i}`,
    saves: i,
  }))
  const upcoming = [card({ id: 'blockbuster', date: '2026-11-06T00:00:00.000Z', saves: 1000 })]
  const organic = rail({ today, upcoming, nowMinutes: 10 * 60 }).filter((row) => !row.sponsored)
  assert.equal(organic.length, CROWD_TARGET)
  assert.equal(organic.some((row) => row.id === 'blockbuster'), false)
})

test('duplicate occurrences collapse to the current one and past dates drop', () => {
  const showDay = '2026-11-01'
  const nowMinutes = 6 * 60 + 40
  const sculpture = (id: string, date: string, over: Partial<CrowdCard> = {}) => card({
    id,
    title: 'Sculpture by the Sea, Bondi',
    venueName: 'Bondi to Tamarama Coastal Walk',
    city: 'Sydney',
    date: `${date}T00:00:00.000Z`,
    endDate: '2026-11-02T00:00:00.000Z',
    time: '06:00',
    endTime: '18:00',
    imageUrl: null,
    ...over,
  })
  const items = rail({
    day: showDay,
    nowMinutes,
    today: [
      sculpture('oct-29', '2026-10-29'),
      sculpture('oct-30', '2026-10-30'),
      sculpture('oct-31', '2026-10-31'),
      sculpture('nov-1', '2026-11-01'),
    ],
    sponsored: [
      paid({
        id: 'paid-past',
        title: 'Sculpture by the Sea, Bondi',
        venueName: 'Bondi to Tamarama Coastal Walk',
        date: '2026-10-29T00:00:00.000Z',
        endDate: '2026-11-02T00:00:00.000Z',
        time: '06:00',
        endTime: '18:00',
        seriesKey: 'sculpture-bondi',
      }),
    ],
  })
  assert.deepEqual(ids(items), ['nov-1'])
  assert.equal(dateKeyOf(items[0]?.date), showDay)
  assert.equal(items[0]?.sponsored, false)

  const pastOnly = rail({
    day: showDay,
    nowMinutes,
    today: [
      sculpture('old-start', '2026-10-29', { seriesKey: 'sculpture-bondi' }),
      sculpture('later-start', '2026-10-30', { seriesKey: 'sculpture-bondi', title: 'Sculpture by the Sea' }),
    ],
  })
  assert.deepEqual(ids(pastOnly), ['later-start'])
  assert.equal(dateKeyOf(pastOnly[0]?.date), showDay)

  const finished = rail({
    day: showDay,
    nowMinutes,
    today: [
      card({
        id: 'yesterday',
        title: 'Finished gig',
        date: '2026-10-30T00:00:00.000Z',
        endDate: '2026-10-30T00:00:00.000Z',
        time: '06:00',
        endTime: '18:00',
      }),
      card({
        id: 'next-week',
        title: 'Finished gig',
        venueName: 'Other Room',
        date: '2026-11-06T00:00:00.000Z',
        time: '19:00',
        endTime: '21:00',
      }),
    ],
  })
  assert.deepEqual(ids(finished), ['next-week'])
  assert.equal(dateKeyOf(finished[0]?.date), '2026-11-06')
})

test('a city rail drops other cities’ paid cards and fills the gap with organic', () => {
  const upcoming = Array.from({ length: 12 }, (_, i) => card({
    id: `org-${i}`,
    title: `Gig ${i}`,
    date: '2026-11-06T00:00:00.000Z',
    time: '19:00',
    endTime: '22:00',
    saves: 20 - i,
  }))
  const sponsored = [
    paid({ id: 'syd-paid', title: 'Harbour Hoopla Boat Party 2026!', city: 'Sydney', date: '2026-11-07T00:00:00.000Z', tier: 'GOLD' }),
    paid({ id: 'mel-paid', title: 'Carlton Food Week Festival', city: 'Melbourne', date: '2027-01-15T00:00:00.000Z', tier: 'SILVER' }),
  ]
  const sydney = rail({ upcoming, sponsored, nowMinutes: 10 * 60, placeCity: 'Sydney' })
  const paidRows = sydney.filter((row) => row.sponsored)
  const organicRows = sydney.filter((row) => !row.sponsored)
  assert.deepEqual(paidRows.map((row) => row.id), ['syd-paid'])
  assert.equal(paidRows[0]?.tier, 'GOLD')
  assert.equal(organicRows.length, 11)
  assert.ok(paidRows.length / sydney.length <= 1 / 3 + 1e-9)
  assert.equal(sydney[0]?.sponsored, false)

  const open = rail({ upcoming, sponsored, nowMinutes: 10 * 60 })
  assert.ok(open.some((row) => row.id === 'mel-paid' && row.sponsored))
  assert.ok(open.some((row) => row.id === 'syd-paid' && row.sponsored))
  assert.equal(open.filter((row) => !row.sponsored).length, 8)
})

test('recent heat outranks lifetime saves and paid cards ignore heat', () => {
  const nowMinutes = 10 * 60
  const today = [
    card({ id: 'old-saves', time: '21:00', endTime: '23:00', saves: 80, heat: 0 }),
    card({ id: 'recent', time: '21:30', endTime: '23:00', saves: 1, heat: 20 }),
  ]
  const organic = rail({ today, nowMinutes }).filter((row) => !row.sponsored)
  assert.ok(organic.findIndex((row) => row.id === 'recent') < organic.findIndex((row) => row.id === 'old-saves'))

  const sponsored = [
    paid({ id: 'quiet-paid', date: '2026-11-02T00:00:00.000Z', tier: 'GOLD', heat: 0 }),
    paid({ id: 'loud-paid', date: '2026-11-08T00:00:00.000Z', tier: 'SILVER', heat: 500 }),
  ]
  assert.deepEqual(ids(orderPaidPlacements(sponsored, { day, city, nowMinutes })), ['quiet-paid', 'loud-paid'])
  const mixed = rail({ today, sponsored, nowMinutes })
  const paidRows = mixed.filter((row) => row.sponsored)
  assert.deepEqual(ids(paidRows), ['quiet-paid'])
  assert.equal(paidRows[0]?.tier, 'GOLD')
  assert.ok(paidRows.length / mixed.length <= 1 / 3 + 1e-9)
})

test('a show that runs past midnight stays on the rail until it finishes', () => {
  const items = rail({
    nowMinutes: 30,
    day: '2026-11-01',
    today: [
      card({ id: 'late', date: '2026-10-31T00:00:00.000Z', time: '21:00', endTime: '01:00' }),
      card({ id: 'done', date: '2026-10-31T00:00:00.000Z', time: '18:00', endTime: '20:00' }),
    ],
  })
  assert.deepEqual(ids(items), ['late'])
})

test('duplicate rows for the chosen night that disagree on price render the card with no price', () => {
  const today = [
    card({ id: 'free-copy', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', isFree: true, price: null, priceMin: null, priceMax: null }),
    card({ id: 'paid-copy', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', isFree: false, price: '$74.87', priceMin: 74.87, priceMax: 74.87 }),
  ]
  const items = rail({ today, nowMinutes: 10 * 60 })
  assert.equal(items.length, 1)
  assert.equal(items[0].isFree, false)
  assert.equal(items[0].price, null)
  assert.equal(items[0].priceMin, null)
  assert.equal(items[0].priceMax, null)
})

test('a series that prices different dates differently keeps the chosen date price', () => {
  const today = [
    card({ id: 'tonight-free', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', isFree: true, price: null, priceMin: null, priceMax: null }),
  ]
  const upcoming = [
    card({ id: 'later-paid', title: 'Jazz Night Live', date: '2026-11-01T00:00:00.000Z', time: '19:00', endTime: '22:00', isFree: false, price: '$40', priceMin: 40, priceMax: 40 }),
  ]
  const items = rail({ today, upcoming, nowMinutes: 10 * 60 })
  assert.equal(items.length, 1)
  assert.equal(items[0].id, 'tonight-free')
  assert.equal(items[0].isFree, true)
})

test('different showings on the same day keep their own prices on the rail', () => {
  const matinee = card({ id: 'matinee', title: 'Stage Show', time: '14:00', endTime: '16:00', isFree: true, price: null, priceMin: null, priceMax: null })
  const evening = card({ id: 'evening', title: 'Stage Show', time: '19:00', endTime: '21:00', isFree: false, price: '$40', priceMin: 40, priceMax: 40 })
  // Before both showings the matinee is the chosen occurrence, and the
  // evening show's $40 must not blank it into a price-less card.
  const early = rail({ today: [matinee, evening], nowMinutes: 10 * 60 })
  assert.equal(early.length, 1)
  assert.equal(early[0].id, 'matinee')
  assert.equal(early[0].isFree, true)
  // After the matinee finishes, the evening show is chosen and keeps
  // its own $40 — the free matinee is a different showing, not a
  // conflicting statement about this one.
  const late = rail({ today: [matinee, evening], nowMinutes: 17 * 60 })
  assert.equal(late.length, 1)
  assert.equal(late[0].id, 'evening')
  assert.equal(late[0].isFree, false)
  assert.equal(late[0].price, '$40')
  assert.equal(late[0].priceMin, 40)
  assert.equal(late[0].priceMax, 40)
})

test('a finished duplicate inside the window does not blank the still-running showing price', () => {
  // The 6:30pm copy finished at 7:30pm; the 7:00pm copy runs to 10pm.
  // Their starts sit inside the 45-minute window, but the finished
  // copy is not a live statement about the running showing's price —
  // its $99 must not blank the $40 the board shows.
  const today = [
    card({ id: 'finished-copy', title: 'Jazz Night Live', time: '18:30', endTime: '19:30', isFree: false, price: '$99', priceMin: 99, priceMax: 99 }),
    card({ id: 'live-copy', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', isFree: false, price: '$40', priceMin: 40, priceMax: 40 }),
  ]
  const items = rail({ today, nowMinutes: 20 * 60 })
  assert.equal(items.length, 1)
  assert.equal(items[0].id, 'live-copy')
  assert.equal(items[0].isFree, false)
  assert.equal(items[0].price, '$40')
  assert.equal(items[0].priceMin, 40)
  assert.equal(items[0].priceMax, 40)
})

test('a from-floor duplicate beside its range renders the range on the rail', () => {
  const today = [
    card({ id: 'from-copy', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', isFree: false, price: 'From $75', priceMin: 75, priceMax: 75 }),
    card({ id: 'range-copy', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', isFree: false, price: '$75 – $240', priceMin: 75, priceMax: 240 }),
  ]
  const items = rail({ today, nowMinutes: 10 * 60 })
  assert.equal(items.length, 1)
  assert.equal(items[0].price, '$75 – $240')
  assert.equal(items[0].priceMin, 75)
  assert.equal(items[0].priceMax, 240)
})

test('a sold-out duplicate inside the window blanks the rail price, matching the board', () => {
  // Board parity: a SOLD_OUT copy is not excluded from the board's
  // price participants, so its $99 genuinely disagrees with the live
  // copy's $40 and the showing renders with no price there — the rail
  // must do the same, not show the $40 the board blanks.
  const today = [
    card({ id: 'live-copy', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', isFree: false, price: '$40', priceMin: 40, priceMax: 40 }),
    card({ id: 'soldout-copy', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', status: 'SOLD_OUT', isFree: false, price: '$99', priceMin: 99, priceMax: 99 }),
  ]
  const items = rail({ today, nowMinutes: 10 * 60 })
  assert.equal(items.length, 1)
  assert.equal(items[0].id, 'live-copy')
  assert.equal(items[0].isFree, false)
  assert.equal(items[0].price, null)
  assert.equal(items[0].priceMin, null)
  assert.equal(items[0].priceMax, null)
})

test('a postponed duplicate stamps its price on an unpriced live copy, matching the board', () => {
  // Board parity: a POSTPONED copy's $40 prices against the showing on
  // the board, stamping $40 beside an unpriced live copy — the rail
  // must stamp it too, not show nothing.
  const today = [
    card({ id: 'live-unpriced', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', isFree: false, price: null, priceMin: null, priceMax: null }),
    card({ id: 'postponed-copy', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', status: 'POSTPONED', isFree: false, price: '$40', priceMin: 40, priceMax: 40 }),
  ]
  const items = rail({ today, nowMinutes: 10 * 60 })
  assert.equal(items.length, 1)
  assert.equal(items[0].id, 'live-unpriced')
  assert.equal(items[0].isFree, false)
  assert.equal(items[0].price, '$40')
  assert.equal(items[0].priceMin, 40)
  assert.equal(items[0].priceMax, 40)
})

test('a cancelled duplicate does not participate in the rail price', () => {
  // A CANCELLED copy is excluded from the board's participants, so its
  // $99 must not blank the live copy's $40 on the rail either.
  const today = [
    card({ id: 'live-copy', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', isFree: false, price: '$40', priceMin: 40, priceMax: 40 }),
    card({ id: 'cancelled-copy', title: 'Jazz Night Live', time: '19:00', endTime: '22:00', status: 'CANCELLED', isFree: false, price: '$99', priceMin: 99, priceMax: 99 }),
  ]
  const items = rail({ today, nowMinutes: 10 * 60 })
  assert.equal(items.length, 1)
  assert.equal(items[0].id, 'live-copy')
  assert.equal(items[0].isFree, false)
  assert.equal(items[0].price, '$40')
  assert.equal(items[0].priceMin, 40)
  assert.equal(items[0].priceMax, 40)
})

test('the evening daypart starts at 17:00, the codebase tonight boundary (H8a)', () => {
  assert.equal(isEveningDaypart(16 * 60 + 59), false)
  assert.equal(isEveningDaypart(17 * 60), true)
  assert.equal(isEveningDaypart(23 * 60), true)
  assert.equal(isEveningDaypart(10 * 60), false)
})

test('all-day and timed-tonight classification reads the listing fields (H8a)', () => {
  const expo = card({ id: 'expo', allDay: true, time: null, endTime: null })
  const dropIn = card({ id: 'drop-in', time: null, endTime: null })
  const gig = card({ id: 'gig', time: '19:30', endTime: '22:00' })
  const matinee = card({ id: 'matinee', time: '14:00', endTime: '16:00' })
  const tomorrowGig = card({ id: 'tomorrow-gig', date: '2026-11-01T00:00:00.000Z', time: '19:30', endTime: '22:00' })
  assert.equal(isAllDayCard(expo), true)
  assert.equal(isAllDayCard(dropIn), true)
  assert.equal(isAllDayCard(gig), false)
  assert.equal(isTimedTonightCard(gig, day), true)
  assert.equal(isTimedTonightCard(expo, day), false)
  assert.equal(isTimedTonightCard(matinee, day), false)
  assert.equal(isTimedTonightCard(tomorrowGig, day), false)
})

test('in the evening daypart the Spotlight rail leads with timed tonight, all-day last (H8a)', () => {
  const expo = card({ id: 'expo', allDay: true, time: null, endTime: null })
  const gig = card({ id: 'gig', time: '19:30', endTime: '22:00' })
  const tomorrow = card({ id: 'tomorrow', date: '2026-11-01T00:00:00.000Z', time: '19:30', endTime: '22:00' })
  const ordered = leadWithTimedTonight([expo, tomorrow, gig], { day, nowMinutes: 18 * 60 })
  assert.deepEqual(ids(ordered), ['gig', 'tomorrow', 'expo'])
})

test('outside the evening daypart the Spotlight order is unchanged (H8a)', () => {
  const expo = card({ id: 'expo', allDay: true, time: null, endTime: null })
  const gig = card({ id: 'gig', time: '19:30', endTime: '22:00' })
  const input = [expo, gig]
  assert.deepEqual(ids(leadWithTimedTonight(input, { day, nowMinutes: 10 * 60 })), ['expo', 'gig'])
  assert.deepEqual(ids(leadWithTimedTonight(input, { day, nowMinutes: 16 * 60 + 59 })), ['expo', 'gig'])
})

test('the built rail applies the evening lead rule end to end (H8a)', () => {
  const expo = card({ id: 'expo', allDay: true, time: null, endTime: null, saves: 900 })
  const gig = card({ id: 'gig', time: '19:30', endTime: '22:00', saves: 1 })
  const evening = rail({ today: [expo, gig], nowMinutes: 18 * 60 })
  assert.deepEqual(ids(evening), ['gig', 'expo'], 'the timed tonight gig leads the all-day exhibition in the evening')
  const morning = rail({ today: [expo, gig], nowMinutes: 10 * 60 })
  assert.deepEqual(ids(morning), ['expo', 'gig'], 'in the morning the crowd order stands — the exhibition keeps its lead')
})

test('an allDay listing with a stored evening start is all-day, never timed tonight (H8a, red fix round)', () => {
  const flagged = card({ id: 'flagged', allDay: true, time: '19:00', endTime: '22:00' })
  assert.equal(isAllDayCard(flagged), true)
  assert.equal(isTimedTonightCard(flagged, day), false, 'the allDay flag wins over the stored clock, matching the "All day" label formatBoardRange renders for the same listing')
  const gig = card({ id: 'gig', time: '19:30', endTime: '22:00' })
  const ordered = leadWithTimedTonight([flagged, gig], { day, nowMinutes: 18 * 60 })
  assert.deepEqual(ids(ordered), ['gig', 'flagged'], 'the flagged listing lands in the all-day group of the evening partition, not the timed-tonight lead')
})

test('the evening partition reorders the organic fill only — paid placements keep their mixed positions (H8a, red fix round)', () => {
  // Paid cards in the package order the featured route hands over:
  // front-row first, then tier rank (GOLD above SILVER). Both
  // exhibitions are all-day; the SILVER card is timed tonight — the
  // shape the original whole-rail partition demoted paid cards with.
  const frontrowExpo = paid({ id: 'frontrow-expo', tier: 'SILVER', frontRow: true, allDay: true, time: null, endTime: null })
  const goldExpo = paid({ id: 'gold-expo', tier: 'GOLD', allDay: true, time: null, endTime: null })
  const silverGig = paid({ id: 'silver-gig', tier: 'SILVER', time: '20:30', endTime: '23:00' })
  const organics = [
    card({ id: 'org-expo', allDay: true, time: null, endTime: null, saves: 900 }),
    card({ id: 'org-expo2', allDay: true, time: null, endTime: null, saves: 800 }),
    card({ id: 'org-expo3', allDay: true, time: null, endTime: null, saves: 700 }),
    card({ id: 'org-gig', time: '19:30', endTime: '22:00', saves: 1 }),
    card({ id: 'org-gig2', time: '20:00', endTime: '22:30', saves: 2 }),
    card({ id: 'org-gig3', time: '21:00', endTime: '23:00', saves: 3 }),
    card({ id: 'org-matinee', time: '14:00', endTime: '16:00', saves: 4 }),
  ]
  const sponsored = [frontrowExpo, goldExpo, silverGig]
  const evening = rail({ today: organics, sponsored, nowMinutes: 17 * 60 })
  assert.deepEqual(ids(evening), ['org-gig', 'org-gig2', 'frontrow-expo', 'org-gig3', 'org-expo', 'gold-expo', 'org-expo2', 'org-expo3', 'silver-gig'])
  const sponsoredIdx = evening.map((row, i) => (row.sponsored ? `${row.id}@${i}` : null)).filter(Boolean)
  assert.deepEqual(sponsoredIdx, ['frontrow-expo@2', 'gold-expo@5', 'silver-gig@8'], 'sponsored cards keep the positions and relative order the pre-H8 mix gave them: front-row holds the first sponsored slot and the GOLD all-day card stays ahead of the SILVER timed card')
  assert.deepEqual(ids(evening.filter((row) => !row.sponsored)), ['org-gig', 'org-gig2', 'org-gig3', 'org-expo', 'org-expo2', 'org-expo3'], 'the organic fill is partitioned among the remaining slots: timed tonight leads it, all-day follows')
  const morning = rail({ today: organics, sponsored, nowMinutes: 10 * 60 })
  assert.deepEqual(ids(morning), ['org-expo', 'org-expo2', 'frontrow-expo', 'org-expo3', 'org-matinee', 'gold-expo', 'org-gig3', 'org-gig2', 'silver-gig', 'org-gig'], 'outside the evening daypart the built rail is byte-identical to the pre-H8 order')
})
