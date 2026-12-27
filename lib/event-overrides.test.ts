import assert from 'node:assert/strict'
import { test } from 'node:test'
import { columnPatch, DOCUMENTED_EVENT_STATUSES, normaliseEventStatus } from './event-overrides'
import { liveListingForMovedMail } from './promoter-listing'

/**
 * P1-028 regression tests.
 *
 * The promoter PATCH route (app/api/promoter/events/[id]/route.ts) has
 * no route-level test harness — the repo's tests are pure-function
 * tests under lib/ — so the route's moved-event (C7) gate is exercised
 * through the exact predicate the route now calls,
 * liveListingForMovedMail, with the route's remaining conditions
 * (movedDay / movedTime / listingAlreadyOver) unchanged at the call
 * site. The route's notify condition is:
 *   liveListingForMovedMail(ev) && (movedDay || movedTime) && !listingAlreadyOver(listing)
 * so for an edit whose date genuinely changed (movedDay true) on a
 * listing that has not ended, the predicate alone decides whether
 * notifyEventMoved is called.
 */

const live = {
  hidden: false,
  deletedAt: null,
  moderationStatus: null,
  approvalState: null,
  status: 'SCHEDULED',
}

test('P1-028: a re-published listing (stored status PUBLISHED) passes the moved-mail gate', () => {
  // The fixture event of the 27 Dec reproof: re-published via the
  // manage panel, stored status PUBLISHED, live in every other respect.
  // Before the fix the gate rejected it and notifyEventMoved was never
  // called, while the date edit persisted.
  assert.equal(liveListingForMovedMail({ ...live, status: 'PUBLISHED' }), true)
  assert.equal(liveListingForMovedMail({ ...live, status: 'PUBLISHED', approvalState: 'APPROVED' }), true)
})

test('the documented live statuses still pass the moved-mail gate', () => {
  assert.equal(liveListingForMovedMail({ ...live, status: 'SCHEDULED' }), true)
  assert.equal(liveListingForMovedMail({ ...live, status: 'RESCHEDULED' }), true)
})

test('a cancelled listing edit must not send a moved mail', () => {
  assert.equal(liveListingForMovedMail({ ...live, status: 'CANCELLED' }), false)
})

test('postponed and sold-out listings stay outside the moved-mail gate, as before', () => {
  assert.equal(liveListingForMovedMail({ ...live, status: 'POSTPONED' }), false)
  assert.equal(liveListingForMovedMail({ ...live, status: 'SOLD_OUT' }), false)
})

test('every other gate conjunct is preserved', () => {
  assert.equal(liveListingForMovedMail({ ...live, status: 'PUBLISHED', hidden: true }), false)
  assert.equal(liveListingForMovedMail({ ...live, status: 'PUBLISHED', deletedAt: new Date() }), false)
  assert.equal(liveListingForMovedMail({ ...live, status: 'PUBLISHED', moderationStatus: 'review' }), false)
  assert.equal(liveListingForMovedMail({ ...live, status: 'PUBLISHED', moderationStatus: 'hidden' }), false)
  assert.equal(liveListingForMovedMail({ ...live, status: 'PUBLISHED', approvalState: 'PENDING' }), false)
})

test('P1-028: the overrides writer stores SCHEDULED when the panel sends PUBLISHED', () => {
  assert.equal(normaliseEventStatus('PUBLISHED'), 'SCHEDULED')
  assert.equal(normaliseEventStatus('published'), 'SCHEDULED')
})

test('the overrides writer passes each documented status through unchanged, named literally', () => {
  // The documented set is pinned by naming the five literals here, not by
  // iterating DOCUMENTED_EVENT_STATUSES — a wrong constant must fail this.
  assert.equal(normaliseEventStatus('SCHEDULED'), 'SCHEDULED')
  assert.equal(normaliseEventStatus('CANCELLED'), 'CANCELLED')
  assert.equal(normaliseEventStatus('POSTPONED'), 'POSTPONED')
  assert.equal(normaliseEventStatus('RESCHEDULED'), 'RESCHEDULED')
  assert.equal(normaliseEventStatus('SOLD_OUT'), 'SOLD_OUT')
})

test('case/whitespace variants are NOT canonicalised to a mailer-active status', () => {
  // B.1: canonicalising 'cancelled' to 'CANCELLED' would newly fire the
  // status-change mailer (C6 mail to all savers, saved-row deletion and
  // the LISTING_CANCELLED dedupe slot) where the pre-normalisation
  // verbatim store sent nothing. Every non-exact value maps to
  // SCHEDULED, a target the mailer sends nothing for.
  for (const value of ['cancelled', ' cancelled ', 'CANCELED', 'postponed', 'rescheduled', 'sold_out']) {
    assert.equal(normaliseEventStatus(value), 'SCHEDULED', `${value} must map to SCHEDULED`)
  }
})

test('the overrides writer can never store an undocumented status', () => {
  for (const value of ['LIVE', 'ACTIVE', 'DRAFT', 'FOO', '', '   ', null, undefined]) {
    const stored = normaliseEventStatus(value as string | null | undefined)
    assert.ok((DOCUMENTED_EVENT_STATUSES as readonly string[]).includes(stored), `${String(value)} -> ${stored}`)
    assert.equal(stored, 'SCHEDULED')
  }
})

test('columnPatch wiring: the Event column receives the normalised status', () => {
  // Pins the actual wiring (columnPatch is where saveOverrides,
  // restoreOverride and venue corrections write the Event column):
  // deleting the normaliseEventStatus call from columnPatch must fail
  // these, even if the helper itself still works.
  const event = { status: 'SCHEDULED' } as unknown as Parameters<typeof columnPatch>[0]
  assert.deepEqual(columnPatch(event, 'status', 'PUBLISHED'), { status: 'SCHEDULED', statusSource: 'organiser' })
  assert.deepEqual(columnPatch(event, 'status', 'cancelled'), { status: 'SCHEDULED', statusSource: 'organiser' })
  assert.deepEqual(columnPatch(event, 'status', 'CANCELLED'), { status: 'CANCELLED', statusSource: 'organiser' })
})
