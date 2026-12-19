import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const browse = readFileSync(new URL('../app/local/local-browse.tsx', import.meta.url), 'utf8')
const client = readFileSync(new URL('../app/local/local-client.tsx', import.meta.url), 'utf8')
const menu = readFileSync(new URL('../components/filter-menu.tsx', import.meta.url), 'utf8')
const home = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')
const bar = readFileSync(new URL('../components/filter-bar.tsx', import.meta.url), 'utf8')
const route = readFileSync(new URL('../app/api/local/route.ts', import.meta.url), 'utf8')

// The Discover↔Local parity rule (owner directive, 2026-12-03): Local's
// browse controls are the same shared components as Discover's, never a
// page-specific fork. These pins hold the three gaps the owner found —
// the missing Filters panel, the single-select type rail, and the
// narrowed view selector — closed.

test('Local renders the shared sticky browse row and a panel built from the shared primitives', () => {
  // Audit v3 H2: one sticky row — [Search] [Filters with badge]
  // [Board/List/Map icon toggle] — shared with Discover via FilterBar.
  assert.match(browse, /filtersControl=\{\(/)
  assert.match(browse, /viewControl=\{\(/)
  assert.match(bar, /sticky top-\[var\(--vp-header-offset\)\]/)
  // The search field must stay inside its pill at phone width: the
  // shared SearchBar wraps and floors its input at 144px, which
  // spilled the input over the rail in the rig (B07 fix round) — the
  // row pins the form to one line and lets the input shrink.
  assert.ok(bar.includes('flex-nowrap'), 'the sticky row search form must not wrap')
  assert.ok(bar.includes('[&_input]:min-w-0'), 'the sticky row search input must be allowed below its 144px floor')
  assert.ok(bar.includes('max-[380px]:h-11'), 'the sticky row search must keep the 44px control height under 380px')
  assert.ok(!bar.includes('dates:'), 'the FilterBar must not carry a Day/Night/Weekend segmented bar again')
  assert.ok(!browse.includes('SegmentBar'), 'the Filters/Reset segment bar must not come back')
  assert.ok(!home.includes('SegmentBar'), 'Discover must not carry the Filters/Reset segment bar either')
  // Reset is the panel footer's text button, only when state ≠ default.
  assert.match(menu, /PanelResetFooter/)
  assert.match(browse, /showReset=\{!isDefaultLocal\}/)
  assert.match(home, /showReset=\{!isDefaultBrowse\}/)
  assert.ok(!browse.includes('Reset Filters'), 'the always-on Reset Filters segment must not come back')
  assert.ok(!home.includes('Reset Filters'), 'Discover must not carry the always-on Reset Filters segment either')
  assert.match(browse, /<LocalFilterMenuPanel/)
  assert.match(menu, /export function LocalFilterMenuPanel/)
  assert.match(menu, /export function ToggleRow/)
  // The panel carries the board's facet set, adapted to Local's data:
  // When presets + range, the two toggles, types, and the Area facet.
  for (const label of ['This Weekend', 'This Week', 'This Month', 'Date range', 'Free only', 'LGBTIQ+ events', 'All Areas']) {
    assert.ok(menu.includes(label), `the Local panel must offer ${label}`)
  }
})

test('Local type picks toggle a multi-select set instead of replacing a single pick', () => {
  assert.match(browse, /categories\.includes\(key\) \? categories\.filter\(\(k\) => k !== key\) : \[\.\.\.categories, key\]/)
  assert.match(browse, /active=\{categories\.includes\(tile\.key\)\}/)
  assert.match(browse, /active=\{!categories\.length\}/)
  assert.ok(!browse.includes('setCategory('), 'the single-select type setter must not come back')
  assert.ok(!client.includes('const [category, setCategory]'), 'the client must not hold a single category again')
})

test('the view toggle lives in the shared sticky row on both surfaces, not in the browse header', () => {
  for (const [name, source] of [['Local', browse], ['Discover', home]] as const) {
    const start = source.indexOf('<BrowseHeader')
    const end = source.indexOf('/>', start)
    assert.ok(start >= 0 && end > start, `${name} must render the shared BrowseHeader`)
    const header = source.slice(start, end)
    assert.ok(!header.includes('ViewToggle'), `${name}'s browse header must not carry the view toggle again — it lives in the sticky row (audit v3 H2)`)
    assert.ok(!header.includes('<button'), `${name}'s browse header must not carry its own buttons`)
    assert.match(source, /iconOnly/, `${name}'s sticky-row toggle is the icon toggle`)
  }
})

test('Local always lands on List and never touches a stored view (audit v3 N5)', () => {
  assert.match(browse, /useState<'board' | 'map' | 'list'>\('list'\)/)
  assert.ok(!browse.includes('vp-results-view'), 'Local must not read or write any stored view key')
  assert.ok(!browse.includes('lineupView'), 'Local must not restore a remembered view')
  // Discover keeps remembering its own view under its own key.
  assert.match(home, /sessionStorage\.getItem\('vp-results-view'\)/)
  assert.match(home, /sessionStorage\.setItem\('vp-results-view', next\)/)
})

test('both panels carry the one When model as their first row (audit v3 H2)', () => {
  for (const [name, source] of [['Local', browse], ['Discover', home]] as const) {
    for (const label of ['Day', 'Night', 'Weekend']) {
      assert.ok(source.includes(`label: '${label}'`), `${name}'s panel lead must offer ${label}`)
    }
    assert.ok(source.includes('Pick a date'), `${name}'s panel lead must carry the Pick a date trigger`)
    assert.ok(source.includes('panelChipClass'), `${name}'s Pick a date trigger uses the shared panel chip class`)
  }
  // The panel's duplicate time-of-day set is deleted from the lead
  // path: the lead row replaces it, and This Weekend is not repeated
  // as a preset chip beside the lead Weekend.
  assert.match(menu, /lead \? \(/)
  assert.match(menu, /p\.key !== 'weekend'/)
  assert.match(menu, /preset\.key !== 'weekend'/)
})

test('the feed unions a comma-joined category pick and honours the toggle and range params', () => {
  assert.match(route, /split\(','\)/)
  assert.match(route, /filterFeed\(night, \{ sections, suburb, isFree, isLGBTI \}\)/)
  assert.match(route, /query\.free === '1' \|\| query\.free === 'true'/)
  assert.match(route, /query\.lgbti === '1' \|\| query\.lgbti === 'true'/)
  assert.match(route, /explicitRange/)
  assert.match(route, /suburbs/)
})

test('every facet survives in the URL, so back navigation restores the whole selection', () => {
  for (const param of ['suburb', 'free', 'lgbti', 'from', 'to']) {
    assert.ok(client.includes(`sp.set('${param}'`), `writeLocal must persist ${param}`)
  }
  assert.match(client, /category: keys\.join\(','\)/)
})

test('the date range ends persist independently, so editing one end never wipes the other', () => {
  // The board carries dateFrom/dateTo independently; a paired gate here
  // destroyed a set range the moment one end was edited (red review F1).
  assert.match(client, /if \(fromValue\) sp\.set\('from', fromValue\)/)
  assert.match(client, /if \(toValue\) sp\.set\('to', toValue\)/)
  assert.ok(!client.includes("if (fromValue && toValue)"), 'the range ends must not be gated as a pair in writeLocal')
})

test('the empty-state widen buttons clear an active range as well as the type pick', () => {
  // Otherwise an explicit range keeps overriding the widened window and
  // the button is a dead end (red review F2).
  const widen = browse.match(/setCategories\(\[\]\); onRange\('', ''\); setWhen\('30'\)/g) ?? []
  assert.equal(widen.length, 3)
})

test('the Area choices are cleared on a city switch, and a reversed range is swapped valid', () => {
  // The cached suburb list belongs to one city (red re-review N1), and
  // a From after To must not reach the URL as a range the route rejects
  // while the label claims it (N2).
  assert.match(client, /useEffect\(\(\) => \{ setSuburbs\(\[\]\) \}, \[city\]\)/)
  assert.match(client, /from > to \? \[to, from\] : \[from, to\]/)
})

test('the preset toggle-off, badge rule and URL normalisation stay pinned', () => {
  assert.match(client, /when === w && !dateFrom && !dateTo \? 'weekend' : w/)
  assert.match(browse, /rangeActive \|\| when !== 'weekend' \? 'when' : ''/)
  assert.match(client, /parseCategories\(paramCategory\)\.join\(','\)/)
  assert.match(client, /params\.get\('free'\) === 'true'/)
})

test('an explicit range is never widened by search-parsed date bounds', () => {
  assert.match(route, /explicitRange \? null : parsed \? localDateBounds/)
  // The Area choices come from the merged window feed, before search or
  // facets narrow it, and are deduped case-insensitively.
  assert.match(route, /suburbByLower/)
  assert.match(route, /for \(const item of merged\)/)
})

// ---------------------------------------------------------------------------
// Ruthless Audit v4, B05 (H2 + N3 + N8 + N10): the browse stack's text
// layer carries ONE time format, the Filters badge counts selections,
// the count line keeps its separator space, and board cards wear the
// two-line title + holding-image fallback. These pins hold all four
// on BOTH browse pages, per the Discover↔Local parity rule.

const listClock = readFileSync(new URL('../components/list-clock.tsx', import.meta.url), 'utf8')
const boardRow = readFileSync(new URL('../components/board-row.tsx', import.meta.url), 'utf8')
const eventList = readFileSync(new URL('../components/event-list.tsx', import.meta.url), 'utf8')
const globals = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8')
const cardPhotoSrc = readFileSync(new URL('../lib/card-photo.ts', import.meta.url), 'utf8')

test('v4 H2: the spoken/aria clock labels join hm and ampm as one unit, never spaced', () => {
  assert.ok(!listClock.includes('${when.hm} ${when.ampm}'), 'listClockLabel must not re-join the clock parts with a space')
  assert.match(listClock, /const start = `\$\{when\.hm\}\$\{when\.ampm\}`/, 'the spoken label composes the start as one unit')
  assert.ok(!boardRow.includes('` ${when.ampm}`'), 'the desktop stack aria-label must not space the meridiem')
  assert.ok(!boardRow.includes('${when.hm} ${when.ampm}'), 'the desktop stack aria-label must not re-join the clock parts with a space')
  // The browse panels' "Updated" line goes through the shared house
  // formatter on both pages, not a toLocaleString clock.
  assert.ok(!browse.includes("hour: 'numeric', minute: '2-digit'"), 'Local freshLine must not format its clock with toLocaleString')
  assert.ok(!home.includes("hour: 'numeric', minute: '2-digit'"), 'Discover freshLine must not format its clock with toLocaleString')
  assert.match(browse, /fmtTime\(`\$\{String\(updatedDate\.getHours\(\)\)/, 'Local freshLine formats its clock via fmtTime (the shared helper)')
  assert.match(home, /formatTime\(`\$\{String\(refreshDate\.getHours\(\)\)/, 'Discover freshLine formats its clock via formatTime (the shared helper)')
})

test('v4 H2: the board card clock hugs its meridiem like the list rows do', () => {
  assert.match(globals, /\.vp-board-card \.vp-clock \{ grid-template-columns: minmax\(0, 1fr\) auto; column-gap: 0; \}/, 'the board clock meridiem column is content-sized with no gap')
  assert.match(globals, /\.vp-board-card \.vp-clock-ap \{ width: auto; \}/, 'the board clock meridiem span is content-sized')
})

test('v4 N3: the Filters badge counts selections, not groups, on both pages', () => {
  assert.match(browse, /const activeFilterCount = categories\.length \+/, 'Local badge starts from the number of picked types')
  assert.match(home, /picked\.length \+\s+selectedTags\.length/, 'Discover badge counts picked categories plus picked styles')
  assert.ok(!browse.includes("categories.length ? 'types' : ''"), 'the group-counting badge must not come back on Local')
  assert.ok(!home.includes("picked.length ? 'types' : ''"), 'the group-counting badge must not come back on Discover')
})

test('v4 N8: the count-line separator spans carry their leading space in the text', () => {
  assert.match(eventList, /\{' · '\}\{untimedShown\.length\} all-day/, 'the all-day extra reads " · N all-day" in the text layer')
  assert.ok(!eventList.includes('<span>· {untimedShown.length} all-day</span>'), 'the spaceless separator span must not come back')
})

test('v4 N10: board cards clamp titles to two lines at the one uniform card height', () => {
  const boardCard = readFileSync(new URL('../components/listing-board-card.tsx', import.meta.url), 'utf8')
  assert.match(boardCard, /className="vp-board-title line-clamp-2 /, 'the board title wears the shared card line-clamp-2 utility (the rail card P10/R-19 treatment)')
  assert.match(globals, /grid-template-rows: 40px 20px 44px;/, 'the board body title track is two lines tall')
  assert.match(globals, /\.vp-board-body\s*\{[^}]*max-height:\s*134px/, 'the board body keeps one uniform height at 134px')
  assert.ok(!globals.includes('-webkit-line-clamp: 2'), 'globals keeps its ban on a hand-rolled two-line clamp (the retired list-row rule) — the clamp lives on the element')
})

test('v4 N10: the board photo gate rejects the known stock sources, so cards fall back to holding art', () => {
  for (const token of ['picsum', 'placehold', 'via', 'source', 'unsplash', 'placeholders']) {
    assert.ok(cardPhotoSrc.toLowerCase().includes(token), `cardPhoto must reject the ${token} stock source`)
  }
  assert.match(cardPhotoSrc, /STOCK_SOURCE\.test\(url\)/, 'the stock-source test gates the card photo')
})
