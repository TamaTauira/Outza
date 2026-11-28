import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { formatBoardRange } from './listing-window'
import { listClockLabel, listPlaceLine } from '../components/list-clock'

const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8')
const row = readFileSync(new URL('../components/board-row.tsx', import.meta.url), 'utf8')
const clock = readFileSync(new URL('../components/list-clock.tsx', import.meta.url), 'utf8')
const card = readFileSync(new URL('../components/listing-board-card.tsx', import.meta.url), 'utf8')

test('the mobile list row is one fixed height and each line is clamped', () => {
  assert.match(css, /--vp-list-row-h:\s*92px/)
  assert.match(css, /\.vp-mrow\s*\{[^}]*height:\s*var\(--vp-list-row-h\)/)
  assert.match(css, /\.vp-mrow\s*\{[^}]*max-height:\s*var\(--vp-list-row-h\)/)
  assert.match(css, /\.vp-mrow\s*\{[^}]*overflow:\s*hidden/)
  assert.match(css, /\.vp-mrow-title,\s*\.vp-mrow-venue,\s*\.vp-mrow-venue-inline\s*\{[^}]*white-space:\s*nowrap/)
  assert.match(css, /\.vp-mrow-title,\s*\.vp-mrow-venue,\s*\.vp-mrow-venue-inline\s*\{[^}]*text-overflow:\s*ellipsis/)
  assert.match(css, /\.vp-mrow\.is-title-2 \.vp-mrow-title\s*\{[^}]*-webkit-line-clamp:\s*2/)
  assert.match(css, /\.vp-board-title,\s*\.vp-board-venue\s*\{[^}]*white-space:\s*nowrap/)
  assert.match(css, /\.vp-board-title,\s*\.vp-board-venue\s*\{[^}]*text-overflow:\s*ellipsis/)
  assert.match(css, /\.vp-board-body\s*\{[^}]*max-height:\s*114px/)
  assert.match(css, /\.vp-clock\s*\{[^}]*font-variant-numeric:\s*tabular-nums/)
  assert.match(css, /\.vp-clock-hm\s*\{[^}]*text-align:\s*right/)
  assert.match(row, /data-vp-row="list"/)
  assert.match(row, /vp-mrow-title/)
  assert.match(row, /className="vp-mrow-venue"/)
  assert.match(card, /vp-board-title/)
  assert.match(card, /data-vp-card="board"/)
})

test('a next-day finish wears the Option D label above the end time, never a superscript', () => {
  // The label text lives in one shared component in the clock module.
  assert.match(clock, /export function NextDayLabel/)
  assert.match(clock, /\+1 DAY/)
  // Both list rows render it inside the time column: the desktop stack gets
  // a dedicated label line above the finish, and the mobile row puts the
  // label in the empty time-column slot above its end clock.
  assert.match(row, /vp-time-note/)
  assert.match(row, /<NextDayLabel className="vp-time-nextday" \/>/)
  assert.match(row, /<NextDayLabel className="vp-mrow-nextday" \/>/)
  // The superscript treatments are gone: no sup beside the desktop finish
  // and none hanging off the shared end clock (list rows and board cards).
  assert.ok(!row.includes('"vp-time-next"'), 'board-row must not render the old vp-time-next superscript')
  assert.ok(!clock.includes('vp-clock-note'), 'list-clock must not render the old vp-clock-note superscript')
  assert.ok(!clock.includes('<sup'), 'list-clock must not render any superscript marker')
  assert.ok(!css.includes('.vp-time-next {'), 'globals.css must not keep the .vp-time-next rule')
  assert.ok(!css.includes('.vp-clock-note'), 'globals.css must not keep the .vp-clock-note rule')
  // The desktop time column is three fixed lines — start, label, finish —
  // so finishes share one baseline whether or not the label is showing,
  // and the finish ring tracks the finish line past the label line.
  assert.match(css, /\.vp-time\s*\{[^}]*grid-template-rows:\s*var\(--lh\) var\(--nlh\) var\(--lh\)/)
  assert.match(css, /\.vp-time-note\s*\{[^}]*text-align:\s*right/)
  assert.match(css, /\.vp-time-nextday\s*\{[^}]*color:\s*var\(--vp-brand-pink\)/)
  assert.match(css, /\.vp-time-ring\s*\{[^}]*top:\s*calc\(var\(--lh\) \* 1\.5 \+ var\(--nlh\)/)
  assert.match(css, /\.vp-mrow-nextday\s*\{[^}]*grid-column:\s*2/)
  assert.match(css, /\.vp-mrow-nextday\s*\{[^}]*grid-row:\s*2/)
  // The spoken range still names the next day even though the visual
  // marker moved into the label line.
  const overnight = formatBoardRange({ date: '2026-11-24', time: '22:00', endTime: '02:00' })
  assert.equal(overnight.endNote, '+1')
  assert.equal(listClockLabel(overnight), '10:00 pm to 2:00 am, next day')
})

test('a finish is spoken with to, and the place line stays one field', () => {
  const when = formatBoardRange({ date: '2026-11-24', time: '10:00', endTime: '10:40' })
  const label = listClockLabel(when)
  assert.equal(label, '10:00 am to 10:40 am')
  assert.equal(/until/i.test(label), false)
  assert.equal(listPlaceLine('The Hall · Newtown', null), 'The Hall · Newtown')
  assert.equal(listPlaceLine('The Hall · Newtown', '+1'), 'The Hall · Newtown')
  assert.equal(listPlaceLine('The Hall · Newtown', '2 Nov'), 'The Hall · Newtown · 2 Nov')
})
