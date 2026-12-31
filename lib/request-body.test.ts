import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readJsonBodyCapped } from './request-body'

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
