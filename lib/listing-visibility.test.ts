import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collapseShowings, hiddenFromPublic, sameShowing, titleAgreesWithSession } from './listing-visibility'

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
