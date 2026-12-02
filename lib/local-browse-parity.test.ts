import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const browse = readFileSync(new URL('../app/local/local-browse.tsx', import.meta.url), 'utf8')
const client = readFileSync(new URL('../app/local/local-client.tsx', import.meta.url), 'utf8')
const menu = readFileSync(new URL('../components/filter-menu.tsx', import.meta.url), 'utf8')
const route = readFileSync(new URL('../app/api/local/route.ts', import.meta.url), 'utf8')

// The Discover↔Local parity rule (owner directive, 2026-12-03): Local's
// browse controls are the same shared components as Discover's, never a
// page-specific fork. These pins hold the three gaps the owner found —
// the missing Filters panel, the single-select type rail, and the
// narrowed view selector — closed.

test('Local renders the shared Filters segment bar and a panel built from the shared primitives', () => {
  assert.match(browse, /SegmentBar label="Filters"/)
  assert.match(browse, /Reset Filters/)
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

test('the view toggle is the browse header direct child, so its track stretches like Discover', () => {
  const start = browse.indexOf('<BrowseHeader')
  const end = browse.indexOf('</BrowseHeader>')
  assert.ok(start >= 0 && end > start)
  const header = browse.slice(start, end)
  assert.match(header, /<ViewToggle/)
  // The wrapper that stranded the track at content width (with a header
  // Reset beside it) is gone; the reset lives in the filter rail now.
  assert.ok(!header.includes('<button'), 'the browse header must not carry its own Reset button again')
  assert.ok(!header.includes('flex items-center gap-2'), 'the toggle must not be wrapped beside another control again')
})

test('the feed unions a comma-joined category pick and honours the toggle and range params', () => {
  assert.match(route, /split\(','\)/)
  assert.match(route, /filterFeed\(night, \{ sections, suburb, isFree, isLGBTI \}\)/)
  assert.match(route, /searchParams\.get\('free'\)/)
  assert.match(route, /searchParams\.get\('lgbti'\)/)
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
