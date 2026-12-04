import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

test('R-19: the shared rail card clamps titles to two lines and prints suburb-only meta', () => {
  const card = read('../components/rail-card.tsx')
  assert.match(card, /line-clamp-2 text-sm font-semibold/, 'two-line title clamp on the shared card')
  assert.ok(!card.includes('<p className="truncate text-sm font-semibold">'), 'the one-line mid-word truncation is gone')
  assert.match(card, /displaySuburb\(ev\.suburb, ev\.venueAddress, ev\.city, ev\.venueName\) \|\| ev\.venueName/, 'guarded suburb first, venue name only as fallback (v4 H3 fix round 2)')
  assert.ok(!card.includes('{time} · {ev.venueName}'), 'the meta line no longer prints the venue by default')
})

test('R-19: board cards and guide cards print suburb-only location', () => {
  const list = read('../components/event-list.tsx')
  assert.match(list, /displaySuburb\(ev\.suburb, ev\.venueAddress, ev\.city, ev\.venueName\) \|\| tidyVenueName\(ev\.venueName, ev\.venueAddress, ev\.city\)/)
  const card = read('../components/event-card.tsx')
  assert.ok(!card.includes('formatVenueLine'), 'the guide card no longer composes a venue line')
  assert.match(card, /suburb \|\| tidyVenueName\(event\.venueName, event\.venueAddress, event\.city\)/)
})

test('R-49: real save counts flow from real aggregates, gated by the proof floor', () => {
  const eventsRoute = read('../app/api/events/route.ts')
  assert.match(eventsRoute, /prisma\.savedEvent\.groupBy/, 'one aggregate query for the page, never per-card queries')
  assert.match(eventsRoute, /saveCount: savesById\.get\(e\.id\) \?\? 0/)
  const featuredRoute = read('../app/api/featured/route.ts')
  assert.match(featuredRoute, /rest\.saveCount = saves/, 'the featured feed publishes the saves it already aggregates')
  const format = read('../lib/format.ts')
  assert.match(format, /SAVE_PROOF_MIN = 5/, 'the proof floor is 5 saves')
  const card = read('../components/rail-card.tsx')
  assert.match(card, /ev\.saveCount >= SAVE_PROOF_MIN/)
  assert.match(card, /\{ev\.saveCount\} saves/)
})

test('R-57: home rails claim in page order and never repeat an event', () => {
  const home = read('../components/home-client.tsx')
  assert.match(home, /<FeaturedTurnstile city=\{city\} excludeIds=\{personalIds\} onShown=\{setSpotlightIds\} \/>/)
  // B13 (audit v3 H11): the hero mini-list is deleted, so its id claim
  // leaves the chain — the rails now exclude only personal + spotlight.
  assert.match(home, /excludeIds=\{\[\.\.\.personalIds, \.\.\.spotlightIds\]\}/)
  const rails = read('../components/home-rails.tsx')
  assert.match(rails, /weekendExcluded = new Set\(\[\.\.\.excluded, \.\.\.tonight\.map\(\(e\) => e\.id\)\]\)/, 'the weekend rail excludes whatever tonight claimed')
  const turnstile = read('../components/featured-turnstile.tsx')
  assert.match(turnstile, /items\.filter\(\(it\) => !excluded\.has\(it\.id\)\)/, 'the spotlight rail honours the personal rail\u2019s claims')
})

test('R-67: Local times use the shared house format — "6:30am", no space', () => {
  const local = read('../lib/local-shared.ts')
  assert.match(local, /export const fmtTime = \(t: string\) => formatTime\(t\)/, 'fmtTime delegates to the one house formatter')
  assert.ok(!local.includes("} ${h < 12 ? 'am' : 'pm'}"), 'the spaced Local format is gone')
})

test('R-55: one selected treatment across pills, chips and segmented controls', () => {
  for (const path of ['../components/ui/segmented-control.tsx', '../components/filter-chips.tsx', '../components/ui/chip.tsx', '../components/filter-bar.tsx']) {
    const src = read(path)
    assert.ok(src.includes('bg-primary'), `${path} carries the brand selected treatment`)
    assert.ok(!src.includes('bg-foreground font-semibold text-background') && !src.includes('bg-foreground text-background'), `${path} no longer selects with the foreground fill`)
  }
  // Audit v3 H7: ViewToggle no longer carries its own treatment — it is
  // an adapter over the one SegmentedControl, which carries bg-primary.
  const toggle = read('../components/view-toggle.tsx')
  assert.ok(toggle.includes('SegmentedControl'), 'the view toggle renders through the one segmented control')
  assert.ok(!toggle.includes('bg-foreground font-semibold text-background') && !toggle.includes('bg-foreground text-background'), 'the view toggle no longer selects with the foreground fill')
})

test('R-18: page heroes no longer wear gradient text', () => {
  const hero = read('../components/page-hero.tsx')
  assert.ok(!hero.includes('text-brand-gradient'), 'the gradient is rationed to the logo and the primary CTA')
})
