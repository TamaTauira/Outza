import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Fee basis at ingest (DATA diagnosis Fix P3; owner decision 2026-11-29:
// face value plus the booking-fee note is the standing policy). Moshtix,
// Oztix and Eventbrite publish face values — the amount shown before the
// source adds its own booking fee at checkout — so their ingests record
// that basis explicitly (feesIncluded: false) and the event page's
// "Booking fees may apply at checkout" line rests on data, not on a
// missing flag. Ticketmaster (range type) and Humanitix (plusBuyerFee)
// keep their computed values. These source pins hold the three explicit
// flags in place, in the style of lib/price-surfaces.test.ts.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

/** The saveEvent payload that ends at `source: '<name>'` must carry the field. */
function payloadCarries(src: string, source: string, field: string): boolean {
  const marker = `source: '${source}'`
  const idx = src.indexOf(marker)
  assert.ok(idx > 0, `saveEvent payload for ${source} not found`)
  return src.slice(Math.max(0, idx - 1600), idx).includes(field)
}

test('moshtix and oztix ingests record face value (feesIncluded: false)', () => {
  const src = read('./sources/ticketing.ts')
  assert.ok(payloadCarries(src, 'moshtix', 'feesIncluded: false'), 'moshtix saveEvent must set feesIncluded: false')
  assert.ok(payloadCarries(src, 'oztix', 'feesIncluded: false'), 'oztix saveEvent must set feesIncluded: false')
})

test('eventbrite ingest records face value (feesIncluded: false)', () => {
  const src = read('./sources/eventbrite.ts')
  assert.ok(payloadCarries(src, 'eventbrite', 'feesIncluded: false'), 'eventbrite saveEvent must set feesIncluded: false')
})

test('saveEvent persists the fee basis on create and same-source update', () => {
  const store = read('./event-store.ts')
  const writes = store.split('feesIncluded: ev.feesIncluded ?? null').length - 1
  assert.ok(writes >= 2, 'event-store must write feesIncluded from the ingest payload on create and update')
})
