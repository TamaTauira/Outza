import assert from 'node:assert/strict'
import { test } from 'node:test'
import { auToIso, isoToAu, localWeekendRange, maskAuDateInput, typedAuDate } from './au-date'

test('Australian dates parse to ISO and display as dd/mm/yyyy', () => {
  assert.equal(auToIso('19/11/2026'), '2026-11-19')
  assert.equal(auToIso('1/2/2026'), '2026-02-01')
  assert.equal(auToIso('2026-11-19'), '2026-11-19')
  assert.equal(isoToAu('2026-11-19'), '19/11/2026')
  assert.equal(isoToAu('2026-11-19T00:00:00.000Z'), '19/11/2026')
  assert.equal(auToIso('31/02/2026'), null)
  assert.equal(auToIso('29/02/2024'), '2024-02-29')
  assert.equal(auToIso('29/02/2026'), null)
  assert.equal(auToIso('19-11-2026'), null)
  assert.equal(auToIso(''), null)
  assert.equal(isoToAu('not-a-date'), '')
})

test('localWeekendRange: a Saturday runs Sat-Sun, never Sat-Mon', () => {
  // 2026-12-05 is a Saturday.
  assert.deepEqual(localWeekendRange(new Date(2026, 11, 5, 10, 0)), { dateFrom: '2026-12-05', dateTo: '2026-12-06' })
})

test('localWeekendRange: a Sunday is a one-day weekend', () => {
  // 2026-12-06 is a Sunday.
  assert.deepEqual(localWeekendRange(new Date(2026, 11, 6, 10, 0)), { dateFrom: '2026-12-06', dateTo: '2026-12-06' })
})

test('localWeekendRange: Friday runs Fri-Sun and midweek names the coming Friday', () => {
  // 2026-12-04 is a Friday; 2026-12-02 is a Wednesday.
  assert.deepEqual(localWeekendRange(new Date(2026, 11, 4, 10, 0)), { dateFrom: '2026-12-04', dateTo: '2026-12-06' })
  assert.deepEqual(localWeekendRange(new Date(2026, 11, 2, 10, 0)), { dateFrom: '2026-12-04', dateTo: '2026-12-06' })
})

test('localWeekendRange: Mon-Thu name the coming Friday-Sunday', () => {
  // 2026-12-07 is a Monday, 2026-12-08 a Tuesday, 2026-12-03 a Thursday.
  assert.deepEqual(localWeekendRange(new Date(2026, 11, 7, 10, 0)), { dateFrom: '2026-12-11', dateTo: '2026-12-13' })
  assert.deepEqual(localWeekendRange(new Date(2026, 11, 8, 10, 0)), { dateFrom: '2026-12-11', dateTo: '2026-12-13' })
  assert.deepEqual(localWeekendRange(new Date(2026, 11, 3, 10, 0)), { dateFrom: '2026-12-04', dateTo: '2026-12-06' })
})

test('maskAuDateInput: progressive typing builds dd/mm/yyyy', () => {
  assert.equal(maskAuDateInput('0'), '0')
  assert.equal(maskAuDateInput('05'), '05')
  assert.equal(maskAuDateInput('05/'), '05/')
  assert.equal(maskAuDateInput('05/1'), '05/1')
  assert.equal(maskAuDateInput('05/12'), '05/12')
  assert.equal(maskAuDateInput('05/12/2'), '05/12/2')
  assert.equal(maskAuDateInput('05/12/2026'), '05/12/2026')
})

test('maskAuDateInput: paste, letters and over-length input', () => {
  assert.equal(maskAuDateInput('05122026'), '05/12/2026')
  assert.equal(maskAuDateInput('05.12.2026'), '05/12/2026')
  assert.equal(maskAuDateInput('a0b5c1d2e2f0g2h6'), '05/12/2026')
  assert.equal(maskAuDateInput('051220269999'), '05/12/2026')
  assert.equal(maskAuDateInput(''), '')
})

test('typedAuDate: pasted dates normalise instead of being mangled by the mask', () => {
  assert.deepEqual(typedAuDate('5/12/2026'), { text: '05/12/2026', iso: '2026-12-05' })
  assert.deepEqual(typedAuDate('2026-12-05'), { text: '05/12/2026', iso: '2026-12-05' })
  assert.deepEqual(typedAuDate('05/12/2026'), { text: '05/12/2026', iso: '2026-12-05' })
})

test('typedAuDate: typed digit streams keep the positional mask', () => {
  assert.deepEqual(typedAuDate('05122026'), { text: '05/12/2026', iso: '2026-12-05' })
  assert.deepEqual(typedAuDate('05/1'), { text: '05/1', iso: null })
  assert.deepEqual(typedAuDate('07/1'), { text: '07/1', iso: null })
  assert.deepEqual(typedAuDate(''), { text: '', iso: null })
})

test('typedAuDate: a complete but impossible date stays visible with no ISO', () => {
  assert.deepEqual(typedAuDate('31022026'), { text: '31/02/2026', iso: null })
})
