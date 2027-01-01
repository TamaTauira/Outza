import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  SITEMAP_MAX_PAGES,
  SITEMAP_PAGE_SIZE,
  SITEMAP_SCAN_MAX_ROWS,
  createSwrMemoryCache,
} from './sitemap-shared'

test('scan bound covers the audited catalogue with headroom', () => {
  // 28 Dec 2026 catalogue: 70,324 event URLs. The old 50,000-row
  // scan bound truncated it to 49,868 (outputs audit 1 Jan 2027).
  assert.ok(SITEMAP_SCAN_MAX_ROWS > 70_324, `scan bound ${SITEMAP_SCAN_MAX_ROWS} must exceed the catalogue`)
  assert.equal(SITEMAP_MAX_PAGES * SITEMAP_PAGE_SIZE, SITEMAP_SCAN_MAX_ROWS)
})

test('cold miss builds once for concurrent callers', async () => {
  const cache = createSwrMemoryCache(1000, () => 0)
  let builds = 0
  const build = async () => {
    builds++
    await new Promise((r) => setTimeout(r, 10))
    return 'body'
  }
  const [a, b] = await Promise.all([cache.get('k', build), cache.get('k', build)])
  assert.equal(a, 'body')
  assert.equal(b, 'body')
  assert.equal(builds, 1)
})

test('fresh hit does not rebuild; stale hit serves stale and refreshes behind', async () => {
  let now = 0
  const cache = createSwrMemoryCache(1000, () => now)
  let builds = 0
  const build = async () => `v${++builds}`
  assert.equal(await cache.get('k', build), 'v1')
  now = 500
  assert.equal(await cache.get('k', build), 'v1')
  assert.equal(builds, 1)
  now = 1500
  // Stale value returns immediately; the refresh runs behind it.
  assert.equal(await cache.get('k', build), 'v1')
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(builds, 2)
  assert.equal(await cache.get('k', build), 'v2')
})

test('failed background refresh keeps the stale value', async () => {
  let now = 0
  const cache = createSwrMemoryCache(1000, () => now)
  assert.equal(await cache.get('k', async () => 'good'), 'good')
  now = 1500
  assert.equal(
    await cache.get('k', async () => {
      throw new Error('db saturated')
    }),
    'good',
  )
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(await cache.get('k', async () => 'recovered'), 'good')
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(await cache.get('k', async () => 'unused'), 'recovered')
})

test('past the stale cap, get blocks on refresh and failure propagates', async () => {
  let now = 0
  const cache = createSwrMemoryCache(1000, () => now, 1000)
  assert.equal(await cache.get('k', async () => 'v1'), 'v1')
  now = 2500
  await assert.rejects(
    cache.get('k', async () => {
      throw new Error('still down')
    }),
  )
  assert.equal(await cache.get('k', async () => 'v2'), 'v2')
})

test('failed cold build propagates and stores nothing', async () => {
  const cache = createSwrMemoryCache(1000, () => 0)
  await assert.rejects(
    cache.get('k', async () => {
      throw new Error('boom')
    }),
  )
  assert.equal(await cache.get('k', async () => 'ok'), 'ok')
})
