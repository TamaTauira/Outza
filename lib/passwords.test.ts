import assert from 'node:assert/strict'
import { test } from 'node:test'
import { passwordError } from './passwords'

test('a dictionary password is rejected and a mixed one is kept', () => {
  assert.match(passwordError('password') ?? '', /common/)
  assert.match(passwordError('short1') ?? '', /8 characters/)
  assert.match(passwordError('longpassword') ?? '', /number/)
  assert.equal(passwordError('river-lamp-42'), null)
})

test('new passwords are capped at 72 bytes, the bcrypt read limit', () => {
  // Exactly 72 bytes passes; 73 does not, however it is composed.
  assert.equal(passwordError(`${'a'.repeat(70)}12`), null)
  assert.match(passwordError(`${'a'.repeat(71)}12`) ?? '', /too long/)
  // Multibyte characters count for their UTF-8 bytes: 36 two-byte
  // characters plus a digit pair is 74 bytes in 38 characters.
  assert.match(passwordError(`${'é'.repeat(36)}12`) ?? '', /too long/)
  assert.equal(passwordError(`a${'é'.repeat(34)}12`), null)
})

test('new passwords may not carry a NUL byte', () => {
  assert.match(passwordError('river\0lamp-42') ?? '', /cannot be used/)
  assert.match(passwordError('\0river-lamp-42') ?? '', /cannot be used/)
})
