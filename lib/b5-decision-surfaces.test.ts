import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { eventOutbound } from './listing-link'

// B5 (event page & peek — the decision surfaces) pins. The audits found the
// event page leading with a provenance caveat stack, the peek burying its
// actions below the fold, Follow promoted over Save, a sticky bar fighting
// the bottom nav, "Get tickets" buttons on a product that never sells
// tickets, and venue cross-sell sitting mid-decision.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('outbound labels say where the click goes — never that VibePeep sells tickets', () => {
  const ticket = eventOutbound({ title: 'Show', source: 'ticketmaster', ticketUrl: 'https://www.ticketmaster.com.au/event/abc' })
  assert.equal(ticket?.label, 'Tickets at organiser')
  const organiser = eventOutbound({ title: 'House show', source: 'promoter', organiserUrl: 'https://house.example/gig' })
  assert.equal(organiser?.label, 'More info at organiser')
  const source = eventOutbound({ title: 'Market', source: 'curated', sourceUrl: 'https://qvm.com.au/' })
  assert.equal(source?.label, 'More info at source')
  const search = eventOutbound({ title: 'Jazz night', source: 'moshtix' })
  assert.equal(search?.label, 'More info at source')
})

test('no surface source still says "Get tickets"', () => {
  for (const rel of ['./listing-link.ts', '../components/event-peek.tsx', '../app/events/[id]/_components/event-detail-client.tsx', '../components/event-card.tsx']) {
    assert.ok(!read(rel).includes('Get tickets'), `${rel} must not render "Get tickets"`)
  }
})

test('the event page provenance is one quiet line; the detail sits in the How listings work disclosure', () => {
  const sources = read('../components/listing-sources.tsx')
  assert.ok(sources.includes('Listing info from'), 'the one line names the source')
  assert.ok(sources.includes('we don&apos;t sell tickets'), 'the one line carries the never-sell-tickets fact')
  assert.ok(sources.includes('How listings work'), 'the disclosure exists')
  assert.ok(sources.includes('Event details may change'), 'the details-may-change honesty moved into the disclosure, not deleted')
  assert.ok(sources.includes('That\'s our last look, not a live ticket check.'), 'the last-look sentence survives verbatim in the disclosure')
  const page = read('../app/events/[id]/_components/event-detail-client.tsx')
  assert.ok(!page.includes('Confirm times, availability and prices'), 'the caveat paragraph no longer sits in the page header')
  assert.ok(page.includes('<ListingHowItWorks'), 'the page renders the disclosure')
  assert.ok(page.includes('listingCaution'), 'the material-conflict caution stays visible — it is not part of the caveat stack')
})

test('the peek decision row is pinned in the sheet footer, and the peek carries no booking-fees note', () => {
  const peek = read('../components/event-peek.tsx')
  const footerAt = peek.indexOf('shrink-0 space-y-2 border-t border-border')
  assert.ok(footerAt > 0, 'the peek has a pinned footer')
  const footer = peek.slice(footerAt)
  assert.ok(footer.includes('<SaveButton'), 'Save is in the pinned footer — visible in the first viewport')
  assert.ok(footer.includes('outbound.label'), 'the outbound action is in the pinned footer')
  assert.ok(!peek.includes('price?.fees'), 'the booking-fees note lives on the event page only (owner rule)')
  assert.ok(peek.includes('price?.freeNote'), 'the free-tickets note stays — it describes the price itself')
})

test('the event page sticky bar is one merged row: Save, itinerary, price, outbound', () => {
  const page = read('../app/events/[id]/_components/event-detail-client.tsx')
  const barAt = page.indexOf('vp-ticket-bar')
  assert.ok(barAt > 0, 'the sticky bar exists')
  const bar = page.slice(barAt, barAt + 1400)
  assert.ok(bar.includes('<SaveButton'), 'Save rides in the sticky bar (R-30)')
  assert.ok(bar.includes('<ItineraryButton'), 'Add to itinerary rides in the sticky bar (R-30)')
  assert.ok(bar.includes('sourceLink'), 'the outbound action rides in the sticky bar (R-31)')
  // The price is the decision datum: it never truncates in the bar (rig
  // caught "Price …" at 390px). The outbound pill is the flexible item
  // and its label absorbs any shortfall instead.
  assert.ok(bar.includes('shrink-0 whitespace-nowrap text-sm font-semibold'), 'the bar price always renders in full')
  assert.ok(bar.includes('min-w-0 flex-1'), 'the bar outbound pill flexes around the price')
})

test('the How listings work disclosure renders even without a provenance record', () => {
  const page = read('../app/events/[id]/_components/event-detail-client.tsx')
  assert.ok(page.includes('provenance ?? null'), 'the disclosure is not gated on provenance existing')
  const sources = read('../components/listing-sources.tsx')
  assert.ok(sources.includes('ListingProvenance | null'), 'the disclosure accepts a missing provenance record')
})

test('Follow is demoted below the description; venue cross-sell sits below related events', () => {
  const page = read('../app/events/[id]/_components/event-detail-client.tsx')
  const header = page.slice(page.indexOf('<header'), page.indexOf('</header>'))
  assert.ok(!header.includes('<FollowListing'), 'no Follow chips in the header')
  assert.ok(page.indexOf('<FollowListing') > page.indexOf('<EventExtras'), 'Follow renders after the extras, low on the page')
  assert.ok(page.indexOf('<LocalRecommendations') > page.indexOf('If you like this'), 'local recommendations render below the related rail')
  assert.ok(page.indexOf('<ListingTrustActions') > page.indexOf('<LocalRecommendations'), 'the trust/claim meta line is the page foot')
  assert.ok(page.indexOf('<ListingHowItWorks') > page.indexOf('<ListingTrustActions'), 'the provenance disclosure closes the page')
})

test('reactions are shrunk on the event page and sit below the action row', () => {
  const page = read('../app/events/[id]/_components/event-detail-client.tsx')
  assert.ok(page.includes('signedIn={signedIn} compact'), 'the page renders the compact reaction strip')
  assert.ok(page.indexOf('eventActionRowClass(ended)') < page.indexOf('signedIn={signedIn} compact'), 'the action row comes before the reactions in the card')
})
