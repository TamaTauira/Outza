import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  ANON_PARTITION,
  CACHEABLE_API_PATHS,
  EXCLUDED_NAVIGATION_PREFIXES,
  classifyPwaRequest,
  dataCacheName,
  isCacheableResponseLike,
  isExcludedNavigationPath,
  isPartitionedCacheName,
  isValidPartition,
  metaCacheName,
  pagesCacheName,
  partitionForUserId,
  staticCacheName,
} from './pwa'

const ORIGIN = 'https://outza-outza.vercel.app'
const at = (path: string) => `${ORIGIN}${path}`

test('only the two allowlisted API GETs are classified as cacheable data', () => {
  for (const path of CACHEABLE_API_PATHS) {
    assert.equal(
      classifyPwaRequest({ url: at(path), method: 'GET', origin: ORIGIN }),
      'api-data',
      path,
    )
  }
  // A third authenticated GET is never cached, even though it is personal
  // data of exactly the same kind — the allowlist is the whole rule.
  assert.equal(
    classifyPwaRequest({ url: at('/api/me'), method: 'GET', origin: ORIGIN }),
    'never',
  )
  assert.equal(
    classifyPwaRequest({ url: at('/api/me/saved/extra'), method: 'GET', origin: ORIGIN }),
    'never',
  )
  assert.equal(
    classifyPwaRequest({ url: at('/api/events'), method: 'GET', origin: ORIGIN }),
    'never',
  )
})

test('non-GET requests are never intercepted, for any path', () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal(
      classifyPwaRequest({ url: at('/api/me/saved'), method, origin: ORIGIN }),
      'never',
      method,
    )
    assert.equal(
      classifyPwaRequest({ url: at('/_next/static/chunk.js'), method, origin: ORIGIN }),
      'never',
      method,
    )
    assert.equal(
      classifyPwaRequest({ url: at('/saved'), method, mode: 'navigate', origin: ORIGIN }),
      'never',
      method,
    )
  }
})

test('excluded navigations are never cached; ordinary pages are', () => {
  for (const prefix of EXCLUDED_NAVIGATION_PREFIXES) {
    assert.equal(
      classifyPwaRequest({ url: at(prefix), method: 'GET', mode: 'navigate', origin: ORIGIN }),
      'never',
      prefix,
    )
    assert.equal(
      classifyPwaRequest({ url: at(`${prefix}/child`), method: 'GET', mode: 'navigate', origin: ORIGIN }),
      'never',
      `${prefix}/child`,
    )
  }
  // The pages offline support exists for.
  for (const path of ['/', '/saved', '/itinerary', '/local', '/events/abc']) {
    assert.equal(
      classifyPwaRequest({ url: at(path), method: 'GET', mode: 'navigate', origin: ORIGIN }),
      'navigation',
      path,
    )
  }
  // Segment-aware: a public path that merely starts with an excluded word
  // is not excluded.
  assert.equal(isExcludedNavigationPath('/administer'), false)
  assert.equal(isExcludedNavigationPath('/account'), true)
})

test('static assets cache; cross-origin and other GETs never do', () => {
  assert.equal(
    classifyPwaRequest({ url: at('/_next/static/chunks/main.js'), method: 'GET', origin: ORIGIN }),
    'static',
  )
  assert.equal(
    classifyPwaRequest({ url: at('/icon-192.png?v=4'), method: 'GET', origin: ORIGIN }),
    'static',
  )
  assert.equal(
    classifyPwaRequest({ url: 'https://images.example.com/x.png', method: 'GET', origin: ORIGIN }),
    'never',
  )
  // A same-origin GET that is neither static, navigation nor allowlisted
  // API data is left to the network untouched.
  assert.equal(
    classifyPwaRequest({ url: at('/api/analytics/collect'), method: 'GET', origin: ORIGIN }),
    'never',
  )
  assert.equal(
    classifyPwaRequest({ url: at('/heroes/home.webp'), method: 'GET', origin: ORIGIN }),
    'never',
  )
})

test('partitions are deterministic per account and distinct between accounts', async () => {
  // SHA-256 hex of the raw id — the id itself never appears in a cache name.
  assert.equal(
    await partitionForUserId('user-123'),
    'fcdec6df4d44dbc637c7c5b58efface52a7f8a88535423430255be0bb89bedd8',
  )
  assert.equal(
    await partitionForUserId('user-123'),
    await partitionForUserId('user-123'),
  )
  assert.notEqual(
    await partitionForUserId('user-123'),
    await partitionForUserId('user-456'),
  )
  assert.equal(await partitionForUserId(null), ANON_PARTITION)
  assert.equal(await partitionForUserId(undefined), ANON_PARTITION)
  assert.equal(await partitionForUserId(''), ANON_PARTITION)
})

test('cache names carry the version and the partition, and only pages/data are partitioned', () => {
  const partition = 'fcdec6df4d44dbc637c7c5b58efface52a7f8a88535423430255be0bb89bedd8'
  assert.equal(staticCacheName(), 'vibepeep-pwa-v1-static')
  assert.equal(metaCacheName(), 'vibepeep-pwa-v1-meta')
  assert.equal(pagesCacheName(partition), `vibepeep-pwa-v1-pages-${partition}`)
  assert.equal(dataCacheName(ANON_PARTITION), 'vibepeep-pwa-v1-data-anon')
  assert.equal(isPartitionedCacheName(pagesCacheName(partition)), true)
  assert.equal(isPartitionedCacheName(dataCacheName(partition)), true)
  assert.equal(isPartitionedCacheName(staticCacheName()), false)
  assert.equal(isPartitionedCacheName(metaCacheName()), false)
  assert.equal(isPartitionedCacheName('some-other-cache'), false)
  assert.equal(isValidPartition(partition), true)
  assert.equal(isValidPartition(ANON_PARTITION), true)
  assert.equal(isValidPartition('user-123'), false)
  assert.equal(isValidPartition(''), false)
})

test('only plain complete 200 responses are cacheable', () => {
  assert.equal(isCacheableResponseLike({ status: 200, type: 'basic' }), true)
  assert.equal(isCacheableResponseLike({ status: 404, type: 'basic' }), false)
  assert.equal(isCacheableResponseLike({ status: 500, type: 'basic' }), false)
  assert.equal(isCacheableResponseLike({ status: 206, type: 'basic' }), false)
  assert.equal(isCacheableResponseLike({ status: 200, type: 'opaque' }), false)
  assert.equal(isCacheableResponseLike({ status: 200, vary: '*' }), false)
  assert.equal(isCacheableResponseLike({ status: 200, vary: 'Accept-Encoding, *' }), false)
  assert.equal(isCacheableResponseLike({ status: 200, vary: 'Accept-Encoding' }), true)
  assert.equal(isCacheableResponseLike({ status: 200, hasContentRange: true }), false)
  assert.equal(isCacheableResponseLike({ status: 200, hasRangeRequest: true }), false)
})
