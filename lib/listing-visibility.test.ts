import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { collapseShowings, hiddenFromPublic, publicShowingSiblings, sameShowing, titleAgreesWithSession } from './listing-visibility'
import { resolveShowingPriceFields } from './price'

const night = {
  city: 'Sydney',
  date: '2026-11-21',
  time: '21:00',
  endTime: '03:00',
  ticketUrl: 'https://tickets.example/1',
  source: 'eventbrite',
}

test('a title that names another day is not this session', () => {
  assert.equal(titleAgreesWithSession('GLASS HOUSE HALLOWEEN BLOCK PARTY', '2026-11-21'), false)
  assert.equal(titleAgreesWithSession('GLASS HOUSE HALLOWEEN BLOCK PARTY', '2026-10-31'), true)
  assert.equal(titleAgreesWithSession('GLASSHOUSE X SUNDAY SWEATS: NOVEMBER 7TH CANCER FUNDRAISER', '2026-11-21'), false)
  assert.equal(titleAgreesWithSession('GLASSHOUSE X SUNDAY SWEATS: NOVEMBER 7TH CANCER FUNDRAISER', '2026-11-07'), true)
  assert.equal(titleAgreesWithSession('GLASSHOUSE - HOME THE VENUE 21ST NOV', '2026-11-21'), true)
  assert.equal(titleAgreesWithSession('GLASSHOUSE - HOME THE VENUE 21ST NOV', '2026-11-28'), false)
  assert.equal(titleAgreesWithSession('Homemade Saturdays - 21st November 2026', '2026-11-21'), true)
  assert.equal(titleAgreesWithSession('GLASSHOUSE - HOME THE VENUE', '2026-11-21'), true)
})

test('the Home Saturday cluster keeps one Glasshouse night and one Homemade night', () => {
  const rows = [
    { ...night, id: 'halloween', title: 'GLASS HOUSE HALLOWEEN BLOCK PARTY: FEAT SECRET GUESTS + MORE', venueName: 'Home The Venue' },
    { ...night, id: 'plain', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue' },
    { ...night, id: 'dated', title: 'GLASSHOUSE - HOME THE VENUE 21ST NOV', venueName: 'Home The Venue' },
    { ...night, id: 'sweats', title: 'GLASSHOUSE X SUNDAY SWEATS: NOVEMBER 7TH CANCER FUNDRAISER', venueName: 'Home The Venue' },
    { ...night, id: 'main', title: 'Homemade Saturdays - 21st November 2026', venueName: 'Home Main Venue', endTime: '05:00' },
    { ...night, id: 'free', title: 'Homemade Saturdays: Free Entry + Complimentary Drink', venueName: 'Home The Venue', endTime: '04:00' },
  ]
  const visible = collapseShowings(rows.filter((row) => !hiddenFromPublic(row, new Date('2026-11-21T08:00:00+11:00'))))
  assert.deepEqual(visible.map((row) => row.id), ['dated', 'main'])
  assert.equal(sameShowing(rows[1], rows[2]), true)
  assert.equal(sameShowing(rows[4], rows[5]), true)
  assert.equal(sameShowing(rows[1], { ...rows[1], time: '18:00' }), false)
  assert.equal(sameShowing(rows[1], { ...rows[1], date: '2026-11-28' }), false)
})

test('a finish instant already past is hidden, a later finish is not', () => {
  const base = { ...night, title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue' }
  assert.equal(hiddenFromPublic({ ...base, endsAt: '2026-11-20T16:00:00.000Z' }, new Date('2026-11-20T22:00:00.000Z')), true)
  assert.equal(hiddenFromPublic({ ...base, endsAt: '2026-11-21T16:00:00.000Z' }, new Date('2026-11-20T22:00:00.000Z')), false)
})

test('the same showing on a different night is a different showing', () => {
  const a = { ...night, id: 'a', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue' }
  const b = { ...night, id: 'b', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', date: '2026-11-28' }
  assert.deepEqual(collapseShowings([a, b]).map((row) => row.id), ['a', 'b'])
})

test('a session with no date never collapses into another', () => {
  const a = { ...night, id: 'a', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', date: undefined }
  const b = { ...night, id: 'b', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', date: undefined }
  assert.deepEqual(collapseShowings([a, b]).map((row) => row.id), ['a', 'b'])
})

test('the same showing filed under two cities is kept for both', () => {
  const a = { ...night, id: 'a', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', city: 'Sydney' }
  const b = { ...night, id: 'b', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', city: 'Melbourne' }
  assert.deepEqual(collapseShowings([a, b]).map((row) => row.id), ['a', 'b'])
})

test('a higher-scored copy replaces in place and is the copy later rows meet', () => {
  const other = { ...night, id: 'other', title: 'AN ENTIRELY DIFFERENT EVENING', venueName: 'Elsewhere Rooms' }
  const plain = { ...night, id: 'plain', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', ticketUrl: null }
  const linked = { ...night, id: 'linked', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue' }
  const plainAgain = { ...night, id: 'plain-again', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', ticketUrl: null }
  assert.deepEqual(collapseShowings([other, plain, linked, plainAgain]).map((row) => row.id), ['other', 'linked'])
})

test('later rows meet the replacement profile, not the replaced row', () => {
  // a (20:00, no ticket link) is replaced by b (20:40, ticket link):
  // they are 40 minutes apart, so they are the same showing and b
  // scores higher. c at 21:20 is 80 minutes from a — not a's showing —
  // but 40 from b, so c collapses only if it is compared against b's
  // facts, not a's stale ones.
  const base = { city: 'Sydney', date: '2026-11-21', title: 'Harbour Lights', venueName: 'Home The Venue', source: 'eventbrite' }
  const a = { ...base, id: 'a', time: '20:00', ticketUrl: null }
  const b = { ...base, id: 'b', time: '20:40', ticketUrl: 'https://tickets.example/1' }
  const c = { ...base, id: 'c', time: '21:20', ticketUrl: null }
  assert.deepEqual(collapseShowings([a, b, c]).map((row) => row.id), ['b'])
  // And with no replacement in between, c does not collapse into a.
  assert.deepEqual(collapseShowings([a, c]).map((row) => row.id), ['a', 'c'])
})

test('an equal score does not replace the earlier copy', () => {
  const first = { ...night, id: 'first', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue' }
  const second = { ...night, id: 'second', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue' }
  assert.deepEqual(collapseShowings([first, second]).map((row) => row.id), ['first'])
})

test('a missing city on either side does not block a collapse', () => {
  const filed = { ...night, id: 'filed', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', city: 'Sydney' }
  const unfiled = { ...night, id: 'unfiled', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', city: null, ticketUrl: null }
  assert.deepEqual(collapseShowings([unfiled, filed]).map((row) => row.id), ['filed'])
  assert.deepEqual(collapseShowings([filed, unfiled]).map((row) => row.id), ['filed'])
})

test('Date objects and date strings key the same day', () => {
  const asDate = { ...night, id: 'date', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', date: new Date('2026-11-21T00:00:00.000Z'), ticketUrl: null }
  const asString = { ...night, id: 'string', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', date: '2026-11-21' }
  assert.deepEqual(collapseShowings([asDate, asString]).map((row) => row.id), ['string'])
  assert.deepEqual(collapseShowings([asString, asDate]).map((row) => row.id), ['string'])
})

test('an invalid Date is treated as no date and never collapses', () => {
  const broken = { ...night, id: 'broken', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue', date: new Date('invalid') }
  const dated = { ...night, id: 'dated', title: 'GLASSHOUSE - HOME THE VENUE', venueName: 'Home The Venue' }
  assert.deepEqual(collapseShowings([broken]).map((row) => row.id), ['broken'])
  assert.deepEqual(collapseShowings([broken, dated]).map((row) => row.id), ['broken', 'dated'])
})

test('the 45-minute window is inclusive at 45 and closed at 46', () => {
  const base = { city: 'Sydney', date: '2026-11-21', title: 'Harbour Lights', venueName: 'Home The Venue', source: 'eventbrite', ticketUrl: null }
  const a = { ...base, id: 'a', time: '20:00' }
  const at45 = { ...base, id: 'at45', time: '20:45' }
  const at46 = { ...base, id: 'at46', time: '20:46' }
  assert.deepEqual(collapseShowings([a, at45]).map((row) => row.id), ['a'])
  assert.deepEqual(collapseShowings([a, at46]).map((row) => row.id), ['a', 'at46'])
})

test('collapse at guide scale: duplicates fall on every day, order and winners unchanged', () => {
  // 60 days x (30 showings + a second copy of the first 10). The copy
  // never carries the ticket link, so the original always wins: on odd
  // days the copy arrives second and is dropped; on even days it
  // arrives first and is replaced in place. Kept is the 30 originals
  // per day, in first-seen order — the full-scan result, produced by
  // the day-bucketed scan.
  type Row = { id: string; city: string; date: string; time: string; title: string; venueName: string; ticketUrl: string | null; source: string }
  const rows: Row[] = []
  for (let d = 0; d < 60; d++) {
    const date = new Date(Date.UTC(2027, 0, 1 + d)).toISOString().slice(0, 10)
    const originals: Row[] = Array.from({ length: 30 }, (_, i) => ({
      id: `orig-${d}-${i}`,
      city: 'Sydney',
      date,
      time: '20:00',
      title: `Show Alpha ${i}`,
      venueName: `Venue ${i}`,
      ticketUrl: 'https://tickets.example/x',
      source: 'eventbrite',
    }))
    const copies: Row[] = originals.slice(0, 10).map((row, i) => ({ ...row, id: `copy-${d}-${i}`, ticketUrl: null }))
    rows.push(...(d % 2 === 0 ? [...copies, ...originals] : [...originals, ...copies]))
  }
  const kept = collapseShowings(rows)
  assert.equal(kept.length, 60 * 30)
  assert.ok(kept.every((row) => row.id.startsWith('orig-')))
  assert.equal(kept[0].id, 'orig-0-0')
  assert.equal(kept[kept.length - 1].id, 'orig-59-29')
})

test('copies of one showing that disagree on price collapse to no price', () => {
  // The Curtains case in miniature: a free venue copy and a paid
  // ticketing copy of the same night. Whichever copy wins the slot, the
  // board must not quote one figure while another surface quotes the
  // other — a genuine disagreement renders as no price ("See website").
  const free = { ...night, id: 'free', title: 'Jazz Night Live', venueName: 'Curtains', isFree: true, price: null, priceMin: null, priceMax: null }
  const paid = { ...night, id: 'paid', title: 'Jazz Night Live', venueName: 'Curtains', isFree: false, price: '$75 – $240', priceMin: 75, priceMax: 240 }
  for (const rows of [[free, paid], [paid, free]]) {
    const visible = collapseShowings(rows)
    assert.equal(visible.length, 1)
    assert.equal(visible[0].isFree, false)
    assert.equal(visible[0].price, null)
    assert.equal(visible[0].priceMin, null)
    assert.equal(visible[0].priceMax, null)
  }
})

test('copies of one showing that agree on price keep the winning copy price', () => {
  const a = { ...night, id: 'a', title: 'Jazz Night Live', venueName: 'Curtains', isFree: false, price: '$40', priceMin: 40, priceMax: 40 }
  const b = { ...night, id: 'b', title: 'Jazz Night Live', venueName: 'Curtains', isFree: false, price: '$40', priceMin: 40, priceMax: 40 }
  const visible = collapseShowings([a, b])
  assert.equal(visible.length, 1)
  assert.equal(visible[0].price, '$40')
  assert.equal(visible[0].priceMin, 40)
  // A priced copy beside an unpriced one is not a disagreement — and
  // the price survives whichever copy wins the slot, in both orders.
  const blank = { ...night, id: 'blank', title: 'Jazz Night Live', venueName: 'Curtains', isFree: false, price: null, priceMin: null, priceMax: null }
  for (const rows of [[a, blank], [blank, a]]) {
    const mixed = collapseShowings(rows)
    assert.equal(mixed.length, 1)
    assert.equal(mixed[0].price, '$40')
    assert.equal(mixed[0].priceMin, 40)
    assert.equal(mixed[0].priceMax, 40)
  }
})

test('a from-floor copy beside its range collapses to the range, in both orders', () => {
  const from = { ...night, id: 'from', title: 'Jazz Night Live', venueName: 'Curtains', isFree: false, price: 'From $75', priceMin: 75, priceMax: 75 }
  const range = { ...night, id: 'range', title: 'Jazz Night Live', venueName: 'Curtains', isFree: false, price: '$75 – $240', priceMin: 75, priceMax: 240 }
  for (const rows of [[from, range], [range, from]]) {
    const visible = collapseShowings(rows)
    assert.equal(visible.length, 1)
    assert.equal(visible[0].price, '$75 – $240')
    assert.equal(visible[0].priceMin, 75)
    assert.equal(visible[0].priceMax, 240)
  }
})

test('the event-page sibling set drops non-public copies before pricing', () => {
  // Far-future dates so the past checks run against any wall clock.
  const event = { city: 'Sydney', date: '2028-06-05', time: '21:00', title: 'Jazz Night Live', venueName: 'Curtains' }
  const genuine = { ...event, id: 'genuine' }
  const wrongDay = { ...event, id: 'wrong-day', title: 'Jazz Night Live 12 June' }
  const finished = { ...event, id: 'finished', endsAt: '2020-01-01T00:00:00.000Z' }
  const otherShowing = { ...event, id: 'other-showing', time: '14:00' }
  const kept = publicShowingSiblings(event, [genuine, wrongDay, finished, otherShowing])
  assert.deepEqual(kept.map((row) => row.id), ['genuine'])
})

test('cancelled copies are not event-page price siblings; postponed copies still are', () => {
  // Board parity (boardWhere: status not CANCELLED, and nothing else):
  // a cancelled duplicate never prices against the live showing, while
  // a POSTPONED copy stays in the set exactly as it does on the board.
  const event = { city: 'Sydney', date: '2028-06-05', time: '21:00', title: 'Jazz Night Live', venueName: 'Curtains', isFree: false, price: '$40', priceMin: 40, priceMax: 40 }
  const cancelled99 = { ...event, id: 'cancelled-99', status: 'CANCELLED', price: '$99', priceMin: 99, priceMax: 99 }
  const postponed = { ...event, id: 'postponed', status: 'POSTPONED' }
  const kept = publicShowingSiblings(event, [cancelled99, postponed])
  assert.deepEqual(kept.map((row) => row.id), ['postponed'])
  // The live $40 showing keeps its price — no false conflict from the
  // cancelled $99 copy.
  assert.deepEqual(resolveShowingPriceFields([event, ...kept]), { isFree: false, price: '$40', priceMin: 40, priceMax: 40 })
  // And a cancelled $40 copy cannot stamp a price onto a live showing
  // that states none.
  const unpriced = { ...event, id: 'live', price: null, priceMin: null, priceMax: null }
  const cancelled40 = { ...event, id: 'cancelled-40', status: 'CANCELLED' }
  assert.deepEqual(publicShowingSiblings(unpriced, [cancelled40]), [])
  assert.equal(resolveShowingPriceFields([unpriced, ...publicShowingSiblings(unpriced, [cancelled40])]), null)
})

test('the event-detail sibling query itself excludes cancelled rows and fetches status', () => {
  // The helper filter above is the second line of defence; the query
  // must mirror boardWhere so cancelled rows never load at all, and it
  // must select status for the helper to see.
  const detail = readFileSync(new URL('./event-detail.ts', import.meta.url), 'utf8')
  const siblingQuery = detail.slice(detail.indexOf('showingSiblings'))
  assert.ok(siblingQuery.includes('NOT_CANCELLED_STATUS_WHERE'), 'the sibling query must exclude compound-cancelled rows like boardWhere (red796 H-B)')
  assert.ok(siblingQuery.includes('status: true'), 'the sibling select must fetch status')
})
