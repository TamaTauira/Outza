import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  APPLE_BODY_MAX_BYTES,
  FORGOT_BODY_MAX_BYTES,
  GOOGLE_BODY_MAX_BYTES,
  GOOGLE_LINK_BODY_MAX_BYTES,
  LOGIN_BODY_MAX_BYTES,
  LOGOUT_BODY_MAX_BYTES,
  PASSWORD_CHANGE_BODY_MAX_BYTES,
  REFRESH_BODY_MAX_BYTES,
  REGISTER_BODY_MAX_BYTES,
  RESET_BODY_MAX_BYTES,
  VERIFY_BODY_MAX_BYTES,
  readJsonBodyCapped,
} from './request-body'

function jsonRequest(body: string, headers: Record<string, string> = {}): Request {
  return new Request('https://example.com/api/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  })
}

test('a body within the cap parses', async () => {
  const result = await readJsonBodyCapped(jsonRequest('{"email":"a@b.co"}'), 1024)
  assert.deepEqual(result, { ok: true, value: { email: 'a@b.co' } })
})

test('a declared oversize is refused before the body is read', async () => {
  const result = await readJsonBodyCapped(
    jsonRequest('{"email":"a@b.co"}', { 'content-length': '99999' }),
    1024,
  )
  assert.deepEqual(result, { ok: false, tooLarge: true })
})

test('an undeclared oversize is stopped while streaming', async () => {
  const big = JSON.stringify({ email: `${'a'.repeat(5000)}@b.co` })
  const result = await readJsonBodyCapped(jsonRequest(big), 1024)
  assert.deepEqual(result, { ok: false, tooLarge: true })
})

test('malformed JSON is an ordinary refusal, not too-large', async () => {
  const result = await readJsonBodyCapped(jsonRequest('not json'), 1024)
  assert.deepEqual(result, { ok: false, tooLarge: false })
})

test('a JSON null parses as null for the schema to refuse', async () => {
  const result = await readJsonBodyCapped(jsonRequest('null'), 1024)
  assert.deepEqual(result, { ok: true, value: null })
})

test('every account-door cap fits its schema maxima and stays bounded', () => {
  // Schema maxima: forgot email 1024; password fields 1024 x3; Apple
  // token 8192 + nonce 512 + names; Google token 8192; register 16 KB.
  assert.ok(FORGOT_BODY_MAX_BYTES > 1024 && FORGOT_BODY_MAX_BYTES <= 16 * 1024)
  assert.ok(PASSWORD_CHANGE_BODY_MAX_BYTES > 3 * 1024 && PASSWORD_CHANGE_BODY_MAX_BYTES <= 32 * 1024)
  assert.ok(APPLE_BODY_MAX_BYTES > 8192 + 512 && APPLE_BODY_MAX_BYTES <= 32 * 1024)
  assert.ok(GOOGLE_BODY_MAX_BYTES > 8192 && GOOGLE_BODY_MAX_BYTES <= 32 * 1024)
  assert.equal(REGISTER_BODY_MAX_BYTES, 16 * 1024)
  assert.ok(LOGIN_BODY_MAX_BYTES > 2 * 1024 && LOGIN_BODY_MAX_BYTES <= 32 * 1024)
  assert.ok(RESET_BODY_MAX_BYTES > 512 + 1024 && RESET_BODY_MAX_BYTES <= 32 * 1024)
  assert.ok(VERIFY_BODY_MAX_BYTES > 512 && VERIFY_BODY_MAX_BYTES <= 16 * 1024)
  assert.ok(REFRESH_BODY_MAX_BYTES > 512 && REFRESH_BODY_MAX_BYTES <= 16 * 1024)
  assert.ok(LOGOUT_BODY_MAX_BYTES > 512 && LOGOUT_BODY_MAX_BYTES <= 16 * 1024)
  assert.ok(GOOGLE_LINK_BODY_MAX_BYTES > 64 && GOOGLE_LINK_BODY_MAX_BYTES <= 16 * 1024)
})
