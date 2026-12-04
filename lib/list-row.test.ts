import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { formatBoardRange } from './listing-window'
import { ListClock, listClockLabel, listPlaceLine } from '../components/list-clock'

const css = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8')
const row = readFileSync(new URL('../components/board-row.tsx', import.meta.url), 'utf8')
const clock = readFileSync(new URL('../components/list-clock.tsx', import.meta.url), 'utf8')
const card = readFileSync(new URL('../components/listing-board-card.tsx', import.meta.url), 'utf8')
const saveButton = readFileSync(new URL('../components/save-button.tsx', import.meta.url), 'utf8')
const itineraryButton = readFileSync(new URL('../components/itinerary-button.tsx', import.meta.url), 'utf8')
const eventList = readFileSync(new URL('../components/event-list.tsx', import.meta.url), 'utf8')
const localBrowse = readFileSync(new URL('../app/local/local-browse.tsx', import.meta.url), 'utf8')

test('the mobile list row is one fixed height and each line is clamped', () => {
  assert.match(css, /--vp-list-row-h:\s*92px/)
  assert.match(css, /\.vp-mrow\s*\{[^}]*height:\s*var\(--vp-list-row-h\)/)
  assert.match(css, /\.vp-mrow\s*\{[^}]*max-height:\s*var\(--vp-list-row-h\)/)
  assert.match(css, /\.vp-mrow\s*\{[^}]*overflow:\s*hidden/)
  assert.match(css, /\.vp-mrow-title,\s*\.vp-mrow-venue,\s*\.vp-mrow-venue-inline\s*\{[^}]*white-space:\s*nowrap/)
  assert.match(css, /\.vp-mrow-title,\s*\.vp-mrow-venue,\s*\.vp-mrow-venue-inline\s*\{[^}]*text-overflow:\s*ellipsis/)
  // The two-line title is retired (owner call, 2026-12-01): Local once
  // opted into a wrapTitle variant that let titles take a second line
  // and stretched the row past 92px. The Local list now renders the
  // shared row exactly as the home list does — one line, ellipsis — so
  // the opt-in, its class and its rule must not come back.
  assert.ok(!css.includes('.vp-mrow.is-title-2'), 'globals.css must not keep the retired two-line title rule')
  assert.ok(!row.includes('wrapTitle'), 'board-row must not keep the retired wrapTitle opt-in')
  assert.ok(!row.includes('is-title-2'), 'board-row must not render the retired two-line title class')
  assert.ok(!localBrowse.includes('wrapTitle'), 'the Local list must not opt into a two-line title')
  // Selector-independent guard (red review): a two-line clamp smuggled
  // back under a different selector (e.g. scoped to the Local shell)
  // would slip past the pins above, so the clamp itself is banned in
  // the stylesheet — the deleted rule was its only occurrence.
  assert.ok(!css.includes('-webkit-line-clamp: 2'), 'globals.css must not clamp a title to two lines under any selector')
  // Audit v4 N10 (2026-12-04) supersedes the board card half of the
  // two pins below: board card titles now wrap to two lines (the rail
  // card's line-clamp-2 utility, on the element — the globals ban on
  // a hand-rolled clamp above still holds), in a 40px title track in
  // a 134px body. The venue line keeps the one-line treatment, and
  // every list-row pin in this test is unchanged.
  assert.match(css, /\.vp-board-venue\s*\{[^}]*white-space:\s*nowrap/)
  assert.match(css, /\.vp-board-venue\s*\{[^}]*text-overflow:\s*ellipsis/)
  assert.match(css, /\.vp-board-body\s*\{[^}]*max-height:\s*134px/)
  assert.match(css, /\.vp-clock\s*\{[^}]*font-variant-numeric:\s*tabular-nums/)
  assert.match(css, /\.vp-clock-hm\s*\{[^}]*text-align:\s*right/)
  assert.match(row, /data-vp-row="list"/)
  assert.match(row, /vp-mrow-title/)
  assert.match(row, /className="vp-mrow-venue"/)
  assert.match(card, /vp-board-title/)
  assert.match(card, /data-vp-card="board"/)
})

test('a next-day finish on a mobile list row floats a tiny grey +1 above the am/pm, not the Option D label', () => {
  // Owner redesign v15 (2026-11-30): the "+1 DAY" label is gone from the
  // mobile row, and so is the v14 marker that sat before the end digits —
  // the row opts into the shared end clock's floatNote marker instead,
  // which floats the +1 above the am/pm, centred on it, so the end unit
  // stays one tight string. The desktop stack wears the same floated
  // marker now (desktop parity, pinned in the next test).
  assert.match(row, /<ListClock when=\{when\} part="end" floatNote \/>/)
  assert.ok(!row.includes('preNote'), 'the mobile row must not opt into the retired before-the-digits marker')
  assert.ok(!row.includes('vp-mrow-nextday'), 'the mobile row must not render the Option D label')
  assert.ok(!css.includes('.vp-mrow-nextday'), 'globals.css must not keep the .vp-mrow-nextday rule')
  // The label component is retired entirely: no surface renders the
  // "+1 DAY" label any more (desktop parity removed the wide stack's
  // label line too), so the shared clock module no longer carries it.
  assert.ok(!clock.includes('NextDayLabel'), 'list-clock must not keep the retired NextDayLabel')
  assert.ok(!row.includes('NextDayLabel'), 'board-row must not render the retired label')
  assert.ok(!row.includes('vp-time-note'), 'board-row must not render the retired label line')
  assert.ok(!css.includes('.vp-time-note'), 'globals.css must not keep the retired label line rule')
  assert.ok(!css.includes('.vp-time-nextday'), 'globals.css must not keep the retired label rule')
  // The list rows themselves never wear the card superscript: board-row
  // renders no sup of its own and does not opt into the one the shared end
  // clock still carries for board cards (pinned separately below), and the
  // old desktop superscript rule stays deleted.
  assert.ok(!row.includes('<sup'), 'board-row must not render a superscript marker')
  assert.ok(!row.includes('supNote'), 'board-row must not opt into the card superscript')
  assert.ok(!css.includes('.vp-time-next {'), 'globals.css must not keep the .vp-time-next rule')
  // The desktop time column is still three fixed lines — start, the (now
  // always empty) middle line, finish — so finishes share one baseline
  // exactly as they did when the label line carried the marker.
  assert.match(css, /\.vp-time\s*\{[^}]*grid-template-rows:\s*var\(--lh\) var\(--nlh\) var\(--lh\)/)
  assert.match(css, /\.vp-time-start\s*\{[^}]*grid-row:\s*1/)
  assert.match(css, /\.vp-time-end\s*\{[^}]*grid-row:\s*3/)
  // The date end-note under the finish is retired (owner call,
  // 2026-12-02): a multi-date event's list row no longer names its end
  // date — not as a label under the finish, not in the mobile row's
  // place line, and not in the spoken labels. The Discover board cards
  // keep the date in their place line: the shared listPlaceLine helper
  // is unchanged and its behaviour stays pinned in the place-line test.
  assert.ok(!row.includes('vp-time-day'), 'board-row must not render the retired end-date label')
  assert.ok(!css.includes('.vp-time-day'), 'globals.css must not keep the retired end-date rule')
  assert.ok(!row.includes('on ${when.endNote}'), 'board-row must not speak the end date in the desktop row aria-label')
  assert.ok(!row.includes('listPlaceLine'), 'board-row must not compose a place line carrying the end date')
  // The marker's dress (P1, owner pick 2026-11-30): 9px bold in the
  // approved muted grey #B9C1BD, held in both themes, floated absolutely
  // over the am/pm (the 9px size is the owner-approved exception to the
  // design check's 12px floor — see scripts/check-design.ts). The v14
  // before-the-digits marker is retired everywhere.
  assert.match(css, /\.vp-clock-plus\s*\{[^}]*font-size:\s*9px/)
  assert.match(css, /\.vp-clock-plus\s*\{[^}]*font-weight:\s*700/)
  assert.match(css, /\.vp-clock-plus\s*\{[^}]*color:\s*#B9C1BD/)
  assert.match(css, /\.vp-clock-plus\s*\{[^}]*position:\s*absolute/)
  // The float's placement numbers are the design: centred on the am/pm
  // (left 50% + the -50% self-shift), box bottom 1px above the am/pm
  // span's box top via the calc against that box (3px above its ink —
  // the measured anchor chain in globals.css), on a positioning context
  // the opt-in class provides — pin them all, so the marker cannot drift.
  assert.match(css, /\.vp-mrow \.vp-clock-ap\.has-plus\s*\{[^}]*position:\s*relative/)
  assert.match(css, /\.vp-clock-plus\s*\{[^}]*left:\s*50%/)
  assert.match(css, /\.vp-clock-plus\s*\{[^}]*transform:\s*translateX\(-50%\)/)
  assert.match(css, /\.vp-clock-plus\s*\{[^}]*bottom:\s*calc\(100% \+ 1px\)/)
  assert.match(css, /\.vp-clock-plus\s*\{[^}]*line-height:\s*1/)
  assert.ok(!css.includes('.vp-clock-pre'), 'globals.css must not keep the retired .vp-clock-pre rule')
  assert.ok(!clock.includes('vp-clock-pre'), 'list-clock must not render the retired pre marker')
  assert.ok(!clock.includes('preNote'), 'list-clock must not keep the retired preNote opt-in')
  // Rendered behaviour: with floatNote the +1 renders inside the am/pm
  // span — it floats above the pm, so in DOM order it follows the end
  // digits; with no opt-in the end clock shows no marker at all (the card
  // superscript case is pinned separately below).
  const overnight = formatBoardRange({ date: '2026-11-24', time: '22:00', endTime: '02:00' })
  const rowEnd = ListClock({ when: overnight, part: 'end', floatNote: true })
  assert.ok(renderedClasses(rowEnd).includes('vp-clock-plus'), 'the list end clock must render the floated marker')
  const text = renderedText(rowEnd)
  assert.ok(text.includes('+1'), 'the list end clock must show the +1')
  assert.ok(text.indexOf('+1') > text.indexOf('2:00'), 'the floated +1 follows the end digits inside the am/pm span')
  const bare = ListClock({ when: overnight, part: 'end' })
  assert.ok(!renderedText(bare).includes('+1'), 'an end clock with no opt-in shows no marker')
  // The spoken range still names the next day even though the visual
  // marker shrank to the tiny +1.
  assert.equal(overnight.endNote, '+1')
  assert.equal(listClockLabel(overnight), '10:00pm to 2:00am, next day')
})

test('the mobile list row carries the M3 timetable axis inside the time column', () => {
  // v15 (owner pick, 2026-11-30): the rail column is deleted — the grid is
  // the 74px time column, the 7.7px gap, the title column, a 3px gap and
  // the actions column. A gradient axis with a tick at each time
  // lives inside the time column; the retired rail's dot, line and ring
  // are gone from both the markup and the stylesheet. (The axis was
  // removed by R-28 in B8 and restored on the owner's decision,
  // 2026-12-03. The actions column was 42px while the row carried one
  // Save, and 80px while the restored pair wore tiles side by side;
  // the owner then stacked the pair as bare glyphs, narrowing the
  // column to the stack's 44px — see below.)
  assert.match(css, /\.vp-mrow\s*\{[^}]*grid-template-columns:\s*74px 7\.7px minmax\(0, 1fr\) 3px 44px/)
  assert.match(row, /vp-mrow-axis/)
  assert.ok(!row.includes('vp-mrow-rail'), 'board-row must not render the retired rail')
  assert.ok(!row.includes('vp-mrow-dot'), 'board-row must not render the retired rail dot')
  assert.ok(!row.includes('vp-mrow-ring'), 'board-row must not render the retired rail ring')
  assert.ok(!css.includes('.vp-mrow-rail'), 'globals.css must not keep the retired rail rule')
  assert.ok(!css.includes('.vp-mrow-dot'), 'globals.css must not keep the retired rail dot rule')
  assert.ok(!css.includes('.vp-mrow-ring'), 'globals.css must not keep the retired rail ring rule')
  assert.match(css, /\.vp-mrow-axis-line\s*\{[^}]*background:\s*linear-gradient\(var\(--vp-brand-orange\), var\(--vp-brand-pink\)\)/)
  assert.match(css, /\.vp-mrow-axis-tick\.is-start\s*\{[^}]*background:\s*var\(--vp-brand-orange\)/)
  assert.match(css, /\.vp-mrow-axis-tick\.is-end\s*\{[^}]*background:\s*var\(--vp-brand-pink\)/)
  // The axis geometry itself, not just its colours: the line's offsets,
  // the ticks' size and placement, and the start-only stub are the
  // load-bearing numbers of the design (ink-centre geometry — see the
  // axis comment in globals.css).
  assert.match(css, /\.vp-mrow-axis-line\s*\{[^}]*left:\s*4px/)
  assert.match(css, /\.vp-mrow-axis-line\s*\{[^}]*top:\s*13px/)
  assert.match(css, /\.vp-mrow-axis-line\s*\{[^}]*bottom:\s*7px/)
  assert.match(css, /\.vp-mrow-axis-line\s*\{[^}]*width:\s*2px/)
  assert.match(css, /\.vp-mrow-axis-tick\s*\{[^}]*width:\s*9px/)
  assert.match(css, /\.vp-mrow-axis-tick\s*\{[^}]*height:\s*2px/)
  assert.match(css, /\.vp-mrow-axis-tick\.is-start\s*\{[^}]*top:\s*12px/)
  assert.match(css, /\.vp-mrow-axis-tick\.is-end\s*\{[^}]*bottom:\s*6px/)
  assert.match(css, /\.vp-mrow\.is-one \.vp-mrow-axis-line\s*\{[^}]*top:\s*5px/)
  assert.match(css, /\.vp-mrow\.is-one \.vp-mrow-axis-line\s*\{[^}]*height:\s*16px/)
  // Two bare glyphs, stacked: Save over Add to Itinerary, both the
  // bare variant — the glyph alone on a true 44px target, no border
  // and no background, the word kept as the accessible name only
  // (owner calls, 2026-12-03: the word came off the Save; the
  // Itinerary glyph B8 cut in R-28 was restored beside the Save in
  // outlined tiles, then the owner put it below the Save and took
  // the tiles off again the same day — the pre-B8 bare glyphs; the
  // bare variants are pinned in their own tests below). The stack
  // stands 88px in the 92px row: the actions cell centres itself on
  // the row's content block (align-self: center, height 88px
  // against the 72px of tracks), the act lays the pair out as a
  // column, and the two 44px hit areas meet exactly at the block's
  // centre — no overlap, no dead band, and no ::after stretch,
  // because the buttons are true 44px targets now. The tile-era
  // opt-out that lifted the global 44px floors for the row's
  // buttons is retired with the tiles: at h-11 w-11 the buttons
  // satisfy both floors natively. The plan glyph stays off the
  // row — Together lives in the peek.
  assert.match(row, /<SaveButton variant="bare" saved=\{saved\}/)
  assert.ok(!row.includes('variant="stack"'), 'board-row must not render the labelled stack Save')
  assert.match(row, /<ItineraryButton bare event=\{ev\}/)
  assert.ok(!row.includes('after:-inset-y-1.5'), 'the stacked buttons are true 44px targets — no ::after hit-area stretch remains')
  assert.match(css, /\.vp-mrow-actions\s*\{[^}]*align-self:\s*center/)
  assert.match(css, /\.vp-mrow-actions\s*\{[^}]*height:\s*88px/)
  assert.match(css, /\.vp-mrow-act\s*\{[^}]*flex-direction:\s*column/)
  assert.ok(!css.includes('.vp-mrow-actions .vp-mrow-act > button'), 'globals.css must not keep the retired tile-era floor opt-out')
  assert.ok(!row.includes('AddToPlanButton'), 'board-row must not render a plan glyph')
  assert.ok(!css.includes('.vp-row-plan'), 'globals.css must not keep the retired row plan dress')
  // The columns the children actually land in.
  assert.match(css, /\.vp-mrow-start\s*\{[^}]*grid-column:\s*1;/)
  assert.match(css, /\.vp-mrow-end\s*\{[^}]*grid-column:\s*1;/)
  assert.match(css, /\.vp-mrow-line1\s*\{[^}]*grid-column:\s*3;/)
  assert.match(css, /\.vp-mrow-venue\s*\{[^}]*grid-column:\s*3;/)
  assert.match(css, /\.vp-mrow-meta\s*\{[^}]*grid-column:\s*3;/)
  assert.match(css, /\.vp-mrow-actions\s*\{[^}]*grid-column:\s*5;/)
})

test('the desktop stack carries the same M3 axis and P1 floated +1 (desktop parity)', () => {
  // Desktop parity (owner directive, 2026-11-30): a key visual design
  // change lands on both form factors. The wide stack's dot, hairline
  // and ring are retired for the same gradient axis and ticks the mobile
  // row wears, and its cross-midnight marker is the same floated P1 +1 —
  // the "+1 DAY" label line is gone (its track stays, empty, so finish
  // baselines do not move). (Axis restored 2026-12-03 after R-28.)
  assert.match(row, /vp-time-axis/)
  assert.match(row, /vp-time-axis-line/)
  assert.match(row, /vp-time-axis-tick is-start/)
  assert.match(row, /vp-time-axis-tick is-end/)
  assert.ok(!row.includes('vp-time-rail'), 'board-row must not render the retired stack rail')
  assert.ok(!row.includes('vp-time-dot'), 'board-row must not render the retired stack dot')
  assert.ok(!row.includes('vp-time-ring'), 'board-row must not render the retired stack ring')
  assert.ok(!css.includes('.vp-time-rail'), 'globals.css must not keep the retired stack rail rule')
  assert.ok(!css.includes('.vp-time-dot'), 'globals.css must not keep the retired stack dot rule')
  assert.ok(!css.includes('.vp-time-ring'), 'globals.css must not keep the retired stack ring rule')
  assert.ok(!css.includes('.vp-time-line'), 'globals.css must not keep the retired stack hairline rule')
  assert.match(css, /\.vp-time-axis-line\s*\{[^}]*background:\s*linear-gradient\(var\(--vp-brand-orange\), var\(--vp-brand-pink\)\)/)
  assert.match(css, /\.vp-time-axis-tick\.is-start\s*\{[^}]*background:\s*var\(--vp-brand-orange\)/)
  assert.match(css, /\.vp-time-axis-tick\.is-end\s*\{[^}]*background:\s*var\(--vp-brand-pink\)/)
  // The axis geometry itself: ink-centre offsets measured on the live
  // desktop row at 1440px (start ink centre 11, finish ink centre 51 in
  // the 60px stack — see the axis comment in globals.css).
  assert.match(css, /\.vp-time-axis-line\s*\{[^}]*left:\s*4px/)
  assert.match(css, /\.vp-time-axis-line\s*\{[^}]*top:\s*11px/)
  assert.match(css, /\.vp-time-axis-line\s*\{[^}]*bottom:\s*9px/)
  assert.match(css, /\.vp-time-axis-line\s*\{[^}]*width:\s*2px/)
  assert.match(css, /\.vp-time-axis-tick\s*\{[^}]*width:\s*9px/)
  assert.match(css, /\.vp-time-axis-tick\s*\{[^}]*height:\s*2px/)
  assert.match(css, /\.vp-time-axis-tick\.is-start\s*\{[^}]*top:\s*10px/)
  assert.match(css, /\.vp-time-axis-tick\.is-end\s*\{[^}]*bottom:\s*8px/)
  assert.match(css, /\.vp-time\.is-one \.vp-time-axis-line\s*\{[^}]*top:\s*3px/)
  assert.match(css, /\.vp-time\.is-one \.vp-time-axis-line\s*\{[^}]*height:\s*16px/)
  // The floated +1: the end clock face opts in exactly when the range
  // crosses midnight, and the marker wears the P1 dress — 9px bold in
  // #B9C1BD (the owner-approved exception to the design check's 12px
  // floor), centred on the am/pm, its box 3px above the am/pm's box top
  // (the desktop anchor chain in globals.css: that box top coincides
  // with the ink top, so the marker's ink lands 2px clear).
  assert.match(row, /floatNote=\{when\.endNote === '\+1'\}/)
  assert.match(row, /className="vp-time-plus"/)
  assert.match(css, /\.vp-time-end i\.has-plus\s*\{[^}]*position:\s*relative/)
  assert.match(css, /\.vp-time-plus\s*\{[^}]*position:\s*absolute/)
  assert.match(css, /\.vp-time-plus\s*\{[^}]*left:\s*50%/)
  assert.match(css, /\.vp-time-plus\s*\{[^}]*transform:\s*translateX\(-50%\)/)
  assert.match(css, /\.vp-time-plus\s*\{[^}]*bottom:\s*calc\(100% \+ 3px\)/)
  assert.match(css, /\.vp-time-plus\s*\{[^}]*font-size:\s*9px/)
  assert.match(css, /\.vp-time-plus\s*\{[^}]*font-weight:\s*700/)
  assert.match(css, /\.vp-time-plus\s*\{[^}]*color:\s*#B9C1BD/)
  assert.match(css, /\.vp-time-plus\s*\{[^}]*line-height:\s*1/)
  // The spoken label still names the next day (pinned in the mobile test).
})

test('the desktop row carries the stacked Save and Itinerary glyphs under an Actions heading', () => {
  // The desktop actions cell carries the same two bare glyphs as the
  // mobile row, stacked the same way (owner, 2026-12-03: the
  // Itinerary glyph restored beside the Save in tiles, then stacked
  // below it and stripped of the tiles the same day; the Plan glyph
  // stays off the row — it lives in the peek). At desktop size the
  // stack is two true 44px targets in a column, so the actions
  // column narrowed from the tile pair's 6rem to the stack's
  // 2.75rem. The heading reads "Actions": the single word that
  // names both glyphs, in the same single-noun family as Time,
  // Event, Venue, Type, Price and Status, right-aligned over the
  // column. ("Save" alone misnamed the column the moment the second
  // glyph landed; pre-B8's "Quick Actions" was the same idea in two
  // words.)
  assert.ok(!row.includes('AddToPlanButton'), 'board-row must not render a plan glyph')
  assert.match(row, /<div className="vp-drow-actions[^"]*flex-col[^"]*" onClick=\{\(e\) => e\.stopPropagation\(\)\}>[\s\S]*?<SaveButton variant="bare"[\s\S]*?<ItineraryButton bare event=\{ev\}/)
  assert.match(row, /6\.5rem_2\.75rem/)
  assert.match(row, /<span className="text-right">Actions<\/span>/)
})

test('the itinerary bare button mirrors the Save glyph and the board card carries the stack', () => {
  // The itinerary bare variant is the Save bare variant's twin: the
  // glyph alone on a true 44px target, no border and no background,
  // the words kept as the accessible name only. Its state signal is
  // the glyph swap the whole site uses — calendar-plus becomes
  // calendar-check — in brand orange. The behaviour is the shared
  // ItineraryButton's (useItinerary + the added/removed notices), not
  // a row-local path.
  const bare = itineraryButton.slice(itineraryButton.indexOf('if (bare)'), itineraryButton.indexOf('if (lineup || compact)'))
  assert.match(bare, /h-11 w-11/)
  assert.ok(!bare.includes('border'), 'the bare variant draws no box around the glyph')
  assert.match(bare, /inIt \? 'text-primary' : 'text-muted-foreground hover:text-foreground'/)
  assert.match(bare, /aria-pressed=\{inIt\}/)
  assert.match(bare, /aria-label=\{iconLabel\}/)
  assert.match(bare, /title=\{iconLabel\}/)
  assert.ok(!bare.includes('{label}'), 'the bare variant renders no visible word')
  assert.match(itineraryButton, /const Icon = inIt \? CalendarCheckIcon : CalendarPlusIcon/)
  assert.match(itineraryButton, /add\(eventToItem\(event\), surface\)/)
  // Board cards carried Save + Itinerary side by side before B8 cut
  // the itinerary glyph (09b385c6 event-list); the card carries both
  // glyphs again, Save first — stacked in the body's right-edge
  // actions column (owner, 2026-12-03), not side by side in the
  // foot. The column spans all three body lines and the body's own
  // height does not move: the grid gains a 44px second column and
  // the foot keeps only the chip and price.
  assert.match(eventList, /<SaveButton variant="bare" saved=\{isSaved\(ev\.id, ev\.seriesKey\)\}/)
  assert.match(eventList, /<ItineraryButton bare event=\{ev\} \/>/)
  assert.match(card, /<span className="vp-board-actions">\{actions\}<\/span>/)
  const foot = card.slice(card.indexOf('vp-board-foot'), card.indexOf('vp-board-actions'))
  assert.ok(!foot.includes('{actions}'), 'the card foot no longer carries the actions')
  assert.match(css, /\.vp-board-body\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) 44px/)
  assert.match(css, /\.vp-board-actions\s*\{[^}]*grid-row:\s*1 \/ span 3/)
  assert.match(css, /\.vp-board-actions\s*\{[^}]*flex-direction:\s*column/)
  // The Local board card wears the same stack: its Save is the bare
  // variant too, and its itinerary button takes the bare path
  // through LocalPlus (the media-overlay compact use is untouched).
  assert.match(localBrowse, /<SaveButton variant="bare" saved=\{saved\}/)
  assert.match(localBrowse, /<LocalPlus ev=\{ev\} bare \/>/)
})

test('the bare Save variant is icon-only: glyph alone, word kept as the accessible name', () => {
  // Owner calls, 2026-12-03: the word came off the row Save — in the
  // saved state it truncated to "Sa…" inside the row's 42px actions
  // column — and the outlined tile the icon-only Save then wore came
  // off again the same day. The bare variant is the pre-B8 dress:
  // the bookmark alone on a true 44px target, no border and no
  // background, muted at rest and brand orange with a filled glyph
  // once saved, so the state stays unmistakable from the glyph
  // alone. The caller's words survive as the accessible name and
  // tooltip only.
  assert.match(saveButton, /variant\?: 'icon' \| 'stack' \| 'bare'/)
  const bare = saveButton.slice(saveButton.indexOf("variant === 'bare'"), saveButton.indexOf("variant === 'stack'"))
  assert.ok(!bare.includes('EventActionButton'), 'the bare variant must not render the labelled stack button')
  assert.ok(!bare.includes('<span'), 'the bare variant renders no visible word')
  assert.match(bare, /aria-pressed=\{saved\}/)
  assert.match(bare, /aria-label=\{name\}/)
  assert.match(bare, /title=\{name\}/)
  assert.match(bare, /h-11 w-11/)
  assert.ok(!bare.includes('border'), 'the bare variant draws no box around the glyph')
  assert.match(bare, /saved \? 'text-primary' : 'text-muted-foreground hover:text-foreground'/)
  assert.match(bare, /saved && 'fill-current'/)
  // The labelled stack survives for the action rows that still wear
  // it — the peek's pinned footer and the local detail page, where
  // Save sits beside three matching labelled actions. A different
  // control from the row Save; not icon-only.
  assert.match(saveButton, /variant === 'stack'/)
})

test('a finish is spoken with to, and the place line stays one field', () => {
  const when = formatBoardRange({ date: '2026-11-24', time: '10:00', endTime: '10:40' })
  const label = listClockLabel(when)
  // One unit per clock (audit v4 H2): the spoken label used to print
  // "10:00 am to 10:40 am" — the spaced second formatter the audit
  // found on Local's browse surfaces.
  assert.equal(label, '10:00am to 10:40am')
  assert.equal(/until/i.test(label), false)
  assert.equal(listPlaceLine('The Hall · Newtown', null), 'The Hall · Newtown')
  assert.equal(listPlaceLine('The Hall · Newtown', '+1'), 'The Hall · Newtown')
  assert.equal(listPlaceLine('The Hall · Newtown', '2 Nov'), 'The Hall · Newtown · 2 Nov')
  // A multi-date finish is spoken as clocks only (owner call,
  // 2026-12-02): the range still carries its date end-note as data,
  // but the list row's spoken label must not name it.
  const multiDay = formatBoardRange({ date: '2026-12-03', time: '08:00', endDate: '2026-12-05', endTime: '17:00' })
  assert.equal(multiDay.endNote, '5 Dec')
  assert.equal(listClockLabel(multiDay), '8:00am to 5:00pm')
})

/** Class names in a rendered element tree, without a DOM. */
function renderedClasses(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    node.forEach((child) => renderedClasses(child, out))
    return out
  }
  const el = node as { props?: { className?: unknown; children?: unknown } }
  if (typeof el.props?.className === 'string') out.push(el.props.className)
  renderedClasses(el.props?.children, out)
  return out
}

/** Text in a rendered element tree, without a DOM. */
function renderedText(node: unknown): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(renderedText).join('')
  const el = node as { props?: { children?: unknown } }
  return renderedText(el.props?.children)
}

test('board cards keep the little +1 superscript on a next-day finish', () => {
  // The card is the only opt-in to the shared end clock's superscript;
  // list rows never pass it (also pinned in the list-row test above).
  assert.match(card, /<ListClock when=\{when\} part="end" supNote \/>/)
  assert.match(clock, /supNote/)
  assert.match(clock, /<sup className="vp-clock-note">\+1<\/sup>/)
  // Rendered behaviour: the sup appears on the card's end clock for an
  // overnight range, and nowhere else — not on a list row's end clock,
  // and not on a card whose finish is the same day.
  const overnight = formatBoardRange({ date: '2026-11-24', time: '22:00', endTime: '02:00' })
  const cardEnd = ListClock({ when: overnight, part: 'end', supNote: true })
  assert.ok(renderedClasses(cardEnd).includes('vp-clock-note'), 'the card end clock must render the sup')
  assert.ok(renderedText(cardEnd).includes('+1'), 'the card end clock must show the +1')
  const rowEnd = ListClock({ when: overnight, part: 'end' })
  assert.ok(!renderedClasses(rowEnd).includes('vp-clock-note'), 'the list end clock must not render the sup')
  assert.ok(!renderedText(rowEnd).includes('+1'), 'the list end clock must not show the +1')
  const sameDay = formatBoardRange({ date: '2026-11-24', time: '22:00', endTime: '23:30' })
  const cardSameDay = ListClock({ when: sameDay, part: 'end', supNote: true })
  assert.ok(!renderedClasses(cardSameDay).includes('vp-clock-note'), 'a same-day finish wears no sup, even on a card')
  // The restored CSS: the sup hangs off the am/pm in brand pink, and its
  // positioning context is scoped to the opt-in so list clocks stay
  // unpositioned.
  assert.match(css, /\.vp-clock-note\s*\{[^}]*position:\s*absolute/)
  assert.match(css, /\.vp-clock-note\s*\{[^}]*left:\s*100%/)
  assert.match(css, /\.vp-clock-note\s*\{[^}]*color:\s*var\(--vp-brand-pink\)/)
  assert.match(css, /\.vp-clock-ap\.is-note\s*\{[^}]*position:\s*relative/)
})

test('on a board card the +1 superscript is pulled back inside the card edge', () => {
  // The sup hangs at left: 100% of the am/pm (pinned above). Inside a board
  // card that overhang crosses the body's 12px right padding and the card
  // border clips the tail of the 1 (live check after #341), so a
  // card-scoped rule pulls the sup 6px back inside. The base rule is
  // untouched: list rows never render the sup, and every non-card clock
  // stays exactly as it was.
  assert.match(css, /\.vp-board-card \.vp-clock-note\s*\{[^}]*margin-left:\s*-5px/)
})

test('list row times read as one tight unit: no gap between the minutes and the am/pm', () => {
  // Owner decision (2026-11-30): "10:00am", not "10:00  am". On a list row
  // the meridiem column is content-sized with no column gap, so the digits
  // and the am/pm sit adjacent and the unit as a whole stays flush right
  // in the 74px column. The wide stack's meridiem likewise carries no
  // left margin. Board cards keep their fixed column (pinned above).
  assert.match(css, /\.vp-mrow \.vp-clock\s*\{[^}]*width:\s*74px/)
  assert.match(css, /\.vp-mrow \.vp-clock\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\) auto/)
  assert.match(css, /\.vp-mrow \.vp-clock\s*\{[^}]*column-gap:\s*0;/)
  assert.match(css, /\.vp-mrow \.vp-clock-ap\s*\{[^}]*width:\s*auto/)
  assert.match(css, /\.vp-time i\s*\{[^}]*margin-left:\s*0;/)
})

test('the plan picker flips upward when the bottom of the screen is close', () => {
  // The picker used to open downward unconditionally and ran off the
  // viewport edge from a bottom row, leaving its create form unreachable.
  // It now measures the room on both sides of the trigger and hangs the
  // panel above it when below does not fit but above does, capping the
  // height at the room in the chosen direction (reserving the bottom
  // nav's body padding) and containing overscroll so an internally
  // scrolling panel never chains into a page scroll that dismisses it.
  const plan = readFileSync(new URL('../components/add-to-plan.tsx', import.meta.url), 'utf8')
  assert.match(plan, /bottom-12/)
  assert.match(plan, /top-12/)
  assert.match(plan, /natural > availBelow && availAbove > availBelow/)
  assert.match(plan, /paddingBottom/)
  assert.match(plan, /48 - wr\.height/)
  assert.match(plan, /Math\.max\(0, Math\.floor\(room\)\)/)
  assert.match(plan, /overflowY === 'clip'/)
  assert.match(plan, /vp-header-bar, header/)
  assert.match(plan, /maxHeight: capH/)
  assert.match(plan, /overscrollBehavior: 'contain'/)
})
