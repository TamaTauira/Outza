import assert from 'node:assert/strict'
import { test } from 'node:test'
import { llmConfiguredAsync, splitSystemMessages } from './llm'

const KEYS = ['AI_GATEWAY_API_KEY', 'VERCEL_OIDC_TOKEN'] as const

function scrubEnv() {
  const saved = KEYS.map((k) => [k, process.env[k]] as const)
  for (const k of KEYS) delete process.env[k]
  return () => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
}

test('async check is true when an AI Gateway API key is configured', async () => {
  const restore = scrubEnv()
  try {
    process.env.AI_GATEWAY_API_KEY = 'test-key'
    assert.equal(await llmConfiguredAsync(), true)
  } finally {
    restore()
  }
})

test('async check is true when an OIDC token is in the environment', async () => {
  const restore = scrubEnv()
  try {
    process.env.VERCEL_OIDC_TOKEN = 'test-token'
    assert.equal(await llmConfiguredAsync(), true)
  } finally {
    restore()
  }
})

test('async check reads as not configured — and never throws — with no credential source', async () => {
  const restore = scrubEnv()
  try {
    // No key and no env token. Outside a Vercel request the OIDC helper has
    // no token to give, so the check must come back false rather than throw.
    // (Inside a deployed function this same call resolves the request's
    // x-vercel-oidc-token header token instead.)
    assert.equal(await llmConfiguredAsync(), false)
  } finally {
    restore()
  }
})

test('system messages are split out for the instructions option', () => {
  const messages = [
    { role: 'system', content: 'Be terse.' },
    { role: 'user', content: 'Write the thing.' },
  ] as const
  const { system, rest } = splitSystemMessages([...messages])
  assert.equal(system, 'Be terse.')
  assert.deepEqual(rest, [{ role: 'user', content: 'Write the thing.' }])
})

test('multiple system messages join in order; other messages keep their order', () => {
  const { system, rest } = splitSystemMessages([
    { role: 'system', content: 'One.' },
    { role: 'user', content: 'First' },
    { role: 'system', content: 'Two.' },
    { role: 'assistant', content: 'Second' },
    { role: 'user', content: 'Third' },
  ])
  assert.equal(system, 'One.\n\nTwo.')
  assert.deepEqual(
    rest.map((m) => m.content),
    ['First', 'Second', 'Third'],
  )
})

test('a list with no system messages is returned untouched', () => {
  const messages = [{ role: 'user', content: 'Hello' }] as const
  const { system, rest } = splitSystemMessages([...messages])
  assert.equal(system, undefined)
  assert.deepEqual(rest, [{ role: 'user', content: 'Hello' }])
})

test('an all-system list is returned untouched (nothing left to send)', () => {
  const messages = [{ role: 'system', content: 'Only instructions' }] as const
  const { system, rest } = splitSystemMessages([...messages])
  assert.equal(system, undefined)
  assert.deepEqual(rest, [{ role: 'system', content: 'Only instructions' }])
})

test('a system message with non-text content leaves the list untouched', () => {
  const messages = [
    { role: 'system', content: [{ type: 'text', text: 'Parts' }] },
    { role: 'user', content: 'Hi' },
  ] as unknown as Parameters<typeof splitSystemMessages>[0]
  const { system, rest } = splitSystemMessages(messages)
  assert.equal(system, undefined)
  assert.equal(rest.length, 2)
})
