import assert from 'node:assert/strict'
import { test } from 'node:test'
import { attemptSignOut } from './sign-out'

const fast = { retryDelayMs: 0, timeoutMs: 50 }

test('a successful sign-out is attempted once and reports no failure', async () => {
  let calls = 0
  let failures = 0
  const ok = await attemptSignOut(
    async () => { calls += 1 },
    '/',
    () => { failures += 1 },
    fast,
  )
  assert.equal(ok, true)
  assert.equal(calls, 1)
  assert.equal(failures, 0)
})

test('a rejected first attempt is retried and can succeed', async () => {
  let calls = 0
  let failures = 0
  const ok = await attemptSignOut(
    async () => {
      calls += 1
      if (calls === 1) throw new Error('network drop')
    },
    '/promoters',
    () => { failures += 1 },
    fast,
  )
  assert.equal(ok, true)
  assert.equal(calls, 2)
  assert.equal(failures, 0)
})

test('when every attempt rejects, the failure notice fires exactly once', async () => {
  let calls = 0
  let failures = 0
  const ok = await attemptSignOut(
    async () => { calls += 1; throw new Error('still down') },
    '/',
    () => { failures += 1 },
    fast,
  )
  assert.equal(ok, false)
  assert.equal(calls, 2)
  assert.equal(failures, 1)
})

test('a hung attempt times out and the retry can still succeed', async () => {
  let calls = 0
  const ok = await attemptSignOut(
    async () => {
      calls += 1
      if (calls === 1) await new Promise(() => {})
    },
    '/',
    () => { throw new Error('failure notice should not fire') },
    fast,
  )
  assert.equal(ok, true)
  assert.equal(calls, 2)
})

