import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { probeDatabase } from './health'

test('probeDatabase reports healthy when the query resolves', async () => {
  assert.equal(await probeDatabase(async () => 1), true)
  assert.equal(await probeDatabase(() => Promise.resolve()), true)
})

test('probeDatabase reports unhealthy when the query fails, without throwing', async () => {
  assert.equal(await probeDatabase(async () => { throw new Error('connection refused') }), false)
  assert.equal(await probeDatabase(() => Promise.reject(new Error('timeout'))), false)
  assert.equal(await probeDatabase(() => { throw new Error('sync failure') }), false)
})

test('/api/health answers from the database probe and leaks nothing', () => {
  const routeUrl = new URL('../app/api/health/route.ts', import.meta.url)
  assert.ok(existsSync(routeUrl), 'the health route must exist')
  const route = readFileSync(routeUrl, 'utf8')
  assert.ok(route.includes('probeDatabase'), 'the route must answer via the database probe')
  assert.ok(route.includes('$queryRaw`SELECT 1`'), 'the probe query must be a trivial SELECT 1')
  assert.ok(route.includes("export const dynamic = 'force-dynamic'"), 'the answer must never be statically cached')
  // The status word and the HTTP code must stay paired: healthy ↔ 200,
  // unhealthy ↔ 503. Pin the pairings themselves, not just the ingredients,
  // so a swapped mapping fails here.
  assert.ok(route.includes("healthy ? 'healthy' : 'unhealthy'"), 'the status word must follow the probe result')
  assert.ok(route.includes('healthy ? 200 : 503'), 'the HTTP code must follow the probe result')
  assert.ok(!route.includes('process.env'), 'the route must not read or expose environment values')
  assert.ok(!route.includes('DATABASE_URL'), 'the route must not reference the connection string')
})
