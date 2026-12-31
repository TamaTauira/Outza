import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const board = read('../components/saved-board.tsx')
const segmented = read('../components/ui/segmented-control.tsx')
const toggle = read('../components/view-toggle.tsx')

// Audit v3 H6 — Saved correctness and density, pinned at the source:
// past saves leave Coming up for a collapsed Past saves section, NEXT UP
// is the earliest save whose start is still ahead, and the default view
// is the compact shared list row with Board as the opt-in.

test('H6: Saved partitions past from upcoming and counts only the upcoming as Coming up', () => {
  assert.match(board, /partitionSaved\(sorted, now\)/, 'the board partitions its saves by end time')
  assert.match(board, /label: 'Coming up', count: upcoming\.length/, 'the Coming up count is the upcoming count, never the total')
  assert.match(board, /label: 'All saved', count: saved\.length/, 'All saved keeps the honest total')
  assert.match(board, /nextUpSave\(upcoming\.filter\(\(ev\) => !ev\.unlisted\), now\)/, 'NEXT UP is picked from the upcoming saves only (tombstones excluded, audit v5 H1)')
})

test('H6: past saves render in a section that starts collapsed', () => {
  assert.match(board, /useState\(false\)/, 'the past section state starts closed')
  assert.match(board, /aria-expanded=\{pastOpen\}/, 'the past section header is a disclosure button')
  assert.match(board, />Past saves</, 'the section is named Past saves')
  assert.ok(board.includes('pastOpen &&'), 'past saves render only when the section is opened')
})

test('H6: the default view is the shared list row; Board is the opt-in visual mode', () => {
  assert.match(board, /useState<ResultsView>\('list'\)/, 'list is the default view')
  assert.match(board, /from '@\/components\/board-row'/, 'the list renders the shared Discover list row')
  assert.match(board, /<SavedRows/, 'upcoming saves render as rows by default')
  assert.match(board, /<SavedCard/, 'the image cards survive as the Board mode')
  assert.match(board, /key: 'board', text: 'Board'/, 'Board is offered in the view toggle')
})

test('H6: the chip rail snaps and fades instead of clipping a chip mid-word', () => {
  assert.match(board, /snap-x/, 'the rail scroll-snaps')
  assert.match(board, /snap-start/, 'chips snap to their start edge')
  assert.match(board, /mask-image:linear-gradient\(to_right/, 'the rail edge fades where it overflows')
})

// Audit v3 H7 — one segmented control, one selected treatment: the
// Discover variant (flat-orange segment, near-black label) everywhere,
// and the white-pill variant deleted so it cannot regress.

test('H7: Saved uses the shared toggle with no white-pill override', () => {
  assert.match(board, /<ViewToggle/, 'Saved renders the shared view toggle')
  assert.ok(!board.includes('bg-white/90'), 'the white-pill track override is gone from Saved')
  assert.ok(!board.includes('SegmentedControl'), 'Saved does not mount its own segmented variant')
})

test('H7: there is one segmented control and ViewToggle renders through it', () => {
  assert.match(segmented, /bg-primary text-on-primary/, 'the one selected treatment is flat orange with near-black ink')
  assert.match(segmented, /bg-muted/, 'the one track is the muted Discover track')
  assert.ok(!segmented.includes('bg-white'), 'no white track exists in the segmented control')
  assert.match(toggle, /<SegmentedControl/, 'ViewToggle delegates to the one component')
  assert.ok(!toggle.includes('bg-primary'), 'ViewToggle carries no treatment of its own any more')
  assert.ok(!toggle.includes('bg-white'), 'no white track exists in the view toggle')
})

// Audit v4 H1 / N4 / N11 — the Saved corrections, pinned at the source:
// the board reads the full save list (past saves reach the partition),
// the server list no longer strips past saves before they can reach
// it, the hero subhead fits its one line whole, and the chip rail's
// fade is wide enough to read as scrollable overflow in the one row.

test('V4 H1: the board partitions the full save list, and the saved API returns past saves', () => {
  assert.match(board, /const saved = allSaved/, 'the board partitions every save the account holds, past included')
  assert.match(board, /isSavedEvent\(saved, id, seriesKey\)/, 'a past save still reads as saved in its grouping')
  const route = read('../app/api/me/saved/route.ts')
  assert.equal((route.match(/isPastEvent\(ev\)/g) ?? []).length, 1, 'isPastEvent only gates the reminder toggle, not the list')
  assert.match(route, /where: \{ userId \}/, 'the saved API returns every save the account holds')
  const hook = read('../lib/saved.ts')
  assert.match(hook, /allSaved/, 'the hook exposes the unfiltered list alongside the filtered one')
})

test('V4 N4: the Saved hero subhead fits its slim one line whole', () => {
  const hero = read('../components/page-hero.tsx')
  assert.match(hero, /lede: 'Your little collection of good times\.',/, 'the subhead is the short line that fits 390px')
  assert.ok(!hero.includes('All the things you'), 'the truncating second sentence is gone')
})

test('V4 N11: the one-row chip rail fade is widened so a clipped chip reads as scrollable', () => {
  assert.match(board, /mask-image:linear-gradient\(to_right/, 'the rail fade is a mask gradient at the window edge')
  assert.match(board, /lg:\[mask-image:none\]/, 'the fade still lifts where rail and toggle fit side by side')
})

// Audit v5 H1 / N6 — a save whose listing is no longer public renders
// as a tombstone in its grouping instead of vanishing, and the chip
// rail's fade completes in clear space before the view toggle.

test('V5 H1: the saved API returns a tombstone for a listing that is no longer public', () => {
  const route = read('../app/api/me/saved/route.ts')
  assert.match(route, /tombstoneOf/, 'the route builds a tombstone for a hidden listing')
  assert.match(route, /savedRowTombstoned\(r\.event\)\) return \[tombstoneOf\(r\.event\)\]/, 'a non-public listing leaves a tombstone in its save\u2019s place')
  assert.match(route, /unlisted: true/, 'the tombstone is flagged unlisted for the client')
})

test('V5 H1: the board renders tombstones in list and board views, never as NEXT UP', () => {
  assert.match(board, /<TombstoneRow/, 'list rows render the tombstone row')
  assert.match(board, /<TombstoneCard/, 'board cards render the tombstone card')
  assert.ok(board.includes('This event is no longer listed'), 'the tombstone says plainly that the event is no longer listed')
  assert.match(board, /nextUpSave\(upcoming\.filter\(\(ev\) => !ev\.unlisted\), now\)/, 'a tombstone is never the NEXT UP hero')
})

test('V5 H1: tombstones stay out of the filtered saved list other surfaces read', () => {
  const hook = read('../lib/saved.ts')
  assert.match(hook, /unlisted\?: boolean/, 'the SavedEvent type carries the tombstone flag')
  assert.match(hook, /!isPastEvent\(s\) && !s\.unlisted/, 'the filtered list excludes tombstones in both sync paths')
})

test('V5 N6: the chip fade completes in clear space before the view toggle', () => {
  assert.match(board, /black_calc\(100%-4rem\),transparent_calc\(100%-1\.5rem\)/, 'the fade runs from 4rem out and completes 1.5rem before the rail edge')
  assert.ok(!board.includes('black_calc(100%-3.5rem),transparent)'), 'the old fade-to-the-edge mask is gone')
})
