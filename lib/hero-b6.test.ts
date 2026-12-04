import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

// B6 (hero & first impression) pins. The build target is the owner-approved
// Discover after-images: compact hero, wedge subhead, honest placeholder,
// no instruction manual, chips on a strict single row, one hero join CTA.
// B13 (audit v3 H11) supersedes the B6/P10 mini-list pick: the desktop
// second column is deleted and the H1/search column takes the full width.
// B26 (audit v3 H1, Option A — owner approved 2026-12-04) supersedes the
// B6 chips-row and hero-join-CTA pins: both are removed from the hero.

const home = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')
const heroCard = readFileSync(new URL('../components/hero-card.tsx', import.meta.url), 'utf8')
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

test('the hero carries no join pill (B26/H1 Option A removed it)', () => {
  // B26 (audit v3 H1, Option A — owner approved 2026-12-04) supersedes
  // the B6 pin: the signed-out "Save your first event — free" pill is
  // deleted from the hero — it duplicated the header's "Join free",
  // which stays in the site header (not this file). The hero must not
  // carry its own join CTA again.
  assert.doesNotMatch(home, /COPY\.heroJoinCta/)
  assert.doesNotMatch(home, /href="\/signup"/)
  assert.doesNotMatch(home, /href="\/join"/)
})

test('the hero vibe chips row is gone (B26/H1 Option A)', () => {
  // B26 supersedes the B6 single-row pin: the chips row itself is
  // removed from the hero (it duplicated the Browse categories).
  assert.doesNotMatch(home, /vp-chip-row/)
})

test('the hero is compact and single-column, headline on the N1 type token', () => {
  assert.match(home, /density="compact"/)
  // H11: no second column — the mini-list panel and its HeroCard plumbing
  // are gone, so the H1/search column takes the full hero width.
  assert.doesNotMatch(home, /HeroTonight/)
  assert.doesNotMatch(heroCard, /aside/)
  assert.match(heroCard, /vp-hero-card--compact/)
  assert.match(globals, /\.vp-hero-card--compact \{\s*min-height: 0;/)
  // N1 (audit v3) supersedes the B6 fluid size: the compact hero H1 lands
  // on the --h1 token (32px) at every width — the old clamp computed a
  // fractional 22.4px at phone widths and 39.2px at desktop widths.
  assert.match(globals, /\.vp-hero-card--compact \.vp-hero-title \{[^}]*font-size: var\(--h1\);/)
})

test('default-density HeroCard keeps the original structure (Local, Saved, Itinerary, Together)', () => {
  // The restructure is gated on compact density alone: without it, the
  // card renders the original h1 with its 18ch cap and the original
  // accent placements — the shared consumers cannot drift.
  assert.match(heroCard, /const restructured = compact/)
  assert.match(heroCard, /vp-hero-title max-w-\[18ch\]/)
  assert.match(heroCard, /h-\[150px\] lg:hidden/)
  // The compact accent placements exist behind the gate.
  assert.match(heroCard, /h-\[72px\] w-auto shrink-0 lg:hidden/)
  assert.match(heroCard, /h-\[148px\] w-auto/)
})

test('the Tonight mini-list is deleted and the rails exclude only personal and spotlight ids (H11)', () => {
  // The panel duplicated the Tonight rail directly beneath the hero with
  // titles truncated to ~9 characters; it is gone, component and all.
  assert.equal(existsSync(new URL('../components/hero-tonight.tsx', import.meta.url)), false)
  assert.doesNotMatch(home, /heroIds/)
  assert.doesNotMatch(home, /heroPanel/)
  // R-57 (B8) chain, minus the hero: the personal layer and Spotlight
  // still report their shown ids and the rails below exclude them.
  assert.match(home, /excludeIds=\{\[\.\.\.personalIds, \.\.\.spotlightIds\]\}/)
  // Exclusions backfill rather than killing a thin rail.
  assert.match(rails, /railWithExclusions/)
})
