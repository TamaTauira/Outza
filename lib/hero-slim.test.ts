import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// B27 (audit v3 H5, Option B — owner approved 2026-12-04): for signed-in
// members only, the Saved / Itinerary / Together heroes keep their
// artwork at ~150px (288px today). Signed-out rendering of the same
// pages stays byte-untouched at the full 18rem hero. These pins hold
// the switch, the floor and the untouched default in source.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const heroCard = read('../components/hero-card.tsx')
const pageHero = read('../components/page-hero.tsx')
const globals = read('../app/globals.css')

test('the slim hero floor is 150px and the standard hero keeps 18rem', () => {
  assert.match(globals, /\.vp-hero-card \{\s*min-height: 18rem;/)
  assert.match(globals, /\.vp-hero-card--slim \{\s*min-height: 9\.375rem;/)
})

test('slim is opt-in on HeroCard and the signed-out class strings are the originals', () => {
  assert.match(heroCard, /slim \? ' vp-hero-card--slim' : ''/)
  // The default-density branch keeps its original padding and lede
  // strings behind the slim ternary — signed-out output cannot drift.
  assert.match(heroCard, /slim \? 'relative px-5 py-3 sm:px-8 sm:py-3' : 'relative px-5 py-6 sm:px-8 sm:py-8'/)
  assert.match(heroCard, /'mt-3 max-w-xl text-sm leading-relaxed text-white\/80 sm:text-lg'/)
  // The compact restructure gate is untouched (B6/B13 pins).
  assert.match(heroCard, /const restructured = compact/)
})

test('only Saved clamps its lede when slim; Itinerary and Together wrap whole at 150px', () => {
  assert.match(pageHero, /saved: \{[^}]*clampLedeWhenSlim: true/)
  assert.match(pageHero, /itinerary: \{[^}]*clampLedeWhenSlim: false/)
  assert.match(pageHero, /together: \{[^}]*clampLedeWhenSlim: false/)
  assert.match(pageHero, /slimClampLede=\{slim && current\.clampLedeWhenSlim\}/)
  assert.match(heroCard, /slimClampLede \? ' line-clamp-1' : ''/)
})

test('each PageHero surface switches slim on its own signed-in signal', () => {
  const saved = read('../components/saved-board.tsx')
  const plan = read('../app/itinerary/page.tsx')
  const together = read('../app/together/together-home.tsx')
  // Saved reuses the useSaved signed-in signal and tightens the control
  // row margin only for members (mt-5 signed-out string preserved).
  assert.match(saved, /<PageHero variant="saved" slim=\{signedIn\}>/)
  assert.match(saved, /signedIn \? 'mt-2' : 'mt-5'/)
  assert.match(plan, /<PageHero variant="itinerary" slim=\{status === 'authenticated'\} \/>/)
  assert.match(together, /<PageHero variant="together" slim=\{status === 'authenticated'\} \/>/)
  assert.match(together, /useSession/)
})

test('no hero copy changed (H5 hard constraint)', () => {
  assert.match(pageHero, /Make a day of it\./)
  assert.match(pageHero, /The keepers\./)
  assert.match(pageHero, /Plan it with your people\./)
  assert.match(pageHero, /Shortlist a few events, send one link, and vote\. Guests can join without making an account\./)
})

// B27 restructure (owner decision 2026-12-04): Saved's hero controls
// sit in ONE true row at the slim height — the earlier build wrapped
// the toggle under the chip rail (205px), and the proposal staging
// only reached 150px by overlapping them. The rail flexes and keeps
// its snap/fade scroll; the toggle renders twice from the one shared
// component — icon-only at phone widths, labelled from sm up — so
// no control is ever overlapped, wrapped or clipped by the other.
test('Saved hero controls share one row: flexing rail, responsive shared toggle', () => {
  const saved = read('../components/saved-board.tsx')
  assert.match(saved, /flex items-center gap-3/, 'the control row is a single non-wrapping row')
  assert.ok(!saved.includes('flex-wrap items-center justify-between'), 'the wrapping two-line row is gone')
  assert.match(saved, /min-w-0 flex-1 snap-x/, 'the chip rail takes the flexible width and keeps its snap scroll')
  assert.match(saved, /iconOnly className="sm:hidden"/, 'phone mount: the shared toggle in its icon-only form')
  assert.match(saved, /className="hidden sm:inline-flex"/, 'sm-up mount: the full labelled toggle')
})
