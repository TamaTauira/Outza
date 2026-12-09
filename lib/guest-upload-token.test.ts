import assert from 'node:assert/strict'
import test from 'node:test'
import { hashGuestUploadToken } from './guest-upload-token'

test('the stored hash is deterministic for one token and differs across tokens', () => {
  const a = 'a'.repeat(64)
  const b = 'b'.repeat(64)
  assert.equal(hashGuestUploadToken(a), hashGuestUploadToken(a))
  assert.notEqual(hashGuestUploadToken(a), hashGuestUploadToken(b))
})

test('the stored value is a hash, never the token itself', () => {
  const token = 'c'.repeat(64)
  const stored = hashGuestUploadToken(token)
  assert.notEqual(stored, token)
  assert.match(stored, /^[0-9a-f]{64}$/)
})
