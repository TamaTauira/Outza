import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { assertCriticalEnv, isProductionRuntime, validateCriticalEnv } from './env-check'

const CANARY = 'canary-secret-value-9f8e7d6c5b'
const WARN_CANARY = 'canary-warn-1'

function completeEnv(): Record<string, string | undefined> {
  return {
    DATABASE_URL: 'postgres://user:pass@host.example/db',
    AUTH_SECRET: 'auth-secret-value-0123456789',
    CRON_SECRET: 'cron-secret-value-0123456789',
    OPS_DIGEST_SECRET: 'ops-digest-secret-0123456789',
  }
}

function captureConsole<T>(fn: () => T): { result: T; warns: string[]; errors: string[] } {
  const warns: string[] = []
  const errors: string[] = []
  const originalWarn = console.warn
  const originalError = console.error
  console.warn = (...args: unknown[]) => {
    warns.push(args.map(String).join(' '))
  }
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(' '))
  }
  try {
    return { result: fn(), warns, errors }
  } finally {
    console.warn = originalWarn
    console.error = originalError
  }
}

test('a complete env passes with no findings in either tier', () => {
  assert.deepEqual(validateCriticalEnv(completeEnv()), { fatal: [], warnings: [] })
})

test('NEXTAUTH_SECRET alone satisfies the auth-secret requirement (documented alias)', () => {
  const env = completeEnv()
  delete env.AUTH_SECRET
  env.NEXTAUTH_SECRET = 'nextauth-secret-value-012345'
  assert.deepEqual(validateCriticalEnv(env), { fatal: [], warnings: [] })
})

test('each fatal condition is reported by name in the fatal tier', () => {
  for (const name of ['DATABASE_URL', 'CRON_SECRET', 'OPS_DIGEST_SECRET']) {
    const env = completeEnv()
    delete env[name]
    const result = validateCriticalEnv(env)
    assert.ok(result.fatal.includes(name), `${name} missing should be fatal, got ${JSON.stringify(result)}`)
    assert.deepEqual(result.warnings, [])
  }
  const noAuth = completeEnv()
  delete noAuth.AUTH_SECRET
  const result = validateCriticalEnv(noAuth)
  assert.ok(
    result.fatal.some((entry) => entry.includes('AUTH_SECRET') && entry.includes('NEXTAUTH_SECRET')),
    `auth group missing should be fatal, got ${JSON.stringify(result)}`,
  )
})

test('empty and whitespace-only values count as missing (fatal)', () => {
  const env = completeEnv()
  env.CRON_SECRET = '   '
  assert.ok(validateCriticalEnv(env).fatal.includes('CRON_SECRET'))
})

test('a short CRON_SECRET is fatal: its floor is proven at its use site', () => {
  const env = completeEnv()
  env.CRON_SECRET = 'short'
  const result = validateCriticalEnv(env)
  assert.deepEqual(result.fatal, ['CRON_SECRET'])
  assert.deepEqual(result.warnings, [])
})

test('a missing OPS_DIGEST_SECRET is named exactly once in the fatal list', () => {
  const env = completeEnv()
  delete env.OPS_DIGEST_SECRET
  assert.deepEqual(validateCriticalEnv(env).fatal, ['OPS_DIGEST_SECRET'])
})

test('a short OPS_DIGEST_SECRET is fatal: its length was proven in production logs on 19 Dec 2026', () => {
  const env = completeEnv()
  env.OPS_DIGEST_SECRET = 'short'
  const result = validateCriticalEnv(env)
  assert.deepEqual(result.fatal, ['OPS_DIGEST_SECRET'])
  assert.deepEqual(result.warnings, [])
})

test('auth weakness is fatal and assessed on the strongest present alias', () => {
  // One present alias, short: the group is weak.
  const single = completeEnv()
  single.AUTH_SECRET = 'short'
  assert.deepEqual(validateCriticalEnv(single).fatal, ['AUTH_SECRET/NEXTAUTH_SECRET'])
  assert.deepEqual(validateCriticalEnv(single).warnings, [])

  // Both aliases short: the group is weak.
  const bothShort = completeEnv()
  bothShort.AUTH_SECRET = 'short-a'
  bothShort.NEXTAUTH_SECRET = 'short-b'
  assert.deepEqual(validateCriticalEnv(bothShort).fatal, ['AUTH_SECRET/NEXTAUTH_SECRET'])
  assert.deepEqual(validateCriticalEnv(bothShort).warnings, [])

  // AUTH_SECRET short + NEXTAUTH_SECRET strong: the strongest alias is
  // at the floor, so there is no weak report at all.
  const mixed = completeEnv()
  mixed.AUTH_SECRET = 'short'
  mixed.NEXTAUTH_SECRET = 'nextauth-secret-value-012345'
  assert.deepEqual(validateCriticalEnv(mixed), { fatal: [], warnings: [] })

  // The mirror image (strong AUTH_SECRET, short NEXTAUTH_SECRET) is
  // likewise not weak.
  const mixedMirror = completeEnv()
  mixedMirror.NEXTAUTH_SECRET = 'short'
  assert.deepEqual(validateCriticalEnv(mixedMirror), { fatal: [], warnings: [] })
})

test('distinct-purpose secrets sharing one value are a warning pair, names only', () => {
  const env = completeEnv()
  env.OPS_DIGEST_SECRET = env.CRON_SECRET
  const result = validateCriticalEnv(env)
  assert.deepEqual(result.fatal, [])
  assert.deepEqual(result.warnings, ['CRON_SECRET+OPS_DIGEST_SECRET'])
  assert.ok(!JSON.stringify(result).includes(env.CRON_SECRET!), 'the shared value must never be reported')
})

test('shared check catches NEXTAUTH_SECRET == CRON_SECRET even when AUTH_SECRET is also set and distinct', () => {
  const env = completeEnv()
  env.NEXTAUTH_SECRET = env.CRON_SECRET
  const result = validateCriticalEnv(env)
  assert.deepEqual(result.fatal, [])
  assert.deepEqual(result.warnings, ['CRON_SECRET+NEXTAUTH_SECRET'])
})

test('production mode throws for each fatal condition, naming variables and never values', () => {
  const cases: { mutate: (env: Record<string, string | undefined>) => void; named: string }[] = [
    { mutate: (env) => delete env.DATABASE_URL, named: 'DATABASE_URL' },
    { mutate: (env) => delete env.CRON_SECRET, named: 'CRON_SECRET' },
    {
      mutate: (env) => {
        env.CRON_SECRET = 'short'
      },
      named: 'CRON_SECRET',
    },
    { mutate: (env) => delete env.OPS_DIGEST_SECRET, named: 'OPS_DIGEST_SECRET' },
    { mutate: (env) => delete env.AUTH_SECRET, named: 'AUTH_SECRET/NEXTAUTH_SECRET' },
  ]
  for (const { mutate, named } of cases) {
    const env: Record<string, string | undefined> = { ...completeEnv(), VERCEL_ENV: 'production', AUTH_SECRET: CANARY }
    if (named === 'AUTH_SECRET/NEXTAUTH_SECRET') env.AUTH_SECRET = CANARY
    mutate(env)
    // Keep the canary in play where the mutation did not remove it, so a
    // value leak would be caught; where it was removed it cannot leak.
    let thrown: Error | undefined
    try {
      assertCriticalEnv(env)
    } catch (err) {
      thrown = err as Error
    }
    assert.ok(thrown, `assertCriticalEnv must throw in production for fatal: ${named}`)
    assert.ok(thrown.message.includes(named), `the fatal name ${named} must be in the message, got: ${thrown.message}`)
    assert.ok(!thrown.message.includes(CANARY), 'no env value may appear in the error message')
  }
})

test('production mode throws for a short OPS_DIGEST_SECRET, naming it and never its value', () => {
  const env = { ...completeEnv(), VERCEL_ENV: 'production', OPS_DIGEST_SECRET: WARN_CANARY }
  assert.throws(
    () => assertCriticalEnv(env),
    (err: Error) => err.message.includes('OPS_DIGEST_SECRET') && !err.message.includes(WARN_CANARY),
  )
})

test('production mode throws for a weak auth group, naming it and never its values', () => {
  const env = { ...completeEnv(), VERCEL_ENV: 'production', AUTH_SECRET: WARN_CANARY, NEXTAUTH_SECRET: 'canary-warn-2' }
  assert.throws(
    () => assertCriticalEnv(env),
    (err: Error) =>
      err.message.includes('AUTH_SECRET/NEXTAUTH_SECRET') &&
      !err.message.includes(WARN_CANARY) &&
      !err.message.includes('canary-warn-2'),
  )
})

test('the alias pair agreeing is a warning at most, never fatal', () => {
  const env = completeEnv()
  env.NEXTAUTH_SECRET = env.AUTH_SECRET
  const result = validateCriticalEnv(env)
  assert.deepEqual(result.fatal, [])
  assert.deepEqual(result.warnings, ['AUTH_SECRET+NEXTAUTH_SECRET'])
  // And in production it warns loudly without throwing.
  const { errors } = captureConsole(() => assertCriticalEnv({ ...env, VERCEL_ENV: 'production' }))
  assert.equal(errors.length, 1)
  assert.ok(errors[0].includes('AUTH_SECRET+NEXTAUTH_SECRET'))
})

test('production mode does NOT throw for a shared pair — it warns by name pair, canary-free', () => {
  const env = { ...completeEnv(), VERCEL_ENV: 'production', CRON_SECRET: CANARY, OPS_DIGEST_SECRET: CANARY }
  const { result, errors } = captureConsole(() => assertCriticalEnv(env))
  assert.deepEqual(result.fatal, [])
  assert.deepEqual(result.warnings, ['CRON_SECRET+OPS_DIGEST_SECRET'])
  assert.equal(errors.length, 1)
  assert.ok(errors[0].includes('CRON_SECRET+OPS_DIGEST_SECRET'), 'the warning names the pair')
  assert.ok(!errors[0].includes(CANARY), 'the shared canary value must never appear in the warning output')
})

test('production mode passes silently on a complete env', () => {
  const env = { ...completeEnv(), VERCEL_ENV: 'production' }
  const { result, warns, errors } = captureConsole(() => assertCriticalEnv(env))
  assert.deepEqual(result, { fatal: [], warnings: [] })
  assert.deepEqual(warns, [])
  assert.deepEqual(errors, [])
})

test('non-production modes never throw, even with an empty env', () => {
  for (const vercelEnv of [undefined, 'preview', 'development']) {
    const env: Record<string, string | undefined> = { VERCEL_ENV: vercelEnv }
    const { result, warns } = captureConsole(() => assertCriticalEnv(env))
    assert.ok(result.fatal.length > 0, 'the fatal-tier findings are still reported outside production')
    assert.equal(warns.length, 1, 'exactly one warning is logged outside production')
    assert.ok(warns[0].includes('CRON_SECRET'), 'the warning names the missing variables')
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

test('Cloudflare staging: DATABASE_URL absence is designed (Hyperdrive), not a finding', () => {
  const env = completeEnv()
  delete env.DATABASE_URL
  env.VIBEPEEP_ENV = 'staging'
  assert.deepEqual(validateCriticalEnv(env), { fatal: [], warnings: [] })
  // The exemption is staging-only: any other marker keeps the fatal.
  env.VIBEPEEP_ENV = 'production'
  assert.ok(validateCriticalEnv(env).fatal.includes('DATABASE_URL'))
  // And staging does not exempt the secret tier.
  env.VIBEPEEP_ENV = 'staging'
  delete env.CRON_SECRET
  assert.ok(validateCriticalEnv(env).fatal.includes('CRON_SECRET'))
})
