import assert from 'node:assert/strict'
import { test } from 'node:test'
import { digestTokenSecretConfigured, newDigestToken, signDigestToken, verifyDigestToken } from './tokens'

const CRON = 'cron-secret-value-0123456789'
const OPS = 'ops-digest-secret-0123456789'

function withEnv(values: Record<string, string | undefined>, run: () => void) {
  const previous: Record<string, string | undefined> = {}
  for (const name of Object.keys(values)) {
    previous[name] = process.env[name]
    if (values[name] === undefined) delete process.env[name]
    else process.env[name] = values[name]
  }
  try {
    run()
  } finally {
    for (const name of Object.keys(values)) {
      if (previous[name] === undefined) delete process.env[name]
      else process.env[name] = previous[name]
    }
  }
}

test('ops tokens fail closed when OPS_DIGEST_SECRET is unset, even with CRON_SECRET set', () => {
  withEnv({ OPS_DIGEST_SECRET: undefined, CRON_SECRET: CRON }, () => {
    assert.equal(digestTokenSecretConfigured(), false)
    // Signing refuses: no silent fallback to the cron secret as the HMAC key.
    assert.throws(() => signDigestToken({ itemId: 'item-1', action: 'approve', exp: Date.now() + 60_000, nonce: 'nonce-12345678' }), /OPS_DIGEST_SECRET/)
    assert.throws(() => newDigestToken('item-1', 'approve'), /OPS_DIGEST_SECRET/)
    // Verification refuses too: a token signed with the cron secret (the old
    // fallback key) does not verify once the fallback is gone.
    const forged = signDigestToken({ itemId: 'item-1', action: 'approve', exp: Date.now() + 60_000, nonce: 'nonce-12345678' }, CRON)
    assert.deepEqual(verifyDigestToken(forged), { ok: false, reason: 'unconfigured' })
  })
})

test('ops tokens sign and verify with OPS_DIGEST_SECRET alone (no CRON_SECRET)', () => {
  withEnv({ OPS_DIGEST_SECRET: OPS, CRON_SECRET: undefined }, () => {
    assert.equal(digestTokenSecretConfigured(), true)
    const now = Date.now()
    const { token } = newDigestToken('item-2', 'decline', now)
    const checked = verifyDigestToken(token, now + 1000)
    assert.equal(checked.ok, true)
    // A token keyed by the cron secret is not accepted under the ops key.
    const cronKeyed = signDigestToken({ itemId: 'item-2', action: 'decline', exp: now + 60_000, nonce: 'nonce-12345678' }, CRON)
    assert.equal(verifyDigestToken(cronKeyed, now + 1000).ok, false)
  })
})
