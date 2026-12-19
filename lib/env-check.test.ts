import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { assertCriticalEnv, isProductionRuntime, validateCriticalEnv } from './env-check'

const CANARY = 'canary-secret-value-9f8e7d6c5b'

function completeEnv(): Record<string, string | undefined> {
  return {
    DATABASE_URL: 'postgres://user:pass@host.example/db',
    AUTH_SECRET: 'auth-secret-value-0123456789',
    CRON_SECRET: 'cron-secret-value-0123456789',
    OPS_DIGEST_SECRET: 'ops-digest-secret-0123456789',
  }
}

test('a complete env passes with no findings', () => {
  assert.deepEqual(validateCriticalEnv(completeEnv()), { missing: [], weak: [], shared: [] })
})

test('NEXTAUTH_SECRET alone satisfies the auth-secret requirement (documented alias)', () => {
  const env = completeEnv()
  delete env.AUTH_SECRET
  env.NEXTAUTH_SECRET = 'nextauth-secret-value-012345'
  assert.deepEqual(validateCriticalEnv(env), { missing: [], weak: [], shared: [] })
})

test('each required name missing is reported by name', () => {
  for (const name of ['DATABASE_URL', 'CRON_SECRET', 'OPS_DIGEST_SECRET']) {
    const env = completeEnv()
    delete env[name]
    const result = validateCriticalEnv(env)
    assert.ok(result.missing.includes(name), `${name} should be reported missing, got ${JSON.stringify(result)}`)
  }
  const noAuth = completeEnv()
  delete noAuth.AUTH_SECRET
  const result = validateCriticalEnv(noAuth)
  assert.ok(
    result.missing.some((entry) => entry.includes('AUTH_SECRET') && entry.includes('NEXTAUTH_SECRET')),
    `auth group should be reported missing, got ${JSON.stringify(result)}`,
  )
})

test('empty and whitespace-only values count as missing', () => {
  const env = completeEnv()
  env.CRON_SECRET = '   '
  assert.ok(validateCriticalEnv(env).missing.includes('CRON_SECRET'))
})

test('a short secret is reported weak, by name, at the Job 1 floor of 16', () => {
  const env = completeEnv()
  env.OPS_DIGEST_SECRET = 'short'
  const result = validateCriticalEnv(env)
  assert.deepEqual(result.weak, ['OPS_DIGEST_SECRET'])
  assert.deepEqual(result.missing, [])
})

test('distinct-purpose secrets sharing one value are reported as a name pair', () => {
  const env = completeEnv()
  env.OPS_DIGEST_SECRET = env.CRON_SECRET
  const result = validateCriticalEnv(env)
  assert.deepEqual(result.shared, ['CRON_SECRET+OPS_DIGEST_SECRET'])
  assert.ok(!JSON.stringify(result).includes(env.CRON_SECRET!), 'the shared value must never be reported')
})

test('production mode throws, naming variables and never values', () => {
  const env: Record<string, string | undefined> = {
    VERCEL_ENV: 'production',
    DATABASE_URL: 'postgres://user:pass@host.example/db',
    AUTH_SECRET: CANARY,
    // CRON_SECRET missing entirely; OPS_DIGEST_SECRET present but weak.
    OPS_DIGEST_SECRET: 'weak-canary-1',
  }
  let thrown: Error | undefined
  try {
    assertCriticalEnv(env)
  } catch (err) {
    thrown = err as Error
  }
  assert.ok(thrown, 'assertCriticalEnv must throw in production when the critical set is incomplete')
  assert.ok(thrown.message.includes('CRON_SECRET'), 'the missing name must be in the message')
  assert.ok(thrown.message.includes('OPS_DIGEST_SECRET'), 'the weak name must be in the message')
  assert.ok(!thrown.message.includes(CANARY), 'no env value may appear in the error message')
  assert.ok(!thrown.message.includes('weak-canary-1'), 'no env value may appear in the error message')
})

test('production mode passes silently on a complete env', () => {
  const env = { ...completeEnv(), VERCEL_ENV: 'production' }
  assert.deepEqual(assertCriticalEnv(env), { missing: [], weak: [], shared: [] })
})

test('non-production modes never throw, even with an empty env', () => {
  for (const vercelEnv of [undefined, 'preview', 'development']) {
    const env: Record<string, string | undefined> = { VERCEL_ENV: vercelEnv }
    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(' '))
    }
    try {
      const result = assertCriticalEnv(env)
      assert.ok(result.missing.length > 0, 'the findings are still reported outside production')
    } finally {
      console.warn = originalWarn
    }
    assert.equal(warnings.length, 1, 'exactly one warning is logged outside production')
    assert.ok(warnings[0].includes('CRON_SECRET'), 'the warning names the missing variables')
  }
})

test('isProductionRuntime is true only for VERCEL_ENV=production', () => {
  assert.equal(isProductionRuntime({ VERCEL_ENV: 'production' }), true)
  assert.equal(isProductionRuntime({ VERCEL_ENV: 'preview' }), false)
  assert.equal(isProductionRuntime({ VERCEL_ENV: 'development' }), false)
  assert.equal(isProductionRuntime({}), false)
  // NODE_ENV alone must never arm the throw: CI and local production
  // builds run with NODE_ENV=production and no Vercel env marker.
  assert.equal(isProductionRuntime({ NODE_ENV: 'production' }), false)
})

test('wiring pin: instrumentation register() invokes the boot check', () => {
  const source = readFileSync(new URL('../instrumentation.ts', import.meta.url), 'utf8')
  assert.ok(source.includes("from '@/lib/env-check'"), 'instrumentation.ts must import the env check')
  assert.ok(/assertCriticalEnv\(\)/.test(source), 'instrumentation.ts must call assertCriticalEnv()')
  // The call must sit before the scheduler gate's early return, or it
  // would never run on Vercel (where the in-process scheduler is off).
  const callAt = source.indexOf('assertCriticalEnv()')
  const gateAt = source.indexOf('inProcessSchedulerEnabled(process.env)')
  assert.ok(gateAt === -1 || callAt < gateAt, 'assertCriticalEnv() must run before the scheduler gate return')
})
