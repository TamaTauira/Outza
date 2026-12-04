import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// The footer used to carry a listing-sources line under the Acknowledgement
// of Country: "Listings come from public event pages and from organisers.
// Always check times and prices with the organiser." The owner had it
// removed (2026-11-29) — the line, its LISTING_SOURCES_LINE constant and
// the footer paragraph that rendered it are all gone. The neighbouring
// disclaimer — "VibePeep is an independent listings guide — information
// only, no warranties." — stayed in the footer until the 2026-12-04 footer
// slim-down, when it moved to the About hub's Legal section with the rest
// of the long tail. These pins hold all of that: the sources line must not
// come back anywhere, and the disclaimer must not be lost in the move.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the listing-sources line is gone from the shared site links', () => {
  const links = read('./site-links.ts')
  assert.ok(!links.includes('LISTING_SOURCES_LINE'), 'site-links.ts must not define LISTING_SOURCES_LINE')
  assert.ok(
    !links.includes('Listings come from public event pages'),
    'site-links.ts must not carry the listing-sources sentence',
  )
})

test('the footer does not render the listing-sources line', () => {
  const footer = read('../components/site-footer.tsx')
  assert.ok(!footer.includes('LISTING_SOURCES_LINE'), 'site-footer.tsx must not reference LISTING_SOURCES_LINE')
  assert.ok(
    !footer.includes('Listings come from public event pages'),
    'site-footer.tsx must not hardcode the listing-sources sentence',
  )
})

test('the independent-guide disclaimer lives on the About hub, verbatim', () => {
  const links = read('./site-links.ts')
  assert.ok(
    links.includes(
      "export const SITE_DISCLAIMER =\n  'VibePeep is an independent listings guide — information only, no warranties.'",
    ),
    'site-links.ts must keep SITE_DISCLAIMER with its exact wording',
  )
  const footer = read('../components/site-footer.tsx')
  assert.ok(!footer.includes('SITE_DISCLAIMER'), 'the slim footer no longer renders SITE_DISCLAIMER (2026-12-04)')
  const about = read('../app/about/page.tsx')
  assert.ok(about.includes('{SITE_DISCLAIMER}'), 'the About hub Legal section must render SITE_DISCLAIMER')
})

test('the full acknowledgement text lives on the About hub, verbatim', () => {
  const about = read('../app/about/page.tsx')
  assert.ok(about.includes('id="acknowledgement-of-country"'), 'the About acknowledgement section carries the footer link anchor')
  assert.ok(about.includes('{ACKNOWLEDGEMENT_OF_COUNTRY}'), 'the About hub renders the full acknowledgement text')
  const cities = read('./cities.ts')
  assert.ok(
    cities.includes('Always was, always will be Aboriginal land.'),
    'lib/cities.ts keeps the full acknowledgement wording untouched',
  )
})
