import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SHARE_LINK_NOT_PUBLIC_ERROR, shareLinkMintBlock } from './share-link-mint'

const live = {
  title: 'Harbour Lights Live',
  deletedAt: null,
  approvalState: 'APPROVED',
  hidden: false,
  moderationStatus: null,
  status: 'SCHEDULED',
  duplicateOfId: null,
}

test('a live public listing may mint', () => {
  assert.equal(shareLinkMintBlock(live), null)
})

test('non-public arms refuse with the reason', () => {
  for (const row of [
    { ...live, hidden: true },
    { ...live, moderationStatus: 'review' },
    { ...live, moderationStatus: 'hidden' },
    { ...live, approvalState: 'PENDING' },
    { ...live, deletedAt: new Date() },
    // Held-back QA fixture title — the audited /s/lxofhwrb case.
    { ...live, title: 'QA TEST — email flow check, not a real listing' },
  ]) {
    assert.equal(shareLinkMintBlock(row), SHARE_LINK_NOT_PUBLIC_ERROR)
  }
  assert.equal(shareLinkMintBlock(null), SHARE_LINK_NOT_PUBLIC_ERROR)
  assert.equal(shareLinkMintBlock(undefined), SHARE_LINK_NOT_PUBLIC_ERROR)
})

test('cancelled-but-otherwise-public may mint; cancelled and held refuses', () => {
  assert.equal(shareLinkMintBlock({ ...live, status: 'CANCELLED' }), null)
  assert.equal(
    shareLinkMintBlock({ ...live, status: 'CANCELLED', hidden: true }),
    SHARE_LINK_NOT_PUBLIC_ERROR,
  )
})

test('duplicate copies defer to the route door check', () => {
  assert.equal(shareLinkMintBlock({ ...live, duplicateOfId: 'canonical-id' }), null)
})
