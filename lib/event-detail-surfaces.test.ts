import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Source pins for the P1-003 / P1-007 / P1-010 fix round (pre-release
// programme). The three defects all lived in how the event detail /
// peek surfaces rendered a payload, not in the shared determinations
// (lib/event-ended, lib/public-promoter, lib/quality priceSummary),
// whose own tests cover those functions. These pins hold the wiring:
// the peek must make the same ended call as the full page, an ended
// event must render no outbound link on either surface, the booking-fee
// line must not wait on a ticket link, and "Presented by" must link
// only when the organiser page gate would let the page render.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('P1-003: the peek computes ended-ness with the same resolveEventEnded call as the detail page', () => {
  const peek = read('../components/event-peek.tsx')
  assert.ok(peek.includes("from '@/lib/event-ended'"), 'event-peek imports resolveEventEnded')
  assert.ok(peek.includes('resolveEventEnded({'), 'event-peek computes ended')
  assert.ok(peek.includes('}, event.occurrences)'), 'event-peek passes its occurrences to resolveEventEnded')
  assert.ok(peek.includes('occurrences?:'), 'the PeekEvent type carries occurrences')
  assert.ok(peek.includes('This event has ended'), 'event-peek renders the ended banner')
  assert.ok(peek.includes('{!ended && <SaveButton'), 'event-peek suppresses Save when ended')
  assert.ok(peek.includes('{!ended && <ItineraryButton'), 'event-peek suppresses Itinerary when ended')
  assert.ok(peek.includes('{!ended && <AddToPlanButton'), 'event-peek suppresses AddToPlan when ended')
  assert.ok(peek.includes('{ended ? null : outbound ? ('), 'event-peek renders no outbound link when ended')
  // Fix round (red review 1.2/1.3): with only Share left, the peek's
  // action row takes the full page's single-column class, and
  // reactions are suppressed on an ended peek exactly as on the page.
  assert.ok(peek.includes('eventActionRowClass(ended)'), 'event-peek uses the single-column action row when ended')
  assert.ok(peek.includes('{!ended && <EventReactions'), 'event-peek suppresses reactions when ended')
})

test('P1-003: the full page renders no outbound link for an ended event', () => {
  const client = read('../app/events/[id]/_components/event-detail-client.tsx')
  assert.ok(client.includes('outbound && !ended ? sourceLink'), 'the big ticket button still requires a live event')
  assert.ok(!client.includes("sourceLink('inline-flex min-h-11"), 'the ended demotion to a live inline ticket link is gone')
})

test('P1-007: the booking-fee line shows for every paid event page, not only ticket links', () => {
  const client = read('../app/events/[id]/_components/event-detail-client.tsx')
  assert.ok(!client.includes("outbound?.kind === 'ticket' && event.quality?.price?.fees"), 'priceNotes no longer gates the fee line on a ticket link')
  assert.ok(client.includes('event.quality?.price?.fees ? event.quality.price.fees : null'), 'priceNotes carries the fee line for any paid event')
  // The fee wording must still never reach the peek or a listing surface.
  const peek = read('../components/event-peek.tsx')
  assert.ok(!peek.includes('price?.fees'), 'event-peek does not render the fee line')
})

test('P1-010: Presented by links only when the organiser page gate passes', () => {
  const detail = read('./event-detail.ts')
  assert.ok(detail.includes("from '@/lib/public-promoter'"), 'lib/event-detail imports the public-promoter gate')
  assert.ok(detail.includes('isPublicPromoterProfile({'), 'the payload computes publicProfile with isPublicPromoterProfile')
  assert.ok(detail.includes('publicProfile:'), 'the promoter block carries publicProfile')
  assert.ok(detail.includes('publicListingFilter()'), 'the published count uses the gate\u2019s own listing filter')
  // Fix round (red review 3.1, CRITICAL): the published count must be
  // the LAST element of queryEventCore's Promise.all, matching
  // promoterPublished LAST in the destructuring. Pin the relative
  // positions, not just the presence of the strings, so an insertion
  // in the wrong slot fails this suite.
  const allStart = detail.indexOf('const [tiers, duplicateTarget, fieldSources: schoolRow ? null : fieldSources, showingSiblings, promoterPublished] = await Promise.all([')
  assert.ok(allStart >= 0, 'the five-way destructuring is present in array order')
  const pos = (needle: string) => detail.indexOf(needle, allStart)
  assert.ok(pos('activeTierMap([event.id])') < pos('prisma.event.findUnique'), 'tiers binds first')
  assert.ok(pos('prisma.event.findUnique') < pos('contributedFieldSources(event.id, event.source)'), 'duplicateTarget binds second')
  assert.ok(pos('contributedFieldSources(event.id, event.source)') < pos('status: { not: \'CANCELLED\' }'), 'fieldSources binds third, before the siblings query')
  assert.ok(pos('status: { not: \'CANCELLED\' }') < pos('prisma.event.count'), 'showingSiblings binds fourth, before the count')
  assert.ok(pos('prisma.event.count') > pos('status: { not: \'CANCELLED\' }'), 'promoterPublished (the count) binds last')
  const client = read('../app/events/[id]/_components/event-detail-client.tsx')
  assert.ok(client.includes('event.promoter.publicProfile ? <Link'), 'the client links Presented by only when publicProfile is true')
  // The 404 gate itself is untouched.
  const gate = read('../app/organisers/[id]/page.tsx')
  assert.ok(gate.includes('isPublicPromoterProfile({'), 'the organiser page still enforces its gate')
  assert.ok(gate.includes('notFound()'), 'the organiser page still 404s when the gate fails')
})
