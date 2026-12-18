import assert from 'node:assert/strict'
import test from 'node:test'
import { largestMoshtixImage, oztixFeedPrice } from './sources/ticketing'

test('oztix zero-only amounts without the IsFree signal are unknown, not free (P1-014)', () => {
  // The Savoy signature: a door-only event whose feed carries 0 placeholder
  // amounts. 0/0 with IsFree false or absent must never read as Free.
  const zeroFalse = oztixFeedPrice({ PriceFrom: 0, MaxPrice: 0, IsFree: false })
  assert.equal(zeroFalse.price, null)
  assert.equal(zeroFalse.isFree, false)
  assert.equal(zeroFalse.min, null)
  assert.equal(zeroFalse.max, null)

  const zeroAbsent = oztixFeedPrice({ PriceFrom: 0, PriceTo: 0 })
  assert.equal(zeroAbsent.price, null)
  assert.equal(zeroAbsent.isFree, false)

  // A lone 0 with the other side absent collapses the same way.
  const loneZero = oztixFeedPrice({ PriceFrom: 0, IsFree: false })
  assert.equal(loneZero.price, null)
  assert.equal(loneZero.isFree, false)

  // The MinPrice/PriceTo fallback fields carry the same placeholder.
  const fallbackZero = oztixFeedPrice({ MinPrice: 0, PriceTo: 0 })
  assert.equal(fallbackZero.price, null)
  assert.equal(fallbackZero.isFree, false)
})

test('oztix free requires the explicit IsFree signal (P1-014)', () => {
  const signalledZero = oztixFeedPrice({ PriceFrom: 0, MaxPrice: 0, IsFree: true })
  assert.equal(signalledZero.price, 'Free')
  assert.equal(signalledZero.isFree, true)

  const signalledBlank = oztixFeedPrice({ IsFree: true })
  assert.equal(signalledBlank.price, 'Free')
  assert.equal(signalledBlank.isFree, true)

  const signalledString = oztixFeedPrice({ PriceFrom: 0, MaxPrice: 0, IsFree: 'true' })
  assert.equal(signalledString.price, 'Free')
  assert.equal(signalledString.isFree, true)

  // No amounts and no signal stays unknown, as before.
  const blank = oztixFeedPrice({})
  assert.equal(blank.price, null)
  assert.equal(blank.isFree, false)
})

test('oztix positive amounts are unchanged (P1-014)', () => {
  const range = oztixFeedPrice({ PriceFrom: 15, MaxPrice: 20, IsFree: false })
  assert.equal(range.price, '$15 – $20')
  assert.equal(range.isFree, false)
  assert.equal(range.min, 15)
  assert.equal(range.max, 20)

  const lone = oztixFeedPrice({ PriceFrom: 20 })
  assert.equal(lone.price, 'From $20')
  assert.equal(lone.isFree, false)

  // A $0 class pooled with a paid class still leads with the paid amount.
  const mixed = oztixFeedPrice({ PriceFrom: 0, MaxPrice: 25 })
  assert.equal(mixed.price, 'From $25')
  assert.equal(mixed.isFree, false)

  // A positive amount still wins over the free signal.
  const signalledPaid = oztixFeedPrice({ PriceFrom: 15, MaxPrice: 20, IsFree: true })
  assert.equal(signalledPaid.price, '$15 – $20')
  assert.equal(signalledPaid.isFree, false)
})

test('largestMoshtixImage picks the largest size-suffixed rendition', () => {
  const items = [
    { url: 'https://images.moshtix.com.au/uploads/ax140x140' },
    { url: 'https://images.moshtix.com.au/uploads/ax600x600' },
    { url: 'https://images.moshtix.com.au/uploads/ax300x300' },
  ]
  assert.equal(largestMoshtixImage(items), 'https://images.moshtix.com.au/uploads/ax600x600')
})

test('largestMoshtixImage falls back to the first usable item when none are suffixed', () => {
  const items = [
    { url: 'https://images.moshtix.com.au/uploads/plain-poster' },
    { url: 'https://images.moshtix.com.au/uploads/other-poster' },
  ]
  assert.equal(largestMoshtixImage(items), 'https://images.moshtix.com.au/uploads/plain-poster')
  // Suffixed items still win over an earlier un-suffixed one.
  const mixed = [
    { url: 'https://images.moshtix.com.au/uploads/plain-poster' },
    { url: 'https://images.moshtix.com.au/uploads/ax300x300' },
  ]
  assert.equal(largestMoshtixImage(mixed), 'https://images.moshtix.com.au/uploads/ax300x300')
})

test('largestMoshtixImage returns null when there is nothing usable', () => {
  assert.equal(largestMoshtixImage([]), null)
  assert.equal(largestMoshtixImage(null), null)
  assert.equal(largestMoshtixImage(undefined), null)
  assert.equal(largestMoshtixImage([{ url: '' }, {}]), null)
})
