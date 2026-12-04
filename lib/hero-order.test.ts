import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Owner ruling (2026-12-04 — standing): the home hero stays at the
// TOP of the home page, for signed-in members too, because it explains
// what the website does. This reverses P6's Option A ordering (PR
// #593), which mounted the personal layer above the hero for members.
// Owner ruling (2026-12-04 — standing): Spotlight sits directly
// after the hero (signed out) and directly after the personal layer
// (signed in). Spotlight is a paid promoter placement — the Featured
// row, rung 2 of 3 — and its visibility is the product being sold, so
// it never sits below the board. This reverses the audit v2 C6
// reorder and P6's below-the-board member placement.
// These pins hold the restored order in home-client's source: the
// hero renders first, the personal layer mounts once, below it, the
// Spotlight follows, and the organic rails come after. Source pins,
// the same style as lib/first-run-strip.test.ts.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the hero renders above the personal layer, which leads the rails', () => {
  const home = read('../components/home-client.tsx')
  const heroAt = home.indexOf('<HeroCard')
  const personalAt = home.indexOf('<PersonalHome')
  const stripAt = home.indexOf('<FirstRunStrip />')
  const railsAt = home.indexOf('<HomeRails')
  assert.ok(heroAt >= 0, 'the hero card renders on the home')
  assert.ok(personalAt > heroAt, 'the personal layer mounts below the hero, never above it')
  assert.ok(stripAt >= 0 && stripAt < personalAt, 'the first-run strip keeps its place directly under the hero, ahead of the personal layer')
  assert.ok(personalAt < railsAt, 'the personal layer still leads the organic rails')
})

test('the personal layer mounts exactly once', () => {
  const home = read('../components/home-client.tsx')
  assert.equal(home.split('<PersonalHome').length - 1, 1, 'exactly one PersonalHome mount — no duplicate personal layer')
  assert.equal(home.split('<HeroCard').length - 1, 1, 'exactly one hero mount')
})

test('the personal mount keeps its board-only guard and P6 wiring', () => {
  const home = read('../components/home-client.tsx')
  assert.ok(
    home.includes("{view === 'board' && cityResolved && userId && (\n          <PersonalHome"),
    'the mount stays gated to the board view, a resolved city and a signed-in member',
  )
  assert.ok(home.includes('onShown={setPersonalIds}'), 'the exclusions wiring is untouched')
  assert.ok(home.includes('onRail={setPersonalRail}'), 'the rail report wiring is untouched')
  assert.ok(home.includes('hideFallback={saved.length === 0}'), 'the fallback stand-down is untouched')
})

test('the Spotlight stands after the hero/personal layer and before the organic rails', () => {
  const home = read('../components/home-client.tsx')
  const personalAt = home.indexOf('<PersonalHome')
  const railsAt = home.indexOf('<HomeRails')
  const boardAt = home.indexOf('<BrowsePanel')
  const firstSpotlightAt = home.indexOf('<FeaturedTurnstile')
  const lastSpotlightAt = home.lastIndexOf('<FeaturedTurnstile')
  assert.equal(home.split('<FeaturedTurnstile').length - 1, 2, 'exactly two Spotlight mounts — one per audience gate, never two for one audience')
  assert.ok(firstSpotlightAt > personalAt, 'the Spotlight mounts after the personal layer, never above the hero or inside it')
  assert.ok(lastSpotlightAt < railsAt, 'the Spotlight stands before the organic rails (Tonight, This Weekend)')
  assert.ok(lastSpotlightAt < boardAt, 'no Spotlight mount sits below the board')
  assert.ok(home.includes("{view === 'board' && cityResolved && !userId && <FeaturedTurnstile city={city} excludeIds={personalIds} onShown={setSpotlightIds} />}"), 'the signed-out Spotlight mount keeps its full gate, guards and claiming wiring')
  assert.ok(home.includes("{view === 'board' && cityResolved && userId && <FeaturedTurnstile city={city} excludeIds={personalIds} onShown={setSpotlightIds} />}"), 'the signed-in Spotlight mount keeps its full gate, guards and claiming wiring')
})
