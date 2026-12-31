import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// The booking-fee line ("Booking fees may apply at checkout") belongs on the
// event page only. On listing surfaces it ate row space next to every paid
// price, so the owner had it removed (2026-11-29): listings show the price
// alone. These source pins hold that placement — the note must never travel
// with a price on a listing component again, and it must stay on the event
// detail path, where lib/quality's priceSummary carries it into the
// event page (and its peek presentation) beside the price.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const LISTING_COMPONENTS = [
  '../components/board-row.tsx',
  '../components/event-card.tsx',
  '../components/event-list.tsx',
  '../components/listing-board-card.tsx',
] as const

test('the booking-fee note is absent from every listing component', () => {
  for (const rel of LISTING_COMPONENTS) {
    const src = read(rel)
    assert.ok(!src.includes('priceFeeNote'), `${rel} must not render the fee note via priceFeeNote`)
    assert.ok(!src.includes('Booking fees'), `${rel} must not hardcode the fee wording`)
  }
  // The board card took the note through a prop; the prop itself is gone,
  // so no caller can pass the note back in.
  const card = read('../components/listing-board-card.tsx')
  assert.ok(!card.includes('priceNote'), 'listing-board-card must not accept or render a priceNote')
})

test('the fee-note styles are gone from the global stylesheet', () => {
  const css = read('../app/globals.css')
  assert.ok(!css.includes('vp-fee-note'), 'globals.css must not keep the .vp-fee-note rule for the removed row note')
})

test('the booking-fee note stays on the event detail path', () => {
  // priceSummary (lib/quality) builds the price block the event page reads:
  // it still resolves the fee line from the shared constant, and
  // lib/event-detail still wires it into the event's price data.
  const quality = read('./quality.ts')
  assert.ok(quality.includes('BOOKING_FEES_NOTE'), 'lib/quality priceSummary still carries the booking-fee note')
  const detail = read('./event-detail.ts')
  assert.ok(detail.includes('price: priceSummary(redacted)'), 'lib/event-detail still builds the event price from priceSummary')
  // And the event page client still hands its price notes to the details
  // block beside the price.
  const client = read('../app/events/[id]/_components/event-detail-client.tsx')
  assert.ok(client.includes('priceNote={priceNotes.length'), 'the event page still renders its price notes beside the price')
})

test('the plan producer forwards the price columns, not just the stored string', () => {
  // The components above resolve via listPriceLabel, which gives the
  // numeric columns precedence over the string — so a producer that
  // forwards only the string makes plan cards and itinerary stops
  // diverge from board cards for the same row ("From $75" beside
  // columns 75/240, or a stale "$40" string beside a suppressed
  // priceMax). Pin the whole chain: the query selects priceMax, the
  // stop type carries it, and viewStop forwards both columns. viewStop
  // is the single producer — GET and the POST planBody both map
  // through it.
  const data = read('./outings-data.ts')
  assert.ok(data.includes('priceMin: true, priceMax: true'), 'lib/outings-data OUTING_SELECT must select priceMax alongside priceMin')
  const outings = read('./outings.ts')
  assert.ok(outings.includes('priceMax?: number | null'), 'lib/outings OutingEvent must carry priceMax')
  const route = read('../app/api/outings/route.ts')
  assert.ok(route.includes('priceMin: event.priceMin ?? null'), 'viewStop must forward priceMin into the PlanViewStop')
  assert.ok(route.includes('priceMax: event.priceMax ?? null'), 'viewStop must forward priceMax into the PlanViewStop')
})

test('plan and community surfaces render prices through the shared display layer, never the stored string', () => {
  // Fix round for the itinerary, plan-card and community-board raw
  // renders: each must resolve its price via lib/price (D6 rounding,
  // thresholds, fallbacks) instead of printing the stored string, which
  // showed exact cents ("$74.87") beside the cards' rounded figure.
  for (const rel of ['../components/outing-itinerary.tsx', '../components/plan-card.tsx', '../components/community-board.tsx']) {
    const src = read(rel)
    assert.ok(src.includes("from '@/lib/price'"), `${rel} must import the shared price display layer`)
    assert.ok(src.includes('listPriceLabel'), `${rel} must render its price through listPriceLabel`)
    assert.ok(!/\.price \|\|/.test(src), `${rel} must not fall back to the raw stored price string`)
  }
})
