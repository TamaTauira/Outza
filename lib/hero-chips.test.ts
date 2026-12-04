import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// E2E-31: the hero "Date night" quick chip used to write date state as a
// side effect of picking categories — it reset the chosen day to today,
// pinned the evening time window and cleared the custom date range. A
// shopper who had picked "This weekend" and tapped the chip landed back
// on Tonight with four category chips lit and no way to tell the date had
// moved. The chip is a category shortcut like its siblings (Live music,
// Family): it may set its category bundle and nothing else. These pins
// hold that line in components/home-client.tsx.
//
// B26 (audit v3 H1, Option A — owner approved 2026-12-04) supersedes the
// E2E-31 pins above: the whole hero vibe chips row (Free · Live music ·
// Date night · Family) is removed from the home hero — the chips
// duplicated the Browse categories — so the E2E-31 hazard is gone with
// the chips themselves. The pins below now hold the removal: no hero
// chip entries and no chip row may come back into home-client.tsx.

const source = readFileSync(new URL('../components/home-client.tsx', import.meta.url), 'utf8')

test('the hero vibe chips are removed (B26/H1 Option A)', () => {
  assert.ok(!source.includes("{ label: 'Date night'"), 'the Date night hero chip must not return (B26 removed the hero chips row)')
  assert.ok(!source.includes("{ label: 'Live music'"), 'the Live music hero chip must not return (B26 removed the hero chips row)')
  assert.ok(!source.includes("{ label: 'Family'"), 'the Family hero chip must not return (B26 removed the hero chips row)')
  assert.ok(!source.includes('vp-chip-row'), 'the hero chips row markup must not return (B26 removed it)')
})
