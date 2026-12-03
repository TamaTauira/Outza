import assert from 'node:assert/strict'
import test from 'node:test'
import { endCampaignConfirm, endCampaignMessage } from './promotion-end'

test('ending an unpaid campaign says nothing was charged, without test wording', () => {
  assert.match(endCampaignMessage(['test', 'test']), /No card was charged/)
  assert.doesNotMatch(endCampaignMessage(['test', 'test']), /test mode/i)
  assert.match(endCampaignConfirm('Spotlight', true), /nothing is refunded/)
  assert.doesNotMatch(endCampaignConfirm('Spotlight', true), /test mode/i)
})

test('ending a card campaign does not promise a refund', () => {
  assert.match(endCampaignMessage(['stripe']), /not sent from here/)
  assert.doesNotMatch(endCampaignMessage(['test', 'stripe']), /test mode/i)
})
