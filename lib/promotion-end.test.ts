import assert from 'node:assert/strict'
import test from 'node:test'
import { endCampaignConfirm, endCampaignMessage } from './promotion-end'

test('ending a test-mode campaign says nothing was charged', () => {
  // Audit v3 C5: the copy no longer says "Test mode" — it states the
  // consequence (no charge, no refund) without the test framing.
  assert.match(endCampaignMessage(['test', 'test']), /No card was charged/)
  assert.doesNotMatch(endCampaignMessage(['test', 'test']), /Test mode/)
  assert.match(endCampaignConfirm('Spotlight', true), /nothing is refunded/)
})

test('ending a card campaign does not promise a refund', () => {
  assert.match(endCampaignMessage(['stripe']), /not sent from here/)
  assert.doesNotMatch(endCampaignMessage(['test', 'stripe']), /Test mode/)
})
