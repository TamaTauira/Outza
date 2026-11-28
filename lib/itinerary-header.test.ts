import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// The /itinerary plan header used to be one desktop-style flex row at every
// width: the title block (min-w-0 flex-1) was the only child allowed to
// shrink, and the Share / Rename / More options cluster needs ~310-340px at
// natural width — nearly the whole card on a phone. flex-wrap never rescued
// the title because its flex base size is 0, so the pair "fit" on one line
// and the title + meta were crushed into a word-per-line sliver whose text
// painted across the Share button (owner screenshots, iPhone, 2026-11-29).
// The rename form repeated the pattern one level down: the input's label
// was min-w-0 flex-1 against fixed-width Save name / Cancel buttons, so
// the field collapsed to a ~77px pill showing only the cursor. Both
// containers now stack on mobile (flex-col) and return to the original row
// at sm, where the desktop layout is unchanged. These pins hold the two
// container class strings so the stacking cannot silently regress.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const page = read('../app/itinerary/page.tsx')

// The plan header card (the "Shared Itinerary" section above it is a
// different card with different padding, so this marker is unique to it).
const sectionStart = page.indexOf('mt-6 rounded-card border border-border bg-card p-4 sm:p-6')
assert.ok(sectionStart >= 0, 'the itinerary plan header card must exist')
const section = page.slice(sectionStart, sectionStart + 4000)

const classNameAfter = (slice: string, marker: string) => {
  const at = slice.indexOf(marker)
  assert.ok(at >= 0, `expected to find ${marker} in the plan header`)
  const start = at + marker.length
  return slice.slice(start, slice.indexOf('"', start))
}

test('the plan header row stacks on mobile and is a row again from sm up', () => {
  const row = classNameAfter(section, '<div className="')
  assert.equal(
    row,
    'flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between',
    'the header row must stack (title full-width, actions below) on mobile and keep the desktop row at sm',
  )
  assert.ok(
    !section.includes('flex flex-wrap items-start justify-between gap-3'),
    'the old non-stacking header row classes must not come back',
  )
})

test('the rename form stacks on mobile so the input gets the full card width', () => {
  const form = classNameAfter(section, '<form className="')
  assert.equal(
    form,
    'flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap',
    'the rename form must stack (input full-width, Save name / Cancel on their own row) on mobile and keep the desktop row at sm',
  )
  assert.ok(
    !section.includes('flex min-w-0 flex-wrap gap-2'),
    'the old non-stacking rename form classes must not come back',
  )
})
