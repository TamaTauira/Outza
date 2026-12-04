import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { constraintMissLine, constraintMisses, type ConstraintFilters, type ConstraintRow } from './ask-constraints'
import { matchPlanPick } from './plan-picks'

// Ruthless Audit v4, C3 (Critical): Ask answered a different question
// from the one asked, and the hero pill swallowed the question
// entirely. The battery query, submitted by both audit passes:
//
//   "cheap live music this Saturday night near Newtown"
//
// The answer was a canned plan titled "Saturday date night" whose
// first stop was an Arts & Culture party, $20, 4:00pm, in the CBD —
// missing category, suburb, daypart and budget — because the query
// merely CONTAINS the words "saturday night", which were an alias of
// the date-night plan pick, and the plan path never receives the
// query's constraints at all.

const AUDIT_QUERY = 'cheap live music this Saturday night near Newtown'

test('the audit query is not hijacked into a canned plan', () => {
  assert.equal(matchPlanPick(AUDIT_QUERY), null)
  assert.equal(matchPlanPick('live music on Saturday night'), null)
  assert.equal(matchPlanPick('Saturday night in Newtown'), null)
  assert.equal(matchPlanPick('cheap comedy this Friday night'), null)
})

test('genuine plan-shaped asks still match their picks', () => {
  assert.equal(matchPlanPick('Saturday date night')?.slug, 'saturday-date-night')
  assert.equal(matchPlanPick('date night in the city')?.slug, 'saturday-date-night')
  assert.equal(matchPlanPick('plan my Saturday')?.slug, 'saturday-date-night')
  assert.equal(matchPlanPick('Family Sunday under $50')?.slug, 'family-sunday')
  assert.equal(matchPlanPick('a free afternoon')?.slug, 'free-afternoon')
})

// The audit's own wrong first stop, as shown rows, against the
// constraints the query states (cheap = the parser's $30 tier).
const AUDIT_FILTERS: ConstraintFilters = {
  category: 'Music', suburb: 'Newtown', timeOfDay: 'evening', maxPrice: 30, isFree: false,
}
const AUDIT_STOP: ConstraintRow = {
  category: 'Arts & Culture', suburb: 'Sydney', venueName: 'CUPRA City Garage Sydney',
  time: '16:00', isFree: false, priceMin: 20, price: '$20',
}

test('the audit answer fails the constraint check and the fidelity line names the misses', () => {
  const misses = constraintMisses(AUDIT_FILTERS, [AUDIT_STOP])
  // Category, suburb and daypart all miss ($20 is inside the $30
  // "cheap" tier, so budget is honestly NOT a miss here). The audit's
  // assertion — first stop matches category + daypart, OR the line
  // names the miss — is the invariant: it cannot render silently.
  assert.deepEqual(misses, ['category', 'suburb', 'daypart'])
  const line = constraintMissLine(AUDIT_FILTERS, [AUDIT_STOP], 'on Saturday night')
  assert.equal(
    line,
    'No live music in Newtown on Saturday night — closest matches are arts & culture listings in Sydney from 4:00pm.',
  )
})

test('a budget miss is named with the shown row’s own price', () => {
  const pricey: ConstraintRow = { ...AUDIT_STOP, category: 'Music', suburb: 'Newtown', time: '19:00', priceMin: 45, price: '$45' }
  assert.deepEqual(constraintMisses(AUDIT_FILTERS, [pricey]), ['budget'])
  assert.equal(
    constraintMissLine(AUDIT_FILTERS, [pricey], 'on Saturday night'),
    'No live music in Newtown on Saturday night — closest matches are from $45.',
  )
})

test('an answer that honours the constraints earns no fidelity line', () => {
  const good: ConstraintRow = {
    category: 'Music', suburb: 'Newtown', venueName: 'The Enmore',
    time: '19:30', isFree: false, priceMin: 25, price: '$25',
  }
  assert.deepEqual(constraintMisses(AUDIT_FILTERS, [good]), [])
  assert.equal(constraintMissLine(AUDIT_FILTERS, [good], 'on Saturday night'), null)
})

test('an untimed row can never satisfy a night ask', () => {
  const untimed: ConstraintRow = {
    category: 'Music', suburb: 'Newtown', venueName: 'The Enmore',
    time: null, isFree: true, priceMin: null, price: null,
  }
  assert.deepEqual(constraintMisses(AUDIT_FILTERS, [untimed]), ['daypart'])
})

test('the hero pill submit cannot vanish: it arms the /ask handover fallback', () => {
  const bar = readFileSync(new URL('../components/ai-search-bar.tsx', import.meta.url), 'utf8')
  assert.ok(bar.includes("window.sessionStorage.setItem('vp-ask-open'"), 'the hero submit writes the R-50 handover flag')
  assert.ok(bar.includes('router.push(`/ask?q=${encodeURIComponent(text)}`)'), 'a sheet that does not open falls back to /ask?q= with the query intact')
  assert.ok(bar.includes("document.documentElement.classList.contains('vp-ask-open')"), 'the watchdog checks whether the sheet actually opened')
})

test('the date-night template window makes its own blurb true', () => {
  const outings = readFileSync(new URL('./outings.ts', import.meta.url), 'utf8')
  const template = outings.slice(outings.indexOf("slug: 'saturday-date-night'"), outings.indexOf("slug: 'family-sunday'"))
  assert.ok(template.includes('fromMin: 17 * 60'), 'evening listings start at 5pm, never 4pm')
  assert.ok(!template.includes('fromMin: 16 * 60'), 'the 4pm window that produced the audit stop must not return')
})
