import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { interpretQuery } from './ai-search-parse'
import { constraintMissLine, constraintMisses, type ConstraintFilters, type ConstraintRow } from './ask-constraints'
import { buildOuting, OUTING_TEMPLATES, type OutingEvent } from './outings'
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
//
// Fix-round 1 (red FAIL on the first build) adds executed pins for
// the four defects red reproduced: the bare "Saturday night" hijack,
// the relaxed outing window defeating the 17:00 template fix, the
// AI-path drop of the "cheap" budget, and the fidelity line denying
// constraints that were actually satisfied.

const AUDIT_QUERY = 'cheap live music this Saturday night near Newtown'

test('the audit query is not hijacked into a canned plan', () => {
  assert.equal(matchPlanPick(AUDIT_QUERY), null)
  assert.equal(matchPlanPick('live music on Saturday night'), null)
  assert.equal(matchPlanPick('Saturday night in Newtown'), null)
  assert.equal(matchPlanPick('cheap comedy this Friday night'), null)
})

test('a bare daypart phrase is not a plan: "Saturday night" alone matches nothing', () => {
  // Red round 1, defect 1: coverage-matching treated {saturday,
  // night} as a subset of the pick's name words and claimed the
  // canned plan for a query that states no date-night intent at all.
  // A pick name must now be present IN FULL.
  assert.equal(matchPlanPick('Saturday night'), null)
  assert.equal(matchPlanPick('SATURDAY NIGHT!'), null)
  assert.equal(matchPlanPick('this Saturday night'), null)
  assert.equal(matchPlanPick('Saturday night in the city'), null)
  assert.equal(matchPlanPick('saturday date'), null)
  assert.equal(matchPlanPick('night saturday'), null)
})

test('genuine plan-shaped asks still match their picks', () => {
  assert.equal(matchPlanPick('Saturday date night')?.slug, 'saturday-date-night')
  assert.equal(matchPlanPick('date night in the city')?.slug, 'saturday-date-night')
  assert.equal(matchPlanPick('plan my Saturday')?.slug, 'saturday-date-night')
  assert.equal(matchPlanPick('Family Sunday under $50')?.slug, 'family-sunday')
  assert.equal(matchPlanPick('a free afternoon')?.slug, 'free-afternoon')
  // Restored in fix-round 1 (red minor): these matched pre-C3 under
  // substring scoring and are unambiguously plan-shaped — the full
  // name is present and the extra words ("on", "for two", "today")
  // are filler that states no constraint the plan cannot honour.
  assert.equal(matchPlanPick('date night on Saturday')?.slug, 'saturday-date-night')
  assert.equal(matchPlanPick('Saturday date night for two')?.slug, 'saturday-date-night')
  assert.equal(matchPlanPick('free afternoon today')?.slug, 'free-afternoon')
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

test('a budget-only miss denies only the budget, not the satisfied constraints', () => {
  // Red round 1, defect 4: this row IS live music, in Newtown, at
  // 19:00 — only the $45 price misses the $30 cap. The first build's
  // line read "No live music in Newtown on Saturday night", denying
  // three satisfied constraints; the denial is now built from the
  // missed dimensions only.
  const pricey: ConstraintRow = { ...AUDIT_STOP, category: 'Music', suburb: 'Newtown', time: '19:00', priceMin: 45, price: '$45' }
  assert.deepEqual(constraintMisses(AUDIT_FILTERS, [pricey]), ['budget'])
  assert.equal(
    constraintMissLine(AUDIT_FILTERS, [pricey], 'on Saturday night'),
    'Nothing under $30 in Newtown on Saturday night — closest matches are from $45.',
  )
})

test('the daypart fact is the earliest shown start, not the first row’s', () => {
  const rows: ConstraintRow[] = [
    { category: 'Music', suburb: 'Newtown', venueName: 'A', time: '16:00', isFree: true, priceMin: null, price: null },
    { category: 'Music', suburb: 'Newtown', venueName: 'B', time: '09:00', isFree: true, priceMin: null, price: null },
  ]
  const filters: ConstraintFilters = { ...AUDIT_FILTERS, maxPrice: null }
  assert.deepEqual(constraintMisses(filters, rows), ['daypart'])
  assert.equal(
    constraintMissLine(filters, rows, 'on Saturday night'),
    'No evening listings in Newtown on Saturday night — closest matches are from 9:00am.',
  )
})

test('a suburb is not satisfied by a venue name when the row carries a different suburb', () => {
  const fake: ConstraintRow = {
    category: 'Music', suburb: 'Sydney', venueName: 'Newtown Social Club (CBD)',
    time: '19:00', isFree: false, priceMin: 20, price: '$20',
  }
  assert.deepEqual(constraintMisses(AUDIT_FILTERS, [fake]), ['suburb'])
  // The venue-name fallback still serves rows whose suburb is unknown.
  const unknown: ConstraintRow = { ...fake, suburb: null }
  assert.deepEqual(constraintMisses(AUDIT_FILTERS, [unknown]), [])
})

test('the suburb fact survives a first row with no suburb', () => {
  const rows: ConstraintRow[] = [
    { category: 'Arts & Culture', suburb: null, venueName: 'X', time: '19:00', isFree: false, priceMin: 20, price: '$20' },
    { category: 'Arts & Culture', suburb: 'Surry Hills', venueName: 'Y', time: '20:00', isFree: false, priceMin: 22, price: '$22' },
  ]
  assert.deepEqual(constraintMisses(AUDIT_FILTERS, rows), ['category', 'suburb'])
  assert.equal(
    constraintMissLine(AUDIT_FILTERS, rows, 'on Saturday night'),
    'No live music in Newtown on Saturday night — closest matches are arts & culture listings in Surry Hills.',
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

test('"cheap" survives the AI merge in every branch, and an AI cap of its own still wins', () => {
  // Red round 1, defect 3: only the explicit-dates branch preserved
  // the fallback's cheap-derived $30; a schema "maxPrice": null from
  // the model erased it everywhere else.
  const today = '2026-12-04'
  const aiNull = {
    dateFrom: today, dateTo: '2026-12-17', category: 'Music', isFree: false,
    maxPrice: null, lgbtiq: false, timeOfDay: 'any', suburb: 'Newtown', city: '', keywords: ['live'],
  }
  assert.equal(interpretQuery('cheap live music near Newtown', today, aiNull).maxPrice, 30)
  assert.equal(interpretQuery('cheap live music today', today, aiNull).maxPrice, 30)
  assert.equal(interpretQuery('cheap live music this weekend', today, aiNull).maxPrice, 30)
  assert.equal(interpretQuery(AUDIT_QUERY, today, aiNull).maxPrice, 30)
  assert.equal(interpretQuery('cheap live music near Newtown', today, null).maxPrice, 30)
  // A cap the model actually sets is legitimate and must not be
  // overwritten by the fallback's cheap tier.
  assert.equal(interpretQuery('cheap live music near Newtown', today, { ...aiNull, maxPrice: 50 }).maxPrice, 50)
})

// Executed buildOuting pins (red round 1, defect 2): the first
// build's outings test was a string pin on the template constant and
// never ran buildOuting, so the relaxed fallback window (fromMin
// −180, untimed allowed) silently re-admitted the audit's 4:00pm
// "evening listing" whenever strict stock was thin.
const SAT = '2026-12-05' // a Saturday
function outingEvent(id: string, time: string | null, extra: Partial<OutingEvent> = {}): OutingEvent {
  return {
    id, title: id, date: SAT, time, venueName: `Venue ${id}`, suburb: 'Sydney',
    city: 'Sydney', category: 'Music', isFree: false, priceMin: 20, price: '$20', ...extra,
  }
}
function eventTimes(built: ReturnType<typeof buildOuting>): (string | null)[] {
  return built.stops.filter((s) => s.kind === 'event').map((s) => (s.kind === 'event' ? s.event.time : null))
}

test('date-night never renders a pre-17:00 or untimed stop, however thin the stock', () => {
  const template = OUTING_TEMPLATES.find((t) => t.slug === 'saturday-date-night')!
  assert.deepEqual(eventTimes(buildOuting(template, [outingEvent('a', '16:00'), outingEvent('b', '16:30')], 'Sydney')), [])
  assert.deepEqual(eventTimes(buildOuting(template, [outingEvent('a', '14:00'), outingEvent('b', '16:00')], 'Sydney')), [])
  assert.deepEqual(eventTimes(buildOuting(template, [outingEvent('a', null), outingEvent('b', null)], 'Sydney')), [])
  // Genuine evening stock still builds the plan.
  assert.deepEqual(eventTimes(buildOuting(template, [outingEvent('a', '18:00'), outingEvent('b', '20:30')], 'Sydney')), ['18:00', '20:30'])
})

test('free-afternoon never renders a stop outside 12:00–18:00, however thin the stock', () => {
  const template = OUTING_TEMPLATES.find((t) => t.slug === 'free-afternoon')!
  const free = (id: string, time: string | null) => outingEvent(id, time, { category: 'Community', isFree: true, priceMin: null, price: null })
  assert.deepEqual(eventTimes(buildOuting(template, [free('a', '10:00'), free('b', '19:00'), free('c', '20:00')], 'Sydney')), [])
  assert.deepEqual(eventTimes(buildOuting(template, [free('a', '13:00'), free('b', '15:00')], 'Sydney')), ['13:00', '15:00'])
})

test('the hero pill submit cannot vanish: it arms the /ask handover fallback', () => {
  const bar = readFileSync(new URL('../components/ai-search-bar.tsx', import.meta.url), 'utf8')
  assert.ok(bar.includes("window.sessionStorage.setItem('vp-ask-open'"), 'the hero submit writes the R-50 handover flag')
  assert.ok(bar.includes('router.push(`/ask?q=${encodeURIComponent(text)}`)'), 'a sheet that does not open falls back to /ask?q= with the query intact')
  assert.ok(bar.includes("document.documentElement.classList.contains('vp-ask-open')"), 'the watchdog checks whether the sheet actually opened')
})
