import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  VERIFY_BANNER_EVENT_ID,
  VERIFY_BANNER_KIND,
  consumerVerifyBannerVisible,
} from './verify-banner'

test('the dismissal marker is account-scoped and cannot collide with reminder markers', () => {
  assert.equal(VERIFY_BANNER_EVENT_ID, 'account')
  assert.notEqual(VERIFY_BANNER_KIND, 'REMINDER')
  assert.notEqual(VERIFY_BANNER_KIND, 'REMINDER-ARM')
  assert.notEqual(VERIFY_BANNER_KIND, 'REMINDER-OFF')
})

test('a verified account never sees the consumer banner', () => {
  assert.equal(consumerVerifyBannerVisible({ verified: true, dismissed: false, savedCount: 3 }), false)
  assert.equal(consumerVerifyBannerVisible({ verified: true, dismissed: true, savedCount: 3 }), false)
})

test('a dismissal hides the consumer banner even with saves', () => {
  assert.equal(consumerVerifyBannerVisible({ verified: false, dismissed: true, savedCount: 1 }), false)
  assert.equal(consumerVerifyBannerVisible({ verified: false, dismissed: true, savedCount: 0 }), false)
})

test('the consumer banner never renders over the Ask overlay', () => {
  assert.equal(consumerVerifyBannerVisible({ verified: false, dismissed: false, savedCount: 3, askOpen: true }), false)
  assert.equal(consumerVerifyBannerVisible({ verified: false, dismissed: false, savedCount: 3, askOpen: false }), true)
  assert.equal(consumerVerifyBannerVisible({ verified: false, dismissed: false, savedCount: 3 }), true)
})

test('the consumer banner waits for a first save (R-54) when not dismissed', () => {
  assert.equal(consumerVerifyBannerVisible({ verified: false, dismissed: false, savedCount: 0 }), false)
  assert.equal(consumerVerifyBannerVisible({ verified: false, dismissed: false, savedCount: 1 }), true)
  assert.equal(consumerVerifyBannerVisible({ verified: false, dismissed: false, savedCount: 12 }), true)
})
