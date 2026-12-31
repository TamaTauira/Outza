import assert from 'node:assert/strict'
import test from 'node:test'
import { NOT_CANCELLED_STATUS_WHERE, PUBLIC_EVENT_AND } from './community-shared'
import { firstListingHoldApplies, priorLiveListingWhere } from './promoter-listing'

// First-listing hold (RT-C39): only a real publish action with zero
// previously-live listings is held. The string 'true' must not count —
// the routes have always required the JSON boolean.
test('firstListingHoldApplies holds only a first publish', () => {
  assert.equal(firstListingHoldApplies(true, 0), true)
  assert.equal(firstListingHoldApplies(true, 1), false)
  assert.equal(firstListingHoldApplies(true, 7), false)
  assert.equal(firstListingHoldApplies(true, -1), false)
  assert.equal(firstListingHoldApplies(false, 0), false)
  assert.equal(firstListingHoldApplies(undefined, 0), false)
  assert.equal(firstListingHoldApplies('true', 0), false)
})

// The prior-live count must match the board's own definition of public,
// by construction: PUBLIC_EVENT_AND (not deleted, not hidden, moderation
// clear, approval clear, title not held back) plus the board query's
// not-cancelled and not-duplicate-linked arms. A cancelled or
// duplicate-linked row — e.g. one picked up through an event claim —
// was never public and must never exempt an account from the hold. The
// deepEqual is on the whole filter, so dropping or weakening any arm
// fails here.
test('priorLiveListingWhere is the board public definition scoped to the promoter', () => {
  const where = priorLiveListingWhere('promoter-1')
  assert.deepEqual(where, {
    promoterId: 'promoter-1',
    duplicateOfId: null,
    AND: [...PUBLIC_EVENT_AND, NOT_CANCELLED_STATUS_WHERE], // red796 H-B: compound-cancelled excluded, not just exact
  })
})

test('priorLiveListingWhere excludes the listing being published when asked', () => {
  const where = priorLiveListingWhere('promoter-1', 'event-9')
  assert.deepEqual(where.id, { not: 'event-9' })
  assert.equal('id' in priorLiveListingWhere('promoter-1'), false)
})
