import assert from 'node:assert/strict'
import test from 'node:test'
import { firstListingHoldApplies, priorLiveListingWhere } from './promoter-listing'

test('first-listing hold bites only on a publish with no previously-live listing', () => {
  assert.equal(firstListingHoldApplies(true, 0), true)
  assert.equal(firstListingHoldApplies(true, 1), false)
  assert.equal(firstListingHoldApplies(true, 12), false)
  // Saving a draft never holds: drafts are already off the board, and
  // the hold is applied when the draft is published instead.
  assert.equal(firstListingHoldApplies(false, 0), false)
  assert.equal(firstListingHoldApplies(undefined, 0), false)
  // The publish flag is the JSON boolean, matching listingHiddenOnCreate:
  // a truthy string is not a publish.
  assert.equal(firstListingHoldApplies('true', 0), false)
})

test('prior-live filter counts only listings that are or were on the board', () => {
  const where = priorLiveListingWhere('promoter-1')
  assert.equal(where.promoterId, 'promoter-1')
  assert.equal(where.deletedAt, null)
  assert.equal(where.hidden, false)
  assert.equal('id' in where, false)
  const [moderation, approval] = where.AND
  // Null moderation status is an older public row; only an explicit
  // review/hidden hold keeps a listing from counting as live.
  assert.deepEqual(moderation, { OR: [{ moderationStatus: null }, { moderationStatus: { notIn: ['review', 'hidden'] } }] })
  assert.deepEqual(approval, { OR: [{ approvalState: null }, { approvalState: 'APPROVED' }] })
})

test('prior-live filter can exclude the listing being published', () => {
  const where = priorLiveListingWhere('promoter-1', 'event-9')
  assert.deepEqual(where.id, { not: 'event-9' })
})
