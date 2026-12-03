import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// P6 follow-up (owner ruling, 2026-12-04): the first-run strip stands
// down when the "Your kind of night" rail already exists. The strip's
// gate must key on the very fact that renders the rail — PersonalHome's
// rail.length >= 3 — reported by PersonalHome itself, never on a
// re-derived approximation in home-client (an account can hold follow
// signals with a sub-3 rail: no rail is on the page then, and the
// strip's line stays honest). Source pins, the same style as
// lib/verify-banner.test.ts.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the strip copy is the approved wording, verbatim', () => {
  const strip = read('../components/first-run-strip.tsx')
  assert.ok(strip.includes('Start with one save'), 'the strip heading stays verbatim')
  assert.ok(strip.includes('Tap the bookmark on anything you like and it lands in Saved. We’ll build Your kind of night from what you save.'), 'the strip body stays verbatim')
  assert.ok(strip.includes('Browse tonight’s events'), 'the strip button stays verbatim')
})

test('PersonalHome reports the rail from the same fact that renders it', () => {
  const personal = read('../components/personal-home.tsx')
  assert.ok(personal.includes('{rail.length >= 3 && ('), 'the rail section renders on rail.length >= 3')
  assert.ok(personal.includes('onRail?.(rail.length >= 3)'), 'the report keys on that same expression, not a second derivation')
  assert.ok(personal.includes('onShown?.(rail.length >= 3 ? railIds : [])'), 'the exclusions report is untouched')
  // The report must stay behind the data guard: data is null until the
  // city/account-tagged payload lands, so an unguarded report could
  // call the rail absent on a guess and flash the strip on the page.
  assert.ok(personal.includes('if (data) {\n      onShown?.(rail.length >= 3 ? railIds : [])\n      onRail?.(rail.length >= 3)\n    }'), 'both reports fire only once the tagged data is present')
})

test('home-client stands the strip down on PersonalHome’s rail report', () => {
  const home = read('../components/home-client.tsx')
  assert.ok(home.includes('onRail={setPersonalRail}'), 'PersonalHome reports the rail to home-client')
  assert.ok(home.includes('const [personalRail, setPersonalRail] = useState<boolean | null>(null);'), 'the rail fact starts unknown (null), never assumed absent')
  assert.ok(home.includes('saved.length === 0 && personalRail === false && <FirstRunStrip />'), 'the strip renders only for a zero-save account whose rail is known absent')
  assert.ok(!home.includes('hasSignals'), 'home-client must not re-derive the rail from follow signals')
})

test('the rail fact belongs to one member in one city', () => {
  const home = read('../components/home-client.tsx')
  assert.ok(home.includes('useEffect(() => { setPersonalRail(null); }, [userId, city]);'), 'an account or city change makes the rail unknown again until PersonalHome reports for the new pairing')
})

test('the fallback stand-down and the rest of P6 are untouched', () => {
  const home = read('../components/home-client.tsx')
  assert.ok(home.includes('onShown={setPersonalIds}'), 'the exclusions wiring is untouched')
  assert.ok(home.includes('hideFallback={saved.length === 0}'), 'the fallback still stands down on the saves fact alone')
  const personal = read('../components/personal-home.tsx')
  assert.ok(personal.includes('!data.hasSignals && !hideFallback'), 'the fallback card’s own conditions are untouched')
})
