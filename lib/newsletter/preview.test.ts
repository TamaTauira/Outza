import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { firstGoodPreviewOption, goodPreview, hasPlaceholderSyntax, previewEchoesSubject, subjectPassesHardRules, wrongCityMention } from './preview'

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
  // The picked option's SUBJECT clears the placeholder and wrong-city rules
  // too, not just goodSubject: a poisoned subject cannot ride a clean preview.
  assert.match(src, /!hasPlaceholderSyntax\(x\.subject\)/)
  assert.match(src, /!wrongCityMention\(x\.subject, ctx\.city\)/)
})

test('a city name split by punctuation or spacing still matches (token-splitting evasion)', () => {
  // Hyphen-split and space-split spellings normalise away from the whole
  // phrase, but the space-squashed form still spells the city.
  assert.equal(wrongCityMention('Mel-bourne is calling with gigs all week', 'Sydney'), 'Melbourne')
  assert.equal(goodPreview('Mel-bourne is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(wrongCityMention('Mel Bourne is calling with gigs all week', 'Sydney'), 'Melbourne')
  assert.equal(goodPreview('Mel Bourne is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
  // A Cyrillic look-alike letter (е = U+0435) folds to the Latin letter.
  assert.equal(wrongCityMention('Mеlbourne is calling with gigs all week', 'Sydney'), 'Melbourne')
  assert.equal(goodPreview('Mеlbourne is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
})

test("another city's alternate/Indigenous name from the lib/cities match vocabulary is rejected", () => {
  // The alias set comes from CityDef.match in lib/cities: naarm (Melbourne),
  // meanjin (Brisbane), boorloo + fremantle (Perth), tarntanya (Adelaide),
  // nipaluna (Hobart), garramilla (Darwin).
  assert.equal(wrongCityMention('Naarm is calling with gigs all week', 'Sydney'), 'Melbourne')
  assert.equal(goodPreview('Naarm is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(wrongCityMention('Meanjin is calling with gigs all week', 'Sydney'), 'Brisbane')
  assert.equal(goodPreview('Meanjin is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(wrongCityMention('Boorloo is calling with gigs all week', 'Sydney'), 'Perth')
  assert.equal(goodPreview('Boorloo is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(wrongCityMention('Fremantle is calling with gigs all week', 'Sydney'), 'Perth')
  assert.equal(wrongCityMention('Tarntanya is calling with gigs all week', 'Sydney'), 'Adelaide')
  assert.equal(wrongCityMention('Nipaluna is calling with gigs all week', 'Sydney'), 'Hobart')
  assert.equal(wrongCityMention('Garramilla is calling with gigs all week', 'Sydney'), 'Darwin')
})

test("the digest's own city by alternate name passes", () => {
  assert.equal(wrongCityMention('Handpicked gigs and markets around Naarm this week', 'Melbourne'), null)
  assert.equal(goodPreview('Handpicked gigs and markets around Naarm this week', { subject: SUBJECT, city: 'Melbourne' }), true)
  assert.equal(goodPreview('Handpicked gigs and markets around Boorloo this week', { subject: SUBJECT, city: 'Perth' }), true)
  assert.equal(goodPreview('Handpicked gigs and markets around Meanjin this week', { subject: SUBJECT, city: 'Brisbane' }), true)
})

test('full-width braces are placeholder syntax', () => {
  // ｛city｝ with U+FF5B / U+FF5D folds to {city} under NFKC.
  assert.equal(hasPlaceholderSyntax('Gigs around ｛city｝ this week'), true)
  assert.equal(goodPreview('Gigs around ｛city｝ this week', { subject: SUBJECT, city: 'Sydney' }), false)
})

test('non-brace placeholder spellings of a template key are rejected', () => {
  assert.equal(hasPlaceholderSyntax('Gigs around [city] this week'), true)
  assert.equal(goodPreview('Gigs around [city] this week', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(hasPlaceholderSyntax('Gigs around %city% this week'), true)
  assert.equal(goodPreview('Gigs around %city% this week', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(hasPlaceholderSyntax('Gigs around <city> this week'), true)
  assert.equal(goodPreview('Gigs around <city> this week', { subject: SUBJECT, city: 'Sydney' }), false)
  // The other fallback-pool template key is covered too.
  assert.equal(hasPlaceholderSyntax('[title] leads the charge'), true)
  assert.equal(goodPreview('[title] leads the charge', { subject: SUBJECT, city: 'Sydney' }), false)
  // N-2: the same spellings of OTHER plausible template keys are rejected
  // too — the fields of an event/listing/digest template, not just the two
  // keys the fallback pool fills in.
  assert.equal(hasPlaceholderSyntax('Live from [venue] this Friday'), true)
  assert.equal(goodPreview('Live from [venue] this Friday', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(hasPlaceholderSyntax('Your %event% picks are in'), true)
  assert.equal(goodPreview('Your %event% picks are in', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(hasPlaceholderSyntax('Happening on <date> near you'), true)
  assert.equal(goodPreview('Happening on <date> near you', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(hasPlaceholderSyntax('Gigs around [suburb] this week'), true)
  assert.equal(hasPlaceholderSyntax('Dear %name%, your week in gigs'), true)
  assert.equal(hasPlaceholderSyntax('Meet you at <location> tonight'), true)
  // The keys of the fact object copy.ts feeds the model are covered too.
  assert.equal(hasPlaceholderSyntax('Happening [when] near you'), true)
  assert.equal(hasPlaceholderSyntax('Your %tags% picks are in'), true)
  assert.equal(hasPlaceholderSyntax('A [recurring] favourite returns'), true)
  // Plural spellings of the keys are placeholders too.
  assert.equal(hasPlaceholderSyntax('Live from [venues] this Friday'), true)
  assert.equal(hasPlaceholderSyntax('Your %events% this week'), true)
  assert.equal(hasPlaceholderSyntax('Happening on <dates> near you'), true)
  assert.equal(hasPlaceholderSyntax('Gigs across [categories] this week'), true)
  // Dotted / underscored / hyphenated key paths are placeholders too.
  assert.equal(hasPlaceholderSyntax('Now showing: [event.title]'), true)
  assert.equal(hasPlaceholderSyntax('Now showing: %event.date%'), true)
  assert.equal(hasPlaceholderSyntax('Now showing: <venue.name>'), true)
  assert.equal(hasPlaceholderSyntax('Dear [first_name], your week in gigs'), true)
  assert.equal(hasPlaceholderSyntax('Live from [venue-name] this Friday'), true)
  // Mechanical completions: the plurals of every listed singular, and the
  // hyphenated/underscored spellings of the closed-compound keys.
  assert.equal(hasPlaceholderSyntax('Gigs around [neighbourhoods] this week'), true)
  assert.equal(hasPlaceholderSyntax('Gigs around [neighborhoods] this week'), true)
  assert.equal(hasPlaceholderSyntax('Your %urls% are in'), true)
  assert.equal(hasPlaceholderSyntax('Rows [ids] and counting'), true)
  assert.equal(hasPlaceholderSyntax('Dear [first_names], your week in gigs'), true)
  assert.equal(hasPlaceholderSyntax('Dear [first-name], your week in gigs'), true)
  assert.equal(hasPlaceholderSyntax('The [line-up] just dropped'), true)
  assert.equal(hasPlaceholderSyntax('The [line_up] just dropped'), true)
  // A compound whose second segment is not a template key is not a placeholder.
  assert.equal(hasPlaceholderSyntax('Your [city-guide] to the weekend'), false)
  // Brackets around an ordinary word are not a placeholder.
  assert.equal(hasPlaceholderSyntax('Gigs [live] and markets around Sydney this week'), false)
})

test("Sydney's region fragment 'NSW Coast' alone names Sydney in another city's digest", () => {
  assert.equal(wrongCityMention('The NSW Coast is calling this week', 'Melbourne'), 'Sydney')
  assert.equal(goodPreview('The NSW Coast is calling this week', { subject: SUBJECT, city: 'Melbourne' }), false)
  // In Sydney's own digest the fragment is fine.
  assert.equal(goodPreview('The NSW Coast is calling this week', { subject: SUBJECT, city: 'Sydney' }), true)
})

test('a poisoned subject is rejected at the pick level even with a clean preview', () => {
  const poisoned = { style: 'playful', subject: '{city} loves Melbourne this week', preview: 'A clean second hook for the week ahead' }
  assert.equal(subjectPassesHardRules(poisoned.subject, 'Sydney'), false)
  assert.equal(firstGoodPreviewOption([poisoned], 'Sydney'), null)
  const good = { style: 'playful', subject: 'Clean subject line here', preview: 'A clean second hook for the week ahead' }
  assert.equal(firstGoodPreviewOption([poisoned, good], 'Sydney'), good)
  // A subject naming the digest's own city is fine.
  assert.equal(subjectPassesHardRules('Sydney nights are calling you out', 'Sydney'), true)
})

test('longer words that merely contain a city name still pass', () => {
  // Perthville (a NSW town) and Darwinism are not the catalogue cities.
  assert.equal(wrongCityMention('A day trip to Perthville for a gig', 'Sydney'), null)
  assert.equal(goodPreview('A day trip to Perthville for a gig', { subject: SUBJECT, city: 'Sydney' }), true)
  assert.equal(wrongCityMention('Darwinism on display at the gallery', 'Sydney'), null)
  assert.equal(goodPreview('Darwinism on display at the gallery', { subject: SUBJECT, city: 'Sydney' }), true)
})

test('a city name with diacritics still matches (diacritic evasion)', () => {
  // norm() strips diacritics (NFD + combining-mark removal) before matching,
  // so an accented spelling of another city normalises to the plain name.
  assert.equal(wrongCityMention('Mélbourne is calling with gigs all week', 'Sydney'), 'Melbourne')
  assert.equal(goodPreview('Mélbourne is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
  assert.equal(wrongCityMention('Melbourné is calling with gigs all week', 'Sydney'), 'Melbourne')
  assert.equal(goodPreview('Melbourné is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
  // Diacritics and a Cyrillic look-alike in the same spelling are both folded.
  assert.equal(wrongCityMention('Mеlbourné is calling with gigs all week', 'Sydney'), 'Melbourne')
  // The digest's own city spelled with a diacritic is still its own city.
  assert.equal(goodPreview('Handpicked gigs around Mélbourne this week', { subject: SUBJECT, city: 'Melbourne' }), true)
})

test('Greek upsilon and Armenian look-alikes fold to Latin (fold-map gaps)', () => {
  // υ = U+03C5 (Greek upsilon) folds to u.
  assert.equal(wrongCityMention('Melboυrne is calling with gigs all week', 'Sydney'), 'Melbourne')
  assert.equal(goodPreview('Melboυrne is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
  // օ = U+0585 (Armenian oh) folds to o.
  assert.equal(wrongCityMention('Melbօurne is calling with gigs all week', 'Sydney'), 'Melbourne')
  assert.equal(goodPreview('Melbօurne is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
  // ս = U+057D (Armenian seh) folds to u.
  assert.equal(wrongCityMention('Melboսrne is calling with gigs all week', 'Sydney'), 'Melbourne')
  assert.equal(goodPreview('Melboսrne is calling with gigs all week', { subject: SUBJECT, city: 'Sydney' }), false)
})

test('legitimate accented copy is not broken by diacritic stripping', () => {
  // Diacritic stripping is internal to matching only: accented everyday words
  // name no catalogue city, pass clean, and the shipped string is the
  // original — goodPreview only ever returns a boolean, never a normalised
  // copy of the preview.
  const accented = 'Café nights, naïve pop and crème brûlée worth leaving the house for'
  assert.equal(wrongCityMention(accented, 'Sydney'), null)
  assert.equal(goodPreview(accented, { subject: SUBJECT, city: 'Sydney' }), true)
  assert.equal(previewEchoesSubject(accented, SUBJECT), false)
})
