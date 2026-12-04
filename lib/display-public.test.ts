import assert from 'node:assert/strict'
import test from 'node:test'
import { displayPriceValue, displayTitle, parentCategory, runsUntilLabel } from './display-public'

test('display titles drop shouty caps, emoji and a trailing date', () => {
  assert.equal(displayTitle('🎸 LIVE AT THE METRO — 12 Nov'), 'Live At The Metro')
  assert.equal(displayTitle('Jazz at the Basement'), 'Jazz at the Basement')
  assert.equal(displayTitle('Friday Jazz | Sydney Events Guide'), 'Friday Jazz')
  assert.equal(displayTitle('Bond shoot [Model pending]'), 'Bond shoot')
})

test('an unknown price points at the source, and a multi-day run names its last day', () => {
  assert.equal(displayPriceValue('Price TBA', 'unknown'), 'Price at source')
  assert.equal(displayPriceValue('Free', 'free'), 'Free')
  assert.equal(runsUntilLabel('2026-11-17', '2026-11-20'), 'Runs until 20 Nov')
  assert.equal(runsUntilLabel('2026-11-17', '2026-11-17'), null)
})

test('raw feed categories land on a parent', () => {
  assert.equal(parentCategory('Music'), 'Music')
  assert.equal(parentCategory('Stand-up comedy night'), 'Arts & Culture')
  assert.equal(parentCategory('Misc'), 'Community')
})

test('display titles strip leading source artefacts (C3)', () => {
  assert.equal(displayTitle('//BJWC Art Gallery - Collective le Mexico'), 'BJWC Art Gallery - Collective le Mexico')
  assert.equal(displayTitle('|| LIVE AT THE METRO'), 'Live At The Metro')
  assert.equal(displayTitle('| - Jazz Night at the Basement'), 'Jazz Night at the Basement')
  assert.equal(displayTitle('//GRAN FIESTA DE M\u00c9XICO'), 'Gran Fiesta De M\u00e9xico')
  assert.equal(displayTitle('///'), '')
  assert.equal(displayTitle('//'), '')
})

test('display titles keep legitimate leading punctuation, accents and internal punctuation (C3)', () => {
  assert.equal(displayTitle('\u00a1Fiesta! Noche de M\u00fasica'), '\u00a1Fiesta! Noche de M\u00fasica')
  assert.equal(displayTitle('"A Starry Night" \u2014 The Exhibition'), '"A Starry Night" \u2014 The Exhibition')
  assert.equal(displayTitle('Rock \u2019n\u2019 Roll: Live!'), 'Rock \u2019n\u2019 Roll: Live!')
  assert.equal(displayTitle('Caf\u00e9 del Mar \u2014 Sunset Sessions'), 'Caf\u00e9 del Mar \u2014 Sunset Sessions')
  assert.equal(displayTitle('(Free) Community Yoga'), '(Free) Community Yoga')
})

test('display titles strip artefacts a removed source tag was hiding, and keep # and * names (C3 red fixes)', () => {
  assert.equal(displayTitle('[model pending] //BJWC Art Show'), 'BJWC Art Show')
  assert.equal(displayTitle('//[model unconfirmed] Jazz Night'), 'Jazz Night')
  assert.equal(displayTitle('#1 Hits of the 90s'), '#1 Hits of the 90s')
  assert.equal(displayTitle('*NSYNC Tribute Night'), '*NSYNC Tribute Night')
})

test('display titles collapse an internal " // " artefact and normalise bracketed all-caps openers (N2)', () => {
  assert.equal(displayTitle('[UNHINGED] Fridays @ Side Bar // Free Entry Anytime'), 'Unhinged Fridays @ Side Bar \u2014 Free Entry Anytime')
  assert.equal(displayTitle('Live // Loud: Friday Sessions'), 'Live \u2014 Loud: Friday Sessions')
  assert.equal(displayTitle('[HIP HOP] Block Party'), 'Hip Hop Block Party')
})

test('display titles keep bracketed acronym brands verbatim, and still normalise longer tags (N2/F4)', () => {
  // A single spaceless token of ≤4 letters/digits is a brand/acronym tag:
  // title-casing it mangles a real name, so it ships exactly as printed.
  assert.equal(displayTitle('[KEXP] Sessions Live'), '[KEXP] Sessions Live')
  assert.equal(displayTitle('[BBC] Proms in the Park'), '[BBC] Proms in the Park')
  assert.equal(displayTitle('[NASA] Space Talk Night'), '[NASA] Space Talk Night')
  assert.equal(displayTitle('[R&B] Slow Jams Night'), '[R&B] Slow Jams Night')
  assert.equal(displayTitle('[DJ] Snakehips Set'), '[DJ] Snakehips Set')
  // The guard measures letter/digit count, not raw length: "AC/DC" is
  // 4 letters whose slash makes 5 characters, and it must still
  // survive verbatim rather than title-casing to "Ac/Dc" (R2-F2).
  assert.equal(displayTitle('[AC/DC] Tribute Night'), '[AC/DC] Tribute Night')
  // Longer tags and spaced phrases are still source shout, normalised.
  assert.equal(displayTitle('[UNHINGED] Fridays @ Side Bar'), 'Unhinged Fridays @ Side Bar')
  assert.equal(displayTitle('[HIP HOP] Block Party'), 'Hip Hop Block Party')
  assert.equal(displayTitle('[SOLD OUT] Encore Screening'), 'Sold Out Encore Screening')
})

test('display titles keep legitimate slashes and brackets (N2 guard)', () => {
  assert.equal(displayTitle('AC//DC Tribute Night'), 'AC//DC Tribute Night')
  assert.equal(displayTitle('[Live] Jazz at the Basement'), '[Live] Jazz at the Basement')
  assert.equal(displayTitle('[18+] Late Night Comedy'), '[18+] Late Night Comedy')
  assert.equal(displayTitle('Gin / Tonic Pairing Night'), 'Gin / Tonic Pairing Night')
})
