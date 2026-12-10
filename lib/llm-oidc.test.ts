import assert from 'node:assert/strict'
import { test } from 'node:test'
import { llmConfiguredAsync } from './llm'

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
