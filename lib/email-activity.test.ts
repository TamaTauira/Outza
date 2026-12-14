import assert from 'node:assert/strict'
import test from 'node:test'
import { emailActivityAllowed, emailActivityDefault } from './email-activity'
import { plainEmailUrl } from './newsletter/links'

test('Australia defaults email activity on for an adult; EU, UK and unknown default off', () => {
  assert.equal(emailActivityDefault('AU', 1990), true)
  assert.equal(emailActivityDefault('au', 1990), true)
  assert.equal(emailActivityDefault('DE', 1990), false)
  assert.equal(emailActivityDefault('GB', 1990), false)
  assert.equal(emailActivityDefault('UK', 1990), false)
  assert.equal(emailActivityDefault('NO', 1990), false)
  assert.equal(emailActivityDefault('US', 1990), false)
  assert.equal(emailActivityDefault(null, 1990), false)
  assert.equal(emailActivityDefault('', 1990), false)
  assert.equal(emailActivityAllowed(true, 1990), true)
  assert.equal(emailActivityAllowed(false, 1990), false)
  assert.equal(emailActivityAllowed(undefined, 1990), false)
})

test('email activity is never on for a child or an unascertained age (Children’s Code P0)', () => {
  assert.equal(emailActivityDefault('AU', 2015), false)
  assert.equal(emailActivityDefault('AU', null), false)
  assert.equal(emailActivityDefault('AU', undefined), false)
  assert.equal(emailActivityAllowed(true, 2015), false)
  assert.equal(emailActivityAllowed(true, null), false)
  assert.equal(emailActivityAllowed(true, undefined), false)
})

test('opted-out email links skip the click logger and can still carry campaign tags', () => {
  const ctx = { sendId: 'send1', edition: 'weekly', issueDate: '2026-11-18', city: 'Sydney' }
  const plain = plainEmailUrl(ctx, 'hero', 'detail', 'evt1')
  assert.equal(plain.includes('/api/nl/c'), false)
  assert.match(plain, /\/events\/evt1/)
  assert.match(plain, /utm_medium=email/)
})
