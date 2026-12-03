import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BOOKING_FEES_NOTE, UNKNOWN_PRICE_FIELDS, formatPrice, isBulkTicketClass, listPriceLabel, moneyNumber, priceFeeNote, priceFromAmounts, priceFromTicketClasses, priceOutlier, readPrice, readPriceRows, resolveShowingPriceFields, showingPriceConflict, storedPriceSignature } from './price'

test('parses common price strings without inventing amounts', () => {
  assert.equal(readPrice('$25').price, '$25')
  assert.equal(readPrice('From $40').price, 'From $40')
  assert.equal(formatPrice(false, 'From $40').prefix, 'From')
  assert.equal(formatPrice(false, 'From $40').value, '$40')
  assert.equal(readPrice('Free').isFree, true)
  assert.equal(readPrice('$25', true).isFree, false)
  assert.equal(readPrice('$25', true).price, '$25')
  assert.equal(readPrice('Free – $25', true).isFree, false)
  assert.equal(readPrice(null, true).isFree, true)
  assert.equal(readPrice('$0').isFree, true)
  assert.equal(readPrice('free entry').isFree, true)
  assert.equal(readPrice('$25 - $80').price, '$25 – $80')
  assert.equal(readPrice('$1,250').min, 1250)
  assert.equal(readPrice('TBA').price, null)
  assert.equal(formatPrice(false, null).value, 'See website')
  assert.equal(listPriceLabel(true, null).text, 'Free')
  assert.equal(listPriceLabel(true, null).kind, 'free')
  assert.equal(listPriceLabel(false, null).text, 'See website')
  assert.equal(listPriceLabel(false, null, 51, 62).text, '$51–$62')
  assert.equal(formatPrice(false, null, 30, 45).value, '$30–$45')
  assert.equal(readPrice({ major_value: '25.00' }).price, '$25')
  const cents = readPrice({ currency: 'AUD', value: 2500 })
  assert.equal(cents.price, '$25')
})

test('sanity bound suppresses out-of-bound prices at read and at display', () => {
  // Read/ingest side: an unbounded range is not a storable price.
  assert.equal(readPrice('$79,900').price, null)
  assert.equal(readPrice('$79,900').min, null)
  assert.equal(readPrice('$79,900').suppressed, true)
  assert.equal(readPrice('$899 – $79,900').suppressed, true)
  assert.equal(readPrice('$2,501').suppressed, true)
  assert.equal(readPrice('$2,500').price, '$2500')
  assert.equal(readPrice('$2,500').min, 2500)
  // Display side: rows stored before the bound existed stop showing the price.
  assert.equal(formatPrice(false, '$79,900').kind, 'unknown')
  assert.equal(formatPrice(false, '$79,900').value, 'See website')
  assert.equal(formatPrice(false, null, 899, 79900).kind, 'unknown')
  assert.equal(listPriceLabel(false, null, 899, 79900).text, 'See website')
  assert.equal(listPriceLabel(false, '$3,959.50').kind, 'unknown')
  // A free hint never resurrects a suppressed read as Free.
  assert.equal(readPrice('$3,000', true).isFree, false)
  assert.equal(readPrice('$3,000', true).suppressed, true)
})

test('prices over $1,000 up to $2,500 are flagged, not suppressed', () => {
  assert.equal(readPrice('$1,250').flagged, true)
  // The approved bound flags amounts over $1,000: exactly $1,000 is not flagged.
  assert.equal(readPrice('$1,000').flagged, false)
  assert.equal(readPrice('$1,001').flagged, true)
  assert.equal(readPrice('$2,500').flagged, true)
  assert.equal(readPrice('$999').flagged, false)
  assert.equal(readPrice('$25').flagged, false)
  assert.equal(readPrice('Free').flagged, false)
  assert.equal(priceOutlier(55, 3959.5), 'suppressed')
  assert.equal(priceOutlier(0, 1000), null)
  assert.equal(priceOutlier(0, 1001), 'flagged')
  assert.equal(priceOutlier(899, 2500), 'flagged')
  assert.equal(priceOutlier(25, 40), null)
  assert.equal(priceOutlier(null, null), null)
})

test('mixed free and paid classes lead with the cheapest paid amount', () => {
  const mixed = readPrice('Free – $25')
  assert.equal(mixed.price, 'From $25')
  assert.equal(mixed.isFree, false)
  assert.equal(mixed.hasFree, true)
  assert.equal(priceFromAmounts(0, 25).price, 'From $25')
  assert.equal(priceFromAmounts(0, 25).hasFree, true)
  const shown = formatPrice(false, 'Free – $25')
  assert.equal(shown.prefix, 'From')
  assert.equal(shown.value, '$25')
  assert.equal(shown.kind, 'paid')
  assert.equal(shown.hasFree, true)
  assert.equal(formatPrice(false, null, 0, 25).prefix, 'From')
  assert.equal(formatPrice(false, null, 0, 25).value, '$25')
  assert.equal(listPriceLabel(false, 'Free – $25').text, 'From $25')
  assert.equal(listPriceLabel(false, null, 0, 800).text, 'From $800')
  // All-free stays Free, on every surface.
  assert.equal(readPrice('$0').isFree, true)
  assert.equal(priceFromAmounts(0, 0).isFree, true)
  assert.equal(formatPrice(false, null, 0, 0).kind, 'free')
  assert.equal(listPriceLabel(true, null).text, 'Free')
})

test('fee note travels with paid prices only', () => {
  assert.equal(BOOKING_FEES_NOTE, 'Booking fees may apply at checkout')
  assert.equal(priceFeeNote('paid'), BOOKING_FEES_NOTE)
  assert.equal(priceFeeNote('free'), null)
  assert.equal(priceFeeNote('unknown'), null)
})

test('a bare money-object value is minor units, with or without a currency', () => {
  // Eventbrite's contract: `value` is cents, `major_value` is the decimal.
  // The bare shape used to slip through as dollars: 79900 became $79,900.
  assert.equal(moneyNumber({ value: 79900 }), 799)
  assert.equal(moneyNumber({ value: 79900, currency: 'AUD' }), 799)
  assert.equal(moneyNumber({ value: 2500, currency: 'AUD', major_value: '25.00' }), 25)
  assert.equal(moneyNumber({ major_value: '25.00' }), 25)
  assert.equal(readPrice({ value: 79900 }).price, '$799')
})

test('bulk and group classes never set the headline range', () => {
  assert.equal(isBulkTicketClass({ name: 'Group of 10', amount: 4257 }), true)
  assert.equal(isBulkTicketClass({ name: 'Corporate Table', amount: 7990 }), true)
  assert.equal(isBulkTicketClass({ name: 'Table of 8', amount: 800 }), true)
  assert.equal(isBulkTicketClass({ name: 'Family', amount: 120 }), true)
  assert.equal(isBulkTicketClass({ name: 'Adult', amount: 50, quantity: 10 }), true)
  assert.equal(isBulkTicketClass({ name: 'Adult', amount: 50 }), false)
  assert.equal(isBulkTicketClass({ name: 'Concession', amount: 40 }), false)
  assert.equal(isBulkTicketClass({ name: '5 classes at $25 each', amount: 125 }), false)
  const ranged = priceFromTicketClasses([
    { name: 'Adult', amount: 50 },
    { name: 'Concession', amount: 40 },
    { name: 'Group of 30', amount: 4257 },
  ])
  assert.equal(ranged.price, '$40 – $50')
  // A normal class range is untouched.
  assert.equal(priceFromTicketClasses([{ name: 'Adult', amount: 50 }, { name: 'Concession', amount: 40 }]).price, '$40 – $50')
  // Every class bulk: fall back to all of them rather than showing nothing.
  assert.equal(priceFromTicketClasses([{ name: 'Group of 10', amount: 500 }]).price, '$500')
  // Labelled price rows (City of Sydney style) follow the same rule.
  assert.equal(readPriceRows([{ label: 'Adult', price: '$50' }, { label: 'Group booking', price: '$4,257' }]).price, '$50')
  assert.equal(readPriceRows([{ label: 'Adult', price: '$50' }, { label: 'Concession', price: '$40' }]).price, '$40 – $50')
})

test('one stored-price resolution: columns win disagreements, the string keeps agreement nuance', () => {
  // Agreement: the string's "From" survives.
  assert.equal(formatPrice(false, 'From $40', 40, 40).prefix, 'From')
  assert.equal(formatPrice(false, 'From $40', 40, 40).value, '$40')
  // Disagreement: the numeric columns (what the price filters use) win.
  assert.equal(listPriceLabel(false, '$25 – $80', 25, 40).text, '$25–$40')
  // A stale isFree flag does not hide paid columns.
  assert.equal(listPriceLabel(true, null, 25, 80).text, '$25–$80')
  assert.equal(listPriceLabel(true, null, 25, 80).kind, 'paid')
  // Out-of-bound columns suppress even a sane string; sane columns rescue a suppressed string.
  assert.equal(formatPrice(false, '$112.90', 112.9, 3000).kind, 'unknown')
  assert.equal(formatPrice(false, '$79,900', 25, 40).value, '$25–$40')
})

test('showing price agreement: one signature per stated price, none for an unstated one', () => {
  const free = { isFree: true, price: null, priceMin: null, priceMax: null }
  const range = { isFree: false, price: '$75 – $240', priceMin: 75, priceMax: 240 }
  const single = { isFree: false, price: '$74.87', priceMin: 74.87, priceMax: 74.87 }
  const blank = { isFree: false, price: null, priceMin: null, priceMax: null }
  assert.equal(storedPriceSignature(free), 'free')
  assert.equal(storedPriceSignature(blank), null)
  // The Curtains case: free, a range and a single figure for one showing
  // are three different statements — a conflict, never a silent pick.
  assert.equal(showingPriceConflict([free, range]), true)
  assert.equal(showingPriceConflict([free, single]), true)
  assert.equal(showingPriceConflict([range, single]), true)
  // Agreement, and a priced row beside an unpriced one, are not conflicts.
  assert.equal(showingPriceConflict([range, { ...range }]), false)
  assert.equal(showingPriceConflict([free, { ...free }]), false)
  assert.equal(showingPriceConflict([range, blank]), false)
  assert.equal(showingPriceConflict([blank]), false)
  // The conflict fallback renders as no price on the shared labels.
  const fallback = listPriceLabel(UNKNOWN_PRICE_FIELDS.isFree, UNKNOWN_PRICE_FIELDS.price, UNKNOWN_PRICE_FIELDS.priceMin, UNKNOWN_PRICE_FIELDS.priceMax)
  assert.equal(fallback.text, 'See website')
  assert.equal(fallback.kind, 'unknown')
})

test('displayed prices round half-up to whole dollars; stored values and thresholds stay exact (D6)', () => {
  // The odd-cents figure from the Curtains case shows as a whole dollar.
  assert.equal(formatPrice(false, '$74.87', 74.87, 74.87).value, '$75')
  // Half-up, pinned: .50 rounds up, .49 rounds down.
  assert.equal(formatPrice(false, null, 74.5, 74.5).value, '$75')
  assert.equal(formatPrice(false, null, 74.49, 74.49).value, '$74')
  // Range ends round independently.
  assert.equal(formatPrice(false, null, 74.87, 240.4).value, '$75–$240')
  // A range that collapses to one figure after rounding shows that
  // figure alone, never "$75–$75".
  assert.equal(formatPrice(false, null, 75.2, 75.4).value, '$75')
  assert.equal(listPriceLabel(false, null, 75.2, 75.4).text, '$75')
  // "From" uses the rounded minimum.
  const from = formatPrice(false, 'From $74.87', 74.87, 74.87)
  assert.equal(from.prefix, 'From')
  assert.equal(from.value, '$75')
  // Thresholds run on the ACTUAL amounts: 2500.40 is over the suppress
  // bound even though it would round to $2500; 1000.40 is in the flag
  // band and still displays, rounded.
  assert.equal(formatPrice(false, null, 2500.4, 2500.4).kind, 'unknown')
  assert.equal(formatPrice(false, null, 1000.4, 1000.4).value, '$1000')
  // Free and no-price fallbacks are unchanged by rounding.
  assert.equal(formatPrice(true, null).value, 'Free')
  assert.equal(formatPrice(false, null).value, 'See website')
})

test('compatible statements are not conflicts: identical display, floor beside its range, verbatim case', () => {
  const blank = { isFree: false, price: null, priceMin: null, priceMax: null }
  const from75 = { isFree: false, price: 'From $75', priceMin: 75, priceMax: 75 }
  const range = { isFree: false, price: '$75 – $240', priceMin: 75, priceMax: 240 }
  // (a) A "From $75" floor beside the $75–$240 range that starts at that
  // floor: compatible, and the canonical price is the fuller statement
  // (the range), whichever order the rows arrive in.
  assert.equal(showingPriceConflict([from75, range]), false)
  assert.deepEqual(resolveShowingPriceFields([from75, range]), { isFree: false, price: '$75 – $240', priceMin: 75, priceMax: 240 })
  assert.deepEqual(resolveShowingPriceFields([range, from75]), { isFree: false, price: '$75 – $240', priceMin: 75, priceMax: 240 })
  // (b) Pooled free-plus-paid columns (0–50, which display "From $50")
  // beside a "From $50" string: identical displayed headline, no conflict.
  const pooled = { isFree: false, price: 'Free – $50', priceMin: 0, priceMax: 50 }
  const from50 = { isFree: false, price: 'From $50', priceMin: 50, priceMax: 50 }
  assert.equal(listPriceLabel(pooled.isFree, pooled.price, pooled.priceMin, pooled.priceMax).text, 'From $50')
  assert.equal(showingPriceConflict([pooled, from50]), false)
  // Identical display after D6 rounding is not a conflict either:
  // $74.87 and $75 both render "$75".
  const cents = { isFree: false, price: '$74.87', priceMin: 74.87, priceMax: 74.87 }
  const whole = { isFree: false, price: '$75', priceMin: 75, priceMax: 75 }
  assert.equal(showingPriceConflict([cents, whole]), false)
  // (c) Verbatim labels compare normalised for case and whitespace.
  const gold = { isFree: false, price: 'Gold coin donation', priceMin: null, priceMax: null }
  const goldLower = { isFree: false, price: '  gold   coin donation ', priceMin: null, priceMax: null }
  assert.equal(showingPriceConflict([gold, goldLower]), false)
  assert.equal(storedPriceSignature(gold), storedPriceSignature(goldLower))
  // The canonical text stamped for a verbatim statement is
  // order-independent: trimmed and whitespace-collapsed, carrying the
  // lexicographically smallest variant's capitalisation, so both row
  // orders render the identical string on every surface.
  const canonicalGold = { isFree: false, price: 'Gold coin donation', priceMin: null, priceMax: null }
  assert.deepEqual(resolveShowingPriceFields([gold, goldLower]), canonicalGold)
  assert.deepEqual(resolveShowingPriceFields([goldLower, gold]), canonicalGold)
  assert.equal(listPriceLabel(false, resolveShowingPriceFields([goldLower, gold])!.price).text, 'Gold coin donation')
  assert.equal(listPriceLabel(false, resolveShowingPriceFields([gold, goldLower])!.price).text, 'Gold coin donation')
  // A priced row beside an unpriced one resolves to the priced row's
  // fields; no stated price at all resolves to null (leave the row).
  assert.deepEqual(resolveShowingPriceFields([blank, range]), { isFree: false, price: '$75 – $240', priceMin: 75, priceMax: 240 })
  assert.equal(resolveShowingPriceFields([blank]), null)
  assert.equal(resolveShowingPriceFields([]), null)
})

test('genuinely incompatible statements remain conflicts and resolve to no price', () => {
  const free = { isFree: true, price: null, priceMin: null, priceMax: null }
  const range = { isFree: false, price: '$75 – $240', priceMin: 75, priceMax: 240 }
  const single40 = { isFree: false, price: '$40', priceMin: 40, priceMax: 40 }
  const single50 = { isFree: false, price: '$50', priceMin: 50, priceMax: 50 }
  const higherFloor = { isFree: false, price: '$80 – $240', priceMin: 80, priceMax: 240 }
  const exact100 = { isFree: false, price: '$100', priceMin: 100, priceMax: 100 }
  const from75 = { isFree: false, price: 'From $75', priceMin: 75, priceMax: 75 }
  // Free vs paid, two different single prices, ranges with different
  // floors, an exact price against a range, and a floor that does not
  // match the range's floor all stay conflicts.
  assert.equal(showingPriceConflict([free, range]), true)
  assert.equal(showingPriceConflict([single40, single50]), true)
  assert.equal(showingPriceConflict([range, higherFloor]), true)
  assert.equal(showingPriceConflict([exact100, range]), true)
  assert.equal(showingPriceConflict([from75, higherFloor]), true)
  assert.deepEqual(resolveShowingPriceFields([free, range]), { ...UNKNOWN_PRICE_FIELDS })
})

test('verbatim canonical form prefers a non-all-caps variant, order-independently', () => {
  // Plain lexicographic (UTF-16) order would pick the ALL-CAPS variant
  // ("GOLD COIN DONATION" sorts before "Gold coin donation"); the
  // canonical form must prefer the non-all-caps variant in both orders.
  const caps = { isFree: false, price: 'GOLD COIN DONATION', priceMin: null, priceMax: null }
  const mixed = { isFree: false, price: 'Gold coin donation', priceMin: null, priceMax: null }
  assert.equal(showingPriceConflict([caps, mixed]), false)
  const canonicalMixed = { isFree: false, price: 'Gold coin donation', priceMin: null, priceMax: null }
  assert.deepEqual(resolveShowingPriceFields([caps, mixed]), canonicalMixed)
  assert.deepEqual(resolveShowingPriceFields([mixed, caps]), canonicalMixed)
  // All-caps-only variants still resolve deterministically: the
  // lexicographically smallest collapsed variant, in both row orders.
  const capsSpaced = { isFree: false, price: '  GOLD   COIN DONATION ', priceMin: null, priceMax: null }
  const canonicalCaps = { isFree: false, price: 'GOLD COIN DONATION', priceMin: null, priceMax: null }
  assert.deepEqual(resolveShowingPriceFields([caps, capsSpaced]), canonicalCaps)
  assert.deepEqual(resolveShowingPriceFields([capsSpaced, caps]), canonicalCaps)
})

test('the C8 range cap: a pooled span beyond the sanity ratio displays its floor', () => {
  // The audit's sip-and-paint: $37.54–$683.66 stored (18.2×) renders "From $38".
  assert.equal(listPriceLabel(false, null, 37.54, 683.66).text, 'From $38')
  assert.deepEqual(formatPrice(false, null, 37.54, 683.66), { prefix: 'From', value: '$38', kind: 'paid', hasFree: false })
  // 16× is beyond the ratio too.
  assert.equal(listPriceLabel(false, null, 25, 400).text, 'From $25')
  // A plausible per-ticket span (GA→VIP ≈12×) renders whole.
  assert.equal(listPriceLabel(false, null, 99, 1200).text, '$99–$1200')
  // Below the $5 floor the ratio is not judged: small spans stay whole,
  // even at ratios that would cap a larger floor (2/40 is 20×).
  assert.equal(listPriceLabel(false, null, 2, 25).text, '$2–$25')
  assert.equal(listPriceLabel(false, null, 2, 40).text, '$2–$40')
  // The cap is display-only: the uncapped read keeps the full range.
  assert.equal(listPriceLabel(false, null, 37.54, 683.66, { uncapped: true }).text, '$38–$684')
})

test('the C8 range cap never reaches the signature path: capped displays still conflict', () => {
  const wide = { isFree: false, price: null, priceMin: 37.54, priceMax: 683.66 }
  const narrower = { isFree: false, price: null, priceMin: 37.54, priceMax: 600 }
  // Both rows DISPLAY identically under the cap…
  assert.equal(listPriceLabel(wide.isFree, wide.price, wide.priceMin, wide.priceMax).text, 'From $38')
  assert.equal(listPriceLabel(narrower.isFree, narrower.price, narrower.priceMin, narrower.priceMax).text, 'From $38')
  // …but their statements are built uncapped, so the signatures still
  // differ and the showing is still a genuine price conflict.
  assert.notEqual(storedPriceSignature(wide), storedPriceSignature(narrower))
  assert.equal(showingPriceConflict([wide, narrower]), true)
  assert.deepEqual(resolveShowingPriceFields([wide, narrower]), UNKNOWN_PRICE_FIELDS)
})
