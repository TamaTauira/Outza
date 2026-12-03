import assert from 'node:assert/strict'
import test from 'node:test'
import { fidelityCategoryPhrase, fidelityCategoryShown, fidelityLine, fidelityWhen } from './ask-fidelity'

// P5 (audit H12, copy part): the fidelity line's exact wording. The
// pack's worked example — asked Thursday for Friday night — must come
// out byte-for-byte, and every relative daypart must be true of the
// parsed span (the lib/daypart rule: "tonight" is an evening start
// today, never the calendar date alone).

const line = (over: Partial<Parameters<typeof fidelityLine>[0]>) => fidelityLine({
  keyword: 'jazz', cityLabel: 'Sydney & the NSW Coast', category: 'Music',
  dateFrom: '2026-12-04', dateTo: '2026-12-04', timeOfDay: 'evening', soon: false, today: '2026-12-03',
  ...over,
})

test('the pack’s worked example, byte-for-byte', () => {
  assert.equal(line({}), 'No jazz in Sydney & the NSW Coast tomorrow night — closest live music is below.')
})

test('an evening ask for today is "tonight"', () => {
  assert.equal(line({ today: '2026-12-04' }), 'No jazz in Sydney & the NSW Coast tonight — closest live music is below.')
})

test('today’s other dayparts speak plainly', () => {
  assert.equal(fidelityWhen({ dateFrom: '2026-12-04', dateTo: '2026-12-04', timeOfDay: 'morning', soon: false }, '2026-12-04'), 'this morning')
  assert.equal(fidelityWhen({ dateFrom: '2026-12-04', dateTo: '2026-12-04', timeOfDay: 'afternoon', soon: false }, '2026-12-04'), 'this afternoon')
  assert.equal(fidelityWhen({ dateFrom: '2026-12-04', dateTo: '2026-12-04', timeOfDay: 'any', soon: false }, '2026-12-04'), 'today')
})

test('tomorrow takes its daypart with it', () => {
  assert.equal(fidelityWhen({ dateFrom: '2026-12-04', dateTo: '2026-12-04', timeOfDay: 'any', soon: false }, '2026-12-03'), 'tomorrow')
  assert.equal(fidelityWhen({ dateFrom: '2026-12-04', dateTo: '2026-12-04', timeOfDay: 'morning', soon: false }, '2026-12-03'), 'tomorrow morning')
  assert.equal(fidelityWhen({ dateFrom: '2026-12-04', dateTo: '2026-12-04', timeOfDay: 'afternoon', soon: false }, '2026-12-03'), 'tomorrow afternoon')
})

test('a further-out single day names its weekday', () => {
  assert.equal(fidelityWhen({ dateFrom: '2026-12-04', dateTo: '2026-12-04', timeOfDay: 'evening', soon: false }, '2026-12-01'), 'on Friday night')
  assert.equal(fidelityWhen({ dateFrom: '2026-12-05', dateTo: '2026-12-05', timeOfDay: 'any', soon: false }, '2026-12-01'), 'on Saturday')
})

test('the coming Saturday–Sunday span is "this weekend"', () => {
  assert.equal(fidelityWhen({ dateFrom: '2026-12-05', dateTo: '2026-12-06', timeOfDay: 'any', soon: false }, '2026-12-03'), 'this weekend')
  assert.equal(fidelityWhen({ dateFrom: '2026-12-05', dateTo: '2026-12-06', timeOfDay: 'any', soon: false }, '2026-12-04'), 'this weekend')
  assert.equal(fidelityWhen({ dateFrom: '2026-12-05', dateTo: '2026-12-06', timeOfDay: 'any', soon: false }, '2026-12-05'), 'this weekend')
})

test('"next weekend" asked on a Saturday is NOT "this weekend"', () => {
  // The parser's next-weekend span starts exactly seven days out; the
  // phrase must fall back to the explicit dates rather than claim it.
  assert.equal(fidelityWhen({ dateFrom: '2026-12-12', dateTo: '2026-12-13', timeOfDay: 'any', soon: false }, '2026-12-05'), 'from Sat 12 Dec to Sun 13 Dec')
})

test('a longer span keeps its explicit dates', () => {
  assert.equal(fidelityWhen({ dateFrom: '2026-12-11', dateTo: '2026-12-20', timeOfDay: 'any', soon: false }, '2026-12-03'), 'from Fri 11 Dec to Sun 20 Dec')
})

test('a "soon" ask is the next few hours', () => {
  assert.equal(fidelityWhen({ dateFrom: '2026-12-04', dateTo: '2026-12-04', timeOfDay: 'any', soon: true }, '2026-12-04'), 'in the next few hours')
})

test('categories speak naturally: Music is live music, others use their name', () => {
  assert.equal(fidelityCategoryPhrase('Music'), 'live music')
  assert.equal(fidelityCategoryPhrase('Arts & Culture'), 'arts & culture')
  assert.equal(line({ category: 'Arts & Culture', keyword: 'opera' }), 'No opera in Sydney & the NSW Coast tomorrow night — closest arts & culture is below.')
})

test('the named category must be one the shown rows actually carry', () => {
  // The inferred category is sometimes only a ranking hint: naming it
  // over rows of other categories would claim a closeness not shown.
  assert.equal(fidelityCategoryShown('Arts & Culture', ['Music', 'Community']), 'Music')
  assert.equal(fidelityCategoryShown('Music', ['Music', 'Community']), 'Music')
  assert.equal(fidelityCategoryShown('', ['Community']), 'Community')
  assert.equal(fidelityCategoryShown('Music', []), '')
})

test('with no matched category the line falls back to the matches themselves', () => {
  assert.equal(line({ category: '' }), 'No jazz in Sydney & the NSW Coast tomorrow night — the closest matches are below.')
})
