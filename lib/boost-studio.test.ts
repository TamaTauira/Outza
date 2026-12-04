import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// PRO-05 (short-boosts leg): the two empty states in the Boost studio — no
// upcoming events, and no boosts run yet — used to say nothing about what a
// short boost costs, so a promoter with nothing to promote met a dead end
// with no prices. They now surface the BOOSTS catalogue prices (Evening pass
// $9, Day pass $15 at the time of writing). The trap the reviews flagged:
// those prices must come from the boosts catalogue the component already
// loads (its `boosts` state, replaced by /api/sponsorships/catalog), never
// from the multi-day TIERS prices ($19 headline) and never hard-coded, so a
// catalogue price change flows through. The payments-off qualifier reuses
// PAYMENTS_COPY.boostsOffBody verbatim and shows only when paymentsOn is
// known false; purchases stay gated exactly as before. These pins hold the
// derivation and the wording, and the branch-scoped pins hold each sentence
// inside the empty state it belongs to.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const tsx = read('../app/promoter/boost-studio.tsx')

const QUALIFIER = "paymentsOn === false ? ` ${PAYMENTS_COPY.boostsOffBody}` : ''"
const PRICES =
  '{eveningPass.name} {formatAud(eveningPass.priceCents)}, {dayPass.name} {formatAud(dayPass.priceCents)} AUD incl. GST.'

// The branch slices: each empty state's own source, so a pinned sentence
// cannot silently drift into another part of the component.
const noEventsBranch = tsx.slice(tsx.indexOf('!events.length ? ('), tsx.indexOf('vp-card-grid'))
const noRowsLine = tsx.slice(tsx.indexOf('!rows.length ?'), tsx.indexOf('<ul className="space-y-3">'))

test('the empty-state prices derive from the boosts state with the BOOSTS import as fallback', () => {
  assert.ok(
    tsx.includes("const eveningPass = boosts.find((row) => row.id === 'EVENING') ?? BOOSTS.EVENING"),
    'the Evening pass must come from the boosts state (catalogue API data), falling back to BOOSTS.EVENING',
  )
  assert.ok(
    tsx.includes("const dayPass = boosts.find((row) => row.id === 'DAY_PASS') ?? BOOSTS.DAY_PASS"),
    'the Day pass must come from the boosts state (catalogue API data), falling back to BOOSTS.DAY_PASS',
  )
})

test('no boost price is hard-coded in the component', () => {
  assert.ok(!/\$[0-9]/.test(tsx), 'boost-studio.tsx must render every price via formatAud on catalogue data, never a $ literal')
})

test('the no-events empty state surfaces both boost prices and the payments-off qualifier', () => {
  assert.ok(noEventsBranch.length > 0, 'the !events.length branch must exist')
  assert.ok(
    noEventsBranch.includes(`Short boosts: ${PRICES}`),
    'the no-events branch must name both passes with their catalogue prices, AUD incl. GST',
  )
  assert.ok(noEventsBranch.includes(QUALIFIER), 'the no-events branch must carry the gated payments-off qualifier')
  assert.ok(
    !noEventsBranch.includes('Pro members pay 85%'),
    'the Pro qualification belongs on the results line only, not the no-events branch',
  )
})

test('the no-boosts results line surfaces both prices, the Pro qualification and the payments-off qualifier', () => {
  assert.ok(noRowsLine.length > 0, 'the !rows.length empty line must exist')
  assert.ok(
    noRowsLine.includes(`No short boosts yet. ${PRICES} Pro members pay 85% of the listed price.`),
    'the results empty line must name both passes at listed prices and qualify that Pro members pay 85%',
  )
  assert.ok(noRowsLine.includes(QUALIFIER), 'the results empty line must carry the gated payments-off qualifier')
})

test('the payments-off qualifier appears in exactly the two empty states', () => {
  assert.equal(
    tsx.split(QUALIFIER).length - 1,
    2,
    'PAYMENTS_COPY.boostsOffBody must be appended, gated on paymentsOn === false, in the two empty states and nowhere else',
  )
})

// PT-9 (promoter viability): the boost card's lead word. It used to read
// "Guaranteed." directly against Promoter Terms cl.3 (no guarantee of
// rank, position, views or sale). The lead is now the qualified
// "Included." and the BOOSTS copy it prefixes states the served-card
// promise with its explicit not-rank/views/sales qualifier (pinned in
// lib/sponsorship.test.ts).
test('the boost card lead is the qualified "Included." — never an unqualified "Guaranteed." (PT-9)', () => {
  assert.ok(!tsx.includes('Guaranteed'), 'boost-studio.tsx must not render an unqualified "Guaranteed." lead against Terms cl.3')
  assert.ok(
    tsx.includes('<span className="font-semibold text-foreground">Included. </span>{row.guaranteed}'),
    'the served-card copy is led by "Included."',
  )
})
