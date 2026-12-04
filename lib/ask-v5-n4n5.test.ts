import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { constraintHitLine, type ConstraintFilters, type ConstraintRow } from './ask-constraints'
import { listClockLabel, listClockUnit } from '../components/list-clock'
import { formatBoardRange } from './listing-window'

// Ruthless Audit v5, Batch B4 — N4 (the settled one-unit time format
// in the accessible layer) + N5 (Ask's fidelity line apologising for
// a perfect answer; Ask result titles clipping on one line).

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// ---------- N5: the all-hit fidelity line ----------

const auditFilters: ConstraintFilters = { category: 'Music', suburb: 'Newtown', timeOfDay: 'evening', maxPrice: 30, isFree: false }
const risingTide: ConstraintRow = { category: 'Music', suburb: 'Newtown', venueName: 'Bootleggers', time: '19:00', isFree: false, priceMin: 11, price: '$11' }

test('N5: the audit answer earns the all-hit line, enumerated from the parse', () => {
  assert.equal(
    constraintHitLine(auditFilters, [risingTide], 'on Saturday night'),
    'All four boxes ticked: live music, Newtown, Saturday night, under $30.',
  )
  // The caller's relative wording for the same span is honoured as-is.
  assert.equal(
    constraintHitLine(auditFilters, [risingTide], 'tomorrow night'),
    'All four boxes ticked: live music, Newtown, tomorrow night, under $30.',
  )
})

test('N5: the count and list come from the parse, never hard-coded', () => {
  assert.equal(
    constraintHitLine({ category: '', suburb: '', timeOfDay: 'any', maxPrice: 30, isFree: false }, [risingTide], ''),
    'One box ticked: under $30.',
  )
  assert.equal(
    constraintHitLine({ category: 'Music', suburb: '', timeOfDay: 'any', maxPrice: null, isFree: true }, [{ ...risingTide, isFree: true, priceMin: 0 }], ''),
    'All two boxes ticked: live music, free.',
  )
  assert.equal(
    constraintHitLine({ category: '', suburb: 'Newtown', timeOfDay: 'any', maxPrice: null, isFree: false }, [risingTide], ''),
    'One box ticked: Newtown.',
  )
})

test('N5: any miss — stated or daypart — earns no all-hit line', () => {
  // The audit's own wrong stop: wrong category, wrong suburb, 4pm.
  const wrongStop: ConstraintRow = { category: 'Arts & Culture', suburb: 'CBD', time: '16:00', isFree: false, priceMin: 20 }
  assert.equal(constraintHitLine(auditFilters, [wrongStop], 'on Saturday night'), null)
  // A budget miss alone is still a miss.
  assert.equal(constraintHitLine(auditFilters, [{ ...risingTide, priceMin: 45, price: '$45' }], 'on Saturday night'), null)
  // A morning ask answered only with an evening row: the miss check
  // never dimensioned it, but the all-hit line must not claim it.
  assert.equal(
    constraintHitLine({ category: '', suburb: '', timeOfDay: 'morning', maxPrice: null, isFree: false }, [risingTide], 'this morning'),
    null,
  )
  // Nothing stated, or nothing shown: no line.
  assert.equal(constraintHitLine({ category: '', suburb: '', timeOfDay: 'any', maxPrice: null, isFree: false }, [risingTide], ''), null)
  assert.equal(constraintHitLine(auditFilters, [], 'on Saturday night'), null)
})

test('N5: the sheet wires the all-hit line ahead of the relaxed hedge, and rows take the two-line title', () => {
  const bar = read('../components/ai-search-bar.tsx')
  assert.match(bar, /constraintHitLine\(data\.filters, data\.results/, 'the sheet computes the all-hit line from the parse and the shown rows')
  assert.ok(bar.indexOf('constraintHitLine') < bar.indexOf('Couldn’t nail every word'), 'the all-hit line is consulted before the generic hedge can render')
  assert.match(bar, /twoLineTitle/, 'Ask result rows opt into the two-line title treatment')
  const row = read('../components/board-row.tsx')
  assert.match(row, /twoLineTitle && 'line-clamp-2'/, 'the mobile Ask row title wears the board cards’ line-clamp-2 utility')
  assert.match(row, /twoLineTitle \? 'line-clamp-2' : 'truncate'/, 'the desktop Ask row title takes the same clamp instead of truncate')
  const css = read('../app/globals.css')
  assert.match(css, /\.vp-mrow\.is-ask\s*\{[^}]*--vp-list-row-h:\s*118px/, 'the Ask row grows by one line to hold the second title line')
  assert.match(css, /\.vp-mrow\.is-ask \.vp-mrow-title\s*\{[^}]*white-space:\s*normal/, 'the Ask title releases the one-line nowrap under the clamp')
  assert.ok(!css.includes('-webkit-line-clamp: 2'), 'the clamp stays on the element as a utility — globals keeps its ban (list-row rule)')
})

// ---------- N4: one formatter, both layers ----------

test('N4: the clock unit helper composes one unit for both parts', () => {
  const when = formatBoardRange({ date: '2026-12-05', time: '06:30', endTime: '07:00' })
  assert.equal(listClockUnit(when, 'start'), '6:30am')
  assert.equal(listClockUnit(when, 'end'), '7:00am')
  assert.equal(listClockLabel(when), '6:30am to 7:00am')
  const overnight = formatBoardRange({ date: '2026-11-24', time: '22:00', endTime: '02:00' })
  assert.equal(listClockUnit(overnight, 'end'), '2:00am')
  assert.equal(listClockLabel(overnight), '10:00pm to 2:00am, next day')
})

test('N4: ListClock names itself with the helper string and hides the split cells', () => {
  const clock = read('../components/list-clock.tsx')
  assert.match(clock, /aria-label=\{listClockUnit\(when, 'start'\)\}/, 'the start clock’s accessible name is the shared one-unit helper')
  assert.match(clock, /aria-label=\{name\}/, 'the end clock’s accessible name is built from the same helper')
  assert.match(clock, /<span className="vp-clock-hm" aria-hidden>/, 'the digits cell is hidden from the accessibility tree')
  assert.match(clock, /aria-hidden>\s*\{when\.ampm\}/, 'the meridiem cell is hidden from the accessibility tree')
  assert.ok(!clock.includes('${when.hm} ${when.ampm}'), 'no spaced re-join survives in the clock component')
})

test('N4: the desktop stack’s visual cells hide behind its one-unit aria-label', () => {
  const row = read('../components/board-row.tsx')
  assert.match(row, /<span className="vp-time-start" aria-hidden>/, 'the desktop start cells are hidden — the stack’s aria-label speaks')
  assert.match(row, /<span className="vp-time-end" aria-hidden>/, 'the desktop end cells are hidden — the stack’s aria-label speaks')
})
