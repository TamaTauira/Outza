import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cronAuthorized } from './cron-auth'

function headers(map: Record<string, string>) {
  return { get: (name: string) => map[name] ?? null }
}

test('cron auth accepts the Vercel bearer token, the legacy header, and an admin session', () => {
  const previous = process.env.CRON_SECRET
  process.env.CRON_SECRET = 's3cret-value-that-is-long'
  try {
    assert.equal(cronAuthorized({ headers: headers({ authorization: 'Bearer s3cret-value-that-is-long' }) }, null), true)
    assert.equal(cronAuthorized({ headers: headers({ 'x-cron-secret': 's3cret-value-that-is-long' }) }, null), true)
    assert.equal(cronAuthorized({ headers: headers({}) }, 'ADMIN'), true)
    assert.equal(cronAuthorized({ headers: headers({ authorization: 'Bearer not-the-cron-secret' }) }, 'CONSUMER'), false)
    assert.equal(cronAuthorized({ headers: headers({ authorization: 's3cret-value-that-is-long' }) }, null), false)
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = previous
  }
})

test('cron auth rejects near-miss secrets of the same and different lengths', () => {
  const previous = process.env.CRON_SECRET
  process.env.CRON_SECRET = 's3cret-value-that-is-long'
  try {
    // Same length, last character wrong: exercises the timingSafeEqual path.
    assert.equal(cronAuthorized({ headers: headers({ authorization: 'Bearer s3cret-value-that-is-lonf' }) }, null), false)
    assert.equal(cronAuthorized({ headers: headers({ 'x-cron-secret': 's3cret-value-that-is-lonf' }) }, null), false)
    // Different lengths: rejected by the length check before comparison.
    assert.equal(cronAuthorized({ headers: headers({ authorization: 'Bearer s3cret-value-that-is' }) }, null), false)
    assert.equal(cronAuthorized({ headers: headers({ authorization: 'Bearer s3cret-value-that-is-longer' }) }, null), false)
    assert.equal(cronAuthorized({ headers: headers({ 'x-cron-secret': '' }) }, null), false)
    // The exact secret still passes on both carriers.
    assert.equal(cronAuthorized({ headers: headers({ authorization: 'Bearer s3cret-value-that-is-long' }) }, null), true)
    assert.equal(cronAuthorized({ headers: headers({ 'x-cron-secret': 's3cret-value-that-is-long' }) }, null), true)
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = previous
  }
})

test('cron auth fails closed when CRON_SECRET is missing', () => {
  const previous = process.env.CRON_SECRET
  delete process.env.CRON_SECRET
  try {
    assert.equal(cronAuthorized({ headers: headers({ authorization: 'Bearer s3cret-value-that-is-long' }) }, null), false)
    assert.equal(cronAuthorized({ headers: headers({}) }, 'ADMIN'), true)
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = previous
  }
})

test('cron auth trims a stored CRON_SECRET with surrounding whitespace', () => {
  const previous = process.env.CRON_SECRET
  process.env.CRON_SECRET = '  s3cret-value-that-is-long\n'
  try {
    // The receivers trim the stored value, so the correctly-trimmed
    // presentation authorises on both carriers.
    assert.equal(cronAuthorized({ headers: headers({ authorization: 'Bearer s3cret-value-that-is-long' }) }, null), true)
    assert.equal(cronAuthorized({ headers: headers({ 'x-cron-secret': 's3cret-value-that-is-long' }) }, null), true)
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = previous
  }
})

test('cron auth authorises nothing when the configured CRON_SECRET is shorter than 16 characters', () => {
  const previous = process.env.CRON_SECRET
  process.env.CRON_SECRET = 's3cret-value'
  try {
    // Presented exactly, on both carriers: still rejected by the length floor.
    assert.equal(cronAuthorized({ headers: headers({ authorization: 'Bearer s3cret-value' }) }, null), false)
    assert.equal(cronAuthorized({ headers: headers({ 'x-cron-secret': 's3cret-value' }) }, null), false)
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = previous
  }
})
