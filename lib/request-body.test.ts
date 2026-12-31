import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  APPLE_BODY_MAX_BYTES,
  BIRTH_YEAR_BODY_MAX_BYTES,
  CLOSE_BODY_MAX_BYTES,
  FOLLOWS_BODY_MAX_BYTES,
  LEGAL_ACCEPT_BODY_MAX_BYTES,
  PROFILE_BODY_MAX_BYTES,
  REACTION_BODY_MAX_BYTES,
  SAVED_BODY_MAX_BYTES,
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
  salvageJsonStringField,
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

test('a declared oversize is refused with only the bounded prefix read', async () => {
  const big = JSON.stringify({ refreshToken: 'tok_abc12345', pad: 'x'.repeat(5000) })
  const result = await readJsonBodyCapped(jsonRequest(big, { 'content-length': '99999' }), 1024)
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.tooLarge, true)
    assert.equal(result.empty, false)
    assert.equal(result.prefix.length, 1024, 'prefix is exactly the cap, never the whole body')
    assert.equal(salvageJsonStringField(result.prefix, 'refreshToken', 512), 'tok_abc12345')
  }
})

test('an undeclared oversize is stopped while streaming', async () => {
  const big = JSON.stringify({ email: `${'a'.repeat(5000)}@b.co` })
  const result = await readJsonBodyCapped(jsonRequest(big), 1024)
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.tooLarge, true)
    assert.equal(result.prefix.length, 1024)
  }
})

test('malformed JSON is an ordinary refusal, not too-large; empty is its own verdict', async () => {
  const malformed = await readJsonBodyCapped(jsonRequest('not json'), 1024)
  assert.deepEqual(malformed, { ok: false, tooLarge: false, empty: false, prefix: 'not json' })
  const empty = await readJsonBodyCapped(jsonRequest(''), 1024)
  assert.deepEqual(empty, { ok: false, tooLarge: false, empty: true, prefix: '' })
  const blank = await readJsonBodyCapped(jsonRequest('  \n '), 1024)
  assert.equal(blank.ok, false)
  if (!blank.ok) assert.equal(blank.empty, true)
})

test('salvage only returns a plausible token inside the bound', () => {
  assert.equal(salvageJsonStringField('{"refreshToken":"abc"}', 'refreshToken', 512), null, 'too short')
  assert.equal(salvageJsonStringField('{"refreshToken":"has space in it ok"}', 'refreshToken', 512), null)
  assert.equal(salvageJsonStringField('{"other":"tok_abc12345"}', 'refreshToken', 512), null)
  assert.equal(
    salvageJsonStringField(`{"refreshToken":"${'a'.repeat(600)}"}`, 'refreshToken', 512),
    null,
    'over the length bound is not salvaged',
  )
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
  assert.ok(CLOSE_BODY_MAX_BYTES > 1024 && CLOSE_BODY_MAX_BYTES <= 16 * 1024)
  assert.ok(BIRTH_YEAR_BODY_MAX_BYTES > 64 && BIRTH_YEAR_BODY_MAX_BYTES <= 16 * 1024)
  assert.ok(PROFILE_BODY_MAX_BYTES > 4096 && PROFILE_BODY_MAX_BYTES <= 64 * 1024)
  assert.ok(LEGAL_ACCEPT_BODY_MAX_BYTES > 64 && LEGAL_ACCEPT_BODY_MAX_BYTES <= 16 * 1024)
  assert.ok(SAVED_BODY_MAX_BYTES > 256 && SAVED_BODY_MAX_BYTES <= 16 * 1024)
  assert.ok(FOLLOWS_BODY_MAX_BYTES > 256 && FOLLOWS_BODY_MAX_BYTES <= 16 * 1024)
  assert.ok(REACTION_BODY_MAX_BYTES > 64 && REACTION_BODY_MAX_BYTES <= 16 * 1024)
})
