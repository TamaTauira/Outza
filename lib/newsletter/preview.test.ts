import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { firstGoodPreviewOption, goodPreview, hasPlaceholderSyntax, previewEchoesSubject, wrongCityMention } from './preview'

/**
 * F-20 / A-8 (Phase 1 security report §3/§4): the digest's AI-written preview
 * line is generated from ingested third-party event data and was only checked
 * for banned claims and sponsored titles. These tests pin the hardened rules
 * in ./preview — placeholder syntax, subject echo and wrong-city mentions are
 * rejected, and rejection leaves the caller (copy.ts issueCopy) to fill the
 * style from the hand-written fallback pool instead of sending the bad line.
 */

const SUBJECT = 'Big riffs, small bar, zero regrets'

test('placeholder syntax in the preview is rejected', () => {
  assert.equal(hasPlaceholderSyntax('Gigs around {city} this week'), true)
  assert.equal(goodPreview('Gigs and markets around {city} this week', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(goodPreview('{title} leads the charge', { subject: SUBJECT, city: 'Sydney' }), false)
  // A stray brace from a half-finished placeholder is malformed too.
  assert.equal(goodPreview('A half-finished {city thought', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(hasPlaceholderSyntax('Gigs and markets around Sydney this week'), false)
})

test('a preview that echoes the subject line is rejected', () => {
  // Exact echo, differing only in case and punctuation.
  assert.equal(previewEchoesSubject('big riffs, SMALL bar — zero regrets!', SUBJECT), true)
  assert.equal(goodPreview('Big riffs, small bar, zero regrets!', { subject: SUBJECT, city: 'Sydney' }), false)
  // The subject repeated inside a longer preview.
  assert.equal(goodPreview('Big riffs, small bar, zero regrets, plus more inside', { subject: SUBJECT, city: 'Sydney' }), false)
  // A chunk of the subject standing alone as the preview.
  assert.equal(goodPreview('Small bar, zero regrets', { subject: SUBJECT, city: 'Sydney' }), false)
  // The same words reordered still echo.
  assert.equal(goodPreview('Zero regrets, small bar, big riffs tonight', { subject: SUBJECT, city: 'Sydney' }), false)
  // A complementary second hook does not.
  assert.equal(previewEchoesSubject('Gigs, markets and gems worth leaving the house for', SUBJECT), false)
})

test('a preview naming a different catalogue city is rejected', () => {
  assert.equal(wrongCityMention('Melbourne is calling with gigs all week', 'Sydney'), 'Melbourne')
  assert.equal(goodPreview('Melbourne is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
  // Another city's public label names that city too.
  assert.equal(wrongCityMention('Sydney & the NSW Coast has better plot lines', 'Melbourne'), 'Sydney')
  assert.equal(goodPreview('Sydney & the NSW Coast has better plot lines', { subject: SUBJECT, city: 'Melbourne' }), false)
  // Multi-word catalogue names match as a phrase.
  assert.equal(wrongCityMention('The Gold Coast is calling this weekend', 'Brisbane'), 'Gold Coast')
  assert.equal(goodPreview('The Gold Coast is calling this weekend', { subject: SUBJECT, city: 'Brisbane' }), false)
})

test("the digest's own city, by name or public label, passes", () => {
  assert.equal(wrongCityMention('Handpicked gigs and markets around Sydney this week', 'Sydney'), null)
  assert.equal(goodPreview('Handpicked gigs and markets around Sydney this week', { subject: SUBJECT, city: 'Sydney' }), true)
  assert.equal(goodPreview('Your picks around Sydney & the NSW Coast are ready', { subject: 'Plot twist: you are going out', city: 'Sydney' }), true)
  // The digest city may itself arrive as its public label.
  assert.equal(goodPreview('Handpicked gigs and markets around Sydney this week', { subject: SUBJECT, city: 'Sydney & the NSW Coast' }), true)
  assert.equal(goodPreview('Sun, surf and gigs on the Gold Coast', { subject: SUBJECT, city: 'Gold Coast' }), true)
  // Non-catalogue places in the digest's own region are not wrong cities:
  // Newcastle rides the Sydney board and is not a catalogue city.
  assert.equal(goodPreview('A day trip up to Newcastle for a gig', { subject: SUBJECT, city: 'Sydney' }), true)
})

test('a clean preview line passes, and an empty one is tolerated as before', () => {
  assert.equal(goodPreview('Gigs, markets and gems worth leaving the house for', { subject: SUBJECT, city: 'Sydney' }), true)
  assert.equal(goodPreview('', { subject: SUBJECT, city: 'Sydney' }), true)
})

test('rejection falls back: the bad option is skipped, never picked, and nothing throws', () => {
  const bad = { style: 'playful', subject: 'A perfectly fine subject line', preview: 'Gigs around {city} this week' }
  const good = { style: 'playful', subject: 'Clean subject line here', preview: 'A clean second hook for the week ahead' }
  assert.equal(firstGoodPreviewOption([bad, good], 'Sydney'), good)
  // With only bad options the pick is null — copy.ts fills that style from
  // the fallback pool (asserted in the wiring test below) rather than
  // sending the bad line or throwing.
  const echo = { style: 'curious', subject: SUBJECT, preview: 'Big riffs, small bar, zero regrets!' }
  const wrongCity = { style: 'curious', subject: 'A perfectly fine subject line', preview: 'Melbourne is calling with gigs all week' }
  assert.equal(firstGoodPreviewOption([echo, wrongCity], 'Sydney'), null)
})

test("the caller's existing checks still gate the pick alongside the new rules", () => {
  // copy.ts passes its banned-word and sponsored-title checks as alsoOk;
  // an option failing them is skipped even when its preview is otherwise clean.
  const banned = { subject: 'A perfectly fine subject line', preview: 'Sold out vibes and gigs galore' }
  const good = { subject: 'Clean subject line here', preview: 'A clean second hook for the week ahead' }
  const noBannedClaims = (o: { preview?: unknown }) => !/sold out/i.test(String(o.preview ?? ''))
  assert.equal(firstGoodPreviewOption([banned, good], 'Sydney', noBannedClaims), good)
  assert.equal(firstGoodPreviewOption([banned], 'Sydney', noBannedClaims), null)
})

test('copy.ts wires the hardened validator into the AI subject pick, with the fallback pool behind it', () => {
  const src = readFileSync(new URL('./copy.ts', import.meta.url), 'utf8')
  // The AI option pick goes through the hardened preview validator…
  assert.match(src, /firstGoodPreviewOption\(options\.filter/)
  // …with the pre-existing banned-word and sponsored-title preview checks intact…
  assert.match(src, /!BANNED\.test\(String\(x\.preview \?\? ''\)\)/)
  assert.match(src, /sponsoredTitles\.some\(\(t\) => String\(x\.preview \?\? ''\)\.includes\(t\)\)/)
  // …and a style with no usable option is filled from the safe fallback pool.
  assert.match(src, /fallbackSubject\(st, ctx\.city/)
})
