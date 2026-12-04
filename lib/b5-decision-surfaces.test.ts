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
  // N6 (Ruthless Audit v4) supersedes the field-based names pinned here
  // before: without a ticket link the exit is "Organiser site" no matter
  // which field supplied the URL — one label per surface slot.
  const organiser = eventOutbound({ title: 'House show', source: 'promoter', organiserUrl: 'https://house.example/gig' })
  assert.equal(organiser?.label, 'Organiser site')
  const source = eventOutbound({ title: 'Market', source: 'curated', sourceUrl: 'https://qvm.com.au/' })
  assert.equal(source?.label, 'Organiser site')
  const search = eventOutbound({ title: 'Jazz night', source: 'moshtix' })
  assert.equal(search?.label, 'Organiser site')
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

test('the event page sticky bar is exactly three labelled actions: Save, Add to Itinerary, outbound (H4)', () => {
  const page = read('../app/events/[id]/_components/event-detail-client.tsx')
  const barAt = page.indexOf('vp-ticket-bar')
  assert.ok(barAt > 0, 'the sticky bar exists')
  const bar = page.slice(barAt, barAt + 1600)
  assert.ok(bar.includes('<SaveButton'), 'Save rides in the sticky bar (R-30)')
  assert.ok(bar.includes('variant="bar"'), 'Save is a LABELLED button in the bar (H4 — never a bare glyph)')
  assert.ok(bar.includes('<ItineraryButton'), 'Add to itinerary rides in the sticky bar (R-30)')
  assert.ok(bar.includes(' bar />'), 'the itinerary action is the labelled bar variant (H4)')
  assert.ok(bar.includes('sourceLink'), 'the outbound action rides in the sticky bar (R-31)')
  // H4 supersedes the old merged-row pin: the price no longer sits in the
  // bar at all — it stays in the details card, and the bar is the three
  // actions only.
  assert.ok(!bar.includes('{price}'), 'the price does not render in the sticky bar (H4)')
  assert.ok(!bar.includes('shrink-0 whitespace-nowrap text-sm font-semibold'), 'the old bar price element is gone (H4)')
})

test('the sticky bar labels are sized to fit in full at 375px — no truncation (fix round 2)', () => {
  // The rig caught "Tickets at org\u2026" at 390px: the three labels
  // (Save / Add to Itinerary / Tickets at organiser) are set at text-xs
  // with tightened padding and gaps INSIDE the bar only, so all three
  // fit in full at 375px. The label text itself is never shortened and
  // the bar composition/position are unchanged.
  const page = read('../app/events/[id]/_components/event-detail-client.tsx')
  const barAt = page.indexOf('vp-ticket-bar')
  const bar = page.slice(barAt, barAt + 1600)
  assert.ok(bar.includes('px-2 py-2'), 'the bar frame padding is tightened to px-2 (fix round 2)')
  assert.ok(bar.includes('bg-primary px-2 text-xs'), 'the Tickets pill is text-xs with px-2 in the bar (fix round 2)')
  assert.ok(!bar.includes('bg-primary px-3 text-sm'), 'the old text-sm Tickets pill sizing is gone (fix round 2)')
  const save = read('../components/save-button.tsx')
  const saveBar = save.slice(save.indexOf("variant === 'bar'"), save.indexOf("variant === 'bar'") + 1200)
  assert.ok(saveBar.includes('px-2 text-xs'), 'the bar Save variant is text-xs with px-2 (fix round 2)')
  assert.ok(!saveBar.includes('text-sm'), 'the bar Save variant no longer sets text-sm (fix round 2)')
  const itin = read('../components/itinerary-button.tsx')
  const itinBar = itin.slice(itin.indexOf('if (bar)'), itin.indexOf('if (bar)') + 1200)
  assert.ok(itinBar.includes('px-2 text-xs'), 'the bar itinerary variant is text-xs with px-2 (fix round 2)')
  // The page still derives the name line through venueNameLine, so an
  // address-like venue name cannot print above its own address.
  assert.ok(page.includes('venueNameLine(venueLabel, addressLine)'), 'the details card suppresses an address-like venue name above its address (fix round 2)')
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

test('reactions sit below The lowdown on the event page, with the explainer (H4)', () => {
  const page = read('../app/events/[id]/_components/event-detail-client.tsx')
  assert.ok(page.includes('signedIn={signedIn} explainer'), 'the page renders the reaction strip with its explainer line (H4)')
  assert.ok(!page.includes('signedIn={signedIn} compact'), 'the compact in-card strip is gone (H4 supersedes the P4 placement)')
  assert.ok(page.indexOf('</aside>') < page.indexOf('signedIn={signedIn} explainer'), 'the strip is out of the details card (H4)')
  assert.ok(page.indexOf('<Lowdown') < page.indexOf('signedIn={signedIn} explainer'), 'the strip sits below The lowdown (H4)')
})