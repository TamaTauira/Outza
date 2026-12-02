import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// B6 (hero & first impression) pins. The build target is the owner-approved
// Discover after-images: compact hero, wedge subhead, honest placeholder,
// no instruction manual, chips on a strict single row, one hero join CTA,
// and a live Tonight mini-list as the desktop second column.

const home = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')
const heroCard = readFileSync(new URL('../components/hero-card.tsx', import.meta.url), 'utf8')
const tonight = readFileSync(new URL('../components/hero-tonight.tsx', import.meta.url), 'utf8')
const rails = readFileSync(new URL('../components/home-rails.tsx', import.meta.url), 'utf8')
const globals = readFileSync(new URL('../app/globals.css', import.meta.url), 'utf8')

test('the hero search placeholder reads as a suggestion, not a typed query', () => {
  assert.match(home, /placeholder="Try ‘jazz Friday’"/)
  assert.doesNotMatch(home, /placeholder="Jazz Friday"/)
})

test('the instruction paragraph under the hero search is gone', () => {
  assert.doesNotMatch(home, /Describe a vibe/)
  assert.doesNotMatch(home, /plan my Saturday/)
})

test('the hero carries one join CTA for signed-out visitors, at the real join route', () => {
  assert.match(home, /authStatus === 'unauthenticated'/)
  assert.match(home, /COPY\.heroJoinCta/)
  // The join route is /signup (the B2 header pill's target); /join is a 404.
  assert.match(home, /href="\/signup"/)
  assert.doesNotMatch(home, /href="\/join"/)
})

test('hero chips sit on one strict row at phone widths (no orphan wrap)', () => {
  assert.match(home, /vp-chip-row relative mt-3 flex flex-nowrap/)
  assert.doesNotMatch(home, /vp-chip-row relative mt-3 flex flex-wrap/)
})

test('the hero is compact and two-column, headline a true ~30% smaller', () => {
  assert.match(home, /density="compact"/)
  assert.match(home, /aside=\{<HeroTonight/)
  assert.match(heroCard, /vp-hero-card--compact/)
  assert.match(globals, /\.vp-hero-card--compact \{\s*min-height: 0;/)
  // 2rem/5vw/3.5rem -> 1.4rem/3.5vw/2.45rem is 0.7x at floor, slope and cap.
  assert.match(globals, /\.vp-hero-card--compact \.vp-hero-title \{\s*font-size: clamp\(1\.4rem, 3\.5vw, 2\.45rem\);/)
})

test('default-density HeroCard keeps the original structure (Local, Saved, Itinerary, Together)', () => {
  // The restructure is gated: without compact density and without an
  // aside, the card renders the original h1 with its 18ch cap and the
  // original accent placements — the shared consumers cannot drift.
  assert.match(heroCard, /const restructured = compact \|\| !!aside/)
  assert.match(heroCard, /vp-hero-title max-w-\[18ch\]/)
  assert.match(heroCard, /h-\[150px\] lg:hidden/)
  // The compact accent placements exist behind the gate.
  assert.match(heroCard, /h-\[72px\] w-auto shrink-0 lg:hidden/)
  assert.match(heroCard, /h-\[148px\] w-auto/)
})

test('the Tonight mini-list is organic, live and reports its ids for rail dedupe', () => {
  assert.match(tonight, /data-hero-tonight/)
  assert.match(tonight, /orderedWindow/)
  assert.match(tonight, /onShown/)
  assert.doesNotMatch(tonight, /\/api\/featured/)
  // R-57 (B8) extended the chain: Spotlight also reports its shown ids, and
  // the rails below exclude them too. The hero ids stay in the chain.
  assert.match(home, /excludeIds=\{\[\.\.\.personalIds, \.\.\.heroIds, \.\.\.spotlightIds\]\}/)
  // Exclusions backfill rather than killing a thin rail.
  assert.match(rails, /railWithExclusions/)
  assert.match(home, /asideCollapsed=\{!heroPanel\}/)
})
