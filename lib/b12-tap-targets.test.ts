import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// B12 (audit v3 H10) regression pin — the defect red caught on PR #616:
// app/globals.css carried a pre-existing UNLAYERED rule
//   .vp-filter-cats > button, .vp-map-chips > button { min-height: 36px; }
// Unlayered author CSS outranks Tailwind's layered utilities and the rule
// also wins on specificity (0,1,1) over .min-h-11 (0,1,0), so the shared
// CategoryChip's min-h-11 rendered at 40px (36px floor + content), not
// the required 44px, in the Discover rail, the Local rail and the map
// chip row. These pins hold the floor in globals.css itself: any rule
// targeting either chip-row selector must declare a min-height of at
// least 44px (or not declare one at all), and the component must keep
// its own min-h-11 declaration.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const css = read('../app/globals.css')

// Every rule block whose selector list mentions one of the chip rows.
const chipRowBlocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(
  (m) => m[1].includes('.vp-filter-cats') || m[1].includes('.vp-map-chips'),
)

const toPx = (raw: string): number => {
  const value = parseFloat(raw)
  if (raw.trim().endsWith('rem')) return value * 16
  if (raw.trim().endsWith('em')) return value * 16
  return value
}

test('no globals rule caps the chip rows below the 44px floor', () => {
  assert.ok(chipRowBlocks.length > 0, 'globals.css must keep a rule for the chip rows (or the floor check is vacuous)')
  for (const [, selector, body] of chipRowBlocks) {
    for (const decl of body.matchAll(/min-height\s*:\s*([\d.]+(?:px|rem|em))\s*;/g)) {
      assert.ok(
        toPx(decl[1]) >= 44,
        `${selector.trim()} declares min-height ${decl[1]} — below the 44px H10 floor; ` +
          'an unlayered cap here outranks the CategoryChip min-h-11 utility',
      )
    }
  }
})

test('the chip-row rule itself carries the 44px floor for both selectors', () => {
  const rule = chipRowBlocks.find(
    (m) => m[1].includes('.vp-filter-cats > button') && m[1].includes('.vp-map-chips > button'),
  )
  // Absence is acceptable (the component's min-h-11 then governs alone);
  // presence with anything under 44px is the regression.
  if (!rule) return
  const decl = rule[2].match(/min-height\s*:\s*([\d.]+(?:px|rem|em))\s*;/)
  assert.ok(decl, 'the combined chip-row rule must declare its min-height explicitly')
  assert.ok(toPx(decl[1]) >= 44, `chip-row min-height must be >= 44px, got ${decl[1]}`)
})

test('the shared CategoryChip keeps its own 44px declaration', () => {
  const chips = read('../components/filter-chips.tsx')
  assert.ok(chips.includes('min-h-11'), 'CategoryChip must keep min-h-11 (44px)')
  assert.ok(chips.includes('py-2.5'), 'CategoryChip must keep its 10px vertical padding')
  assert.ok(
    chips.includes('bg-primary font-semibold text-on-primary'),
    'the flat-orange selected treatment must stay on CategoryChip',
  )
})
