import assert from 'node:assert/strict'
import test from 'node:test'
import { CITIES } from './cities'
import { readPrice } from './price'
import { eventbriteExternalId, filedCity, freePassMayMarkFree, priceFromAvailability } from './sources/eventbrite'

test('eventbrite events carry their source id as externalId', () => {
  assert.equal(eventbriteExternalId({ id: 123456789 }), '123456789')
  assert.equal(eventbriteExternalId({ id: '98765' }), '98765')
  assert.equal(eventbriteExternalId({ id: '' }), null)
  assert.equal(eventbriteExternalId({}), null)
  assert.equal(eventbriteExternalId(null), null)
  assert.equal(eventbriteExternalId(undefined), null)
})

test('a paid ticket class wins over the is_free flag in the availability price', () => {
  const mixed = priceFromAvailability({
    is_free: true,
    minimum_ticket_price: { major_value: '0' },
    maximum_ticket_price: { major_value: '25' },
  })
  assert.notEqual(mixed, 'Free')
  assert.equal(readPrice(mixed).isFree, false)
  assert.equal(readPrice(mixed).max, 25)
  assert.equal(priceFromAvailability({ is_free: true }), 'Free')
  assert.equal(
    priceFromAvailability({ minimum_ticket_price: { major_value: '20' }, maximum_ticket_price: { major_value: '40' } }),
    '$20 – $40',
  )
  assert.equal(priceFromAvailability(null), null)
})

test('the free-events pass may mark an event free only on positive evidence of free', () => {
  // Some free classes, some paid: not a free event, however the passes land.
  assert.equal(freePassMayMarkFree({ is_free: true, maximum_ticket_price: { major_value: '25' } }, 'Free'), false)
  assert.equal(freePassMayMarkFree(null, '$20'), false)
  // The is_free flag alone is not evidence. This case used to return true:
  // with no amount evidence anywhere, the bare flag certified the event free
  // by itself — and a 'Free' price string derived from that same flag counted
  // as corroboration. Both routes are circular and now return false.
  assert.equal(freePassMayMarkFree({ is_free: true }, null), false)
  assert.equal(freePassMayMarkFree({ is_free: true }, 'Free'), false)
  // Positive evidence from actual amounts: $0 amounts mark free, with or
  // without the flag, and a $0 maximum needs no flag at all. A positive
  // amount alongside the flag still blocks.
  assert.equal(
    freePassMayMarkFree({ is_free: true, minimum_ticket_price: { major_value: '0' }, maximum_ticket_price: { major_value: '0' } }, null),
    true,
  )
  assert.equal(
    freePassMayMarkFree({ minimum_ticket_price: { major_value: '0' }, maximum_ticket_price: { major_value: '0' } }, 'Free'),
    true,
  )
  assert.equal(freePassMayMarkFree({ is_free: true, maximum_ticket_price: { major_value: '25' } }, null), false)
  assert.equal(freePassMayMarkFree({ maximum_ticket_price: { major_value: '0' } }, null), true)
  // A wholly-Free resolved price from the destination lookup still counts.
  assert.equal(freePassMayMarkFree(null, 'Free'), true)
  // No price evidence at all: the free listing alone is not proof.
  assert.equal(freePassMayMarkFree(null, null), false)
  assert.equal(freePassMayMarkFree({}, null), false)
})

test('a pin-less eventbrite result files by its address, not the searched city', () => {
  const perth = CITIES.find((c) => c.name === 'Perth')!
  // Wellington, New Zealand, surfaced on a Perth search: positively
  // foreign, so it is skipped rather than filed under Perth.
  assert.equal(filedCity(perth, NaN, NaN, '54 Courtenay Place, Te Aro, Wellington 6011, New Zealand'), null)
  // A Tasmanian address files under Hobart.
  assert.equal(filedCity(perth, NaN, NaN, '1 Davey Street, Hobart TAS 7000'), 'Hobart')
  // A Sydney address on a Perth search files under Sydney.
  assert.equal(filedCity(perth, NaN, NaN, '123 Pitt Street, Sydney NSW 2000'), 'Sydney')
  // A country word inside a street name is not foreign evidence.
  assert.equal(filedCity(perth, NaN, NaN, '10 France Street, Auburn NSW 2144'), 'Sydney')
  // An address stating another state, with no resolvable catalogue place,
  // is skipped rather than filed under the searched city.
  assert.equal(filedCity(perth, NaN, NaN, '1 Beach Road, VIC 3220'), null)
  // No evidence at all: the searched city remains the fallback.
  assert.equal(filedCity(perth, NaN, NaN, 'Unit 4, 12 Smith Street'), 'Perth')
  assert.equal(filedCity(perth, NaN, NaN, null), 'Perth')
})
