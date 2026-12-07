import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  ANON_PARTITION,
  CACHEABLE_API_PATHS,
  canCacheApiDataForPartition,
  EXCLUDED_NAVIGATION_PREFIXES,
  classifyPwaRequest,
  dataCacheName,
  isCacheableResponseLike,
  isExcludedNavigationPath,
  isMetaCacheName,
  isPartitionedCacheName,
  isValidPartition,
  metaCacheName,
  pagesCacheName,
  partitionForUserId,
  PWA_CACHE_VERSION,
  SESSION_API_PATH,
  sessionUserIdFromBody,
  STATIC_PATHS,
  staticCacheName,
} from './pwa'

const ORIGIN = 'https://outza-outza.vercel.app'
const at = (path: string) => `${ORIGIN}${path}`

test('only the three allowlisted API GETs are classified as cacheable data', () => {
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
  assert.equal(staticCacheName(), 'vibepeep-pwa-v3-static')
  assert.equal(metaCacheName(), 'vibepeep-pwa-v3-meta')
  assert.equal(pagesCacheName(partition), `vibepeep-pwa-v3-pages-${partition}`)
  assert.equal(dataCacheName(ANON_PARTITION), 'vibepeep-pwa-v3-data-anon')
  assert.equal(isPartitionedCacheName(pagesCacheName(partition)), true)
  assert.equal(isPartitionedCacheName(dataCacheName(partition)), true)
  assert.equal(isPartitionedCacheName(staticCacheName()), false)
  assert.equal(isPartitionedCacheName(metaCacheName()), false)
  assert.equal(isPartitionedCacheName('some-other-cache'), false)
  // The meta predicate matches every version's meta cache (the purge
  // must clear them all) and nothing else; the partitioned predicate
  // still excludes meta, unchanged for its other callers.
  assert.equal(isMetaCacheName(metaCacheName()), true)
  assert.equal(isMetaCacheName('vibepeep-pwa-v1-meta'), true)
  assert.equal(isMetaCacheName('vibepeep-pwa-v99-meta'), true)
  assert.equal(isMetaCacheName(staticCacheName()), false)
  assert.equal(isMetaCacheName(pagesCacheName(partition)), false)
  assert.equal(isMetaCacheName('some-other-cache'), false)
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

test('sw.js policy declarations equal the lib/pwa.ts exports', () => {
  // The worker cannot import lib/pwa.ts, so it carries literal copies of
  // the policy lists. This test reads the real public/sw.js from disk —
  // not a restatement of it — so the two copies cannot drift silently:
  // a change to either side fails here until both agree. sw.js keeps
  // these declarations as simple single-quoted literals precisely so
  // this parsing stays robust (see the constraint note in sw.js).
  const swSource = readFileSync(
    fileURLToPath(new URL('../public/sw.js', import.meta.url)),
    'utf8',
  )
  const literalArray = (name: string): string[] => {
    const match = swSource.match(new RegExp(`var ${name} = \\[([^\\]]*)\\]`))
    assert.ok(match, `${name} declaration not found in sw.js`)
    return Array.from(match[1].matchAll(/'([^']*)'/g), (m) => m[1])
  }
  const version = swSource.match(/var VERSION = '([^']*)'/)
  assert.ok(version, 'VERSION declaration not found in sw.js')
  assert.equal(version[1], PWA_CACHE_VERSION)
  assert.deepEqual(literalArray('CACHEABLE_API_PATHS'), [...CACHEABLE_API_PATHS])
  assert.deepEqual(
    literalArray('EXCLUDED_NAVIGATION_PREFIXES'),
    [...EXCLUDED_NAVIGATION_PREFIXES],
  )
  assert.deepEqual(literalArray('STATIC_PATHS'), [...STATIC_PATHS])
})

test('every excluded prefix is literally never cached as a navigation', () => {
  // Written out literally, prefix by prefix — NOT iterated over the
  // exported constants — so deleting an entry from the exclusion list
  // fails this test even if the iterated tests above are updated to
  // match the shorter list.
  assert.equal(classifyPwaRequest({ url: at('/admin'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/admin/panel'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/promoter'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/promoter/listings'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/account'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/account/settings'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/login'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/login/callback'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/signup'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/signup/confirm'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/api'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/api/me'), method: 'GET', mode: 'navigate', origin: ORIGIN }), 'never')
})

test('allowlist attack variants are never cached; the query variant stays the same endpoint', () => {
  // Trailing slash: a different pathname, not the allowlisted endpoint.
  assert.equal(classifyPwaRequest({ url: at('/api/me/saved/'), method: 'GET', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/api/me/itinerary/'), method: 'GET', origin: ORIGIN }), 'never')
  // Extra path segment.
  assert.equal(classifyPwaRequest({ url: at('/api/me/saved/extra'), method: 'GET', origin: ORIGIN }), 'never')
  // Case variants: paths are case-sensitive, so these are not the
  // allowlisted endpoints and must not be treated as them.
  assert.equal(classifyPwaRequest({ url: at('/API/ME/SAVED'), method: 'GET', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/api/me/Saved'), method: 'GET', origin: ORIGIN }), 'never')
  // Encoded variant: the pathname stays percent-encoded, so it does not
  // equal the allowlisted path.
  assert.equal(classifyPwaRequest({ url: at('/api/me%2Fsaved'), method: 'GET', origin: ORIGIN }), 'never')
  // Query-string variant of an allowlisted path: still the same
  // endpoint, still cacheable — this is the `?owner=` discriminator the
  // saved/itinerary reads carry, whose value is part of the cache key.
  assert.equal(classifyPwaRequest({ url: at('/api/me/saved?owner=user-123'), method: 'GET', origin: ORIGIN }), 'api-data')
  assert.equal(classifyPwaRequest({ url: at('/api/me/itinerary?owner=user-123'), method: 'GET', origin: ORIGIN }), 'api-data')
})

test('the session endpoint is allowlisted literally, and only as an exact GET', () => {
  // The offline session bridge (pre-live audit, PR #663, probe 3): the
  // account's own /api/auth/session answer is the third allowlisted
  // path — written out literally here, not iterated, so removing it
  // from the allowlist fails this test even if the iterated tests are
  // updated to match a shorter list.
  assert.equal(SESSION_API_PATH, '/api/auth/session')
  assert.equal(CACHEABLE_API_PATHS.length, 3)
  assert.equal(classifyPwaRequest({ url: at('/api/auth/session'), method: 'GET', origin: ORIGIN }), 'api-data')
  // Non-GET session requests (sign-in/out POSTs live under /api/auth/)
  // are never intercepted.
  assert.equal(classifyPwaRequest({ url: at('/api/auth/session'), method: 'POST', origin: ORIGIN }), 'never')
  // Attack variants of the session path are not the endpoint.
  assert.equal(classifyPwaRequest({ url: at('/api/auth/session/'), method: 'GET', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/api/auth/session/extra'), method: 'GET', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/api/auth/Session'), method: 'GET', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/api/auth%2Fsession'), method: 'GET', origin: ORIGIN }), 'never')
  // The neighbouring auth endpoints stay network-only.
  assert.equal(classifyPwaRequest({ url: at('/api/auth/csrf'), method: 'GET', origin: ORIGIN }), 'never')
  assert.equal(classifyPwaRequest({ url: at('/api/auth/providers'), method: 'GET', origin: ORIGIN }), 'never')
})

test('allowlisted API data — the session answer above all — is cacheable only under a real account partition', async () => {
  // The worker's write rule, mirrored in canCacheApiDataForPartition
  // and applied in networkFirstApiData (public/sw.js): a session (or
  // saved/itinerary) response may be written ONLY while the recorded
  // partition is a real account partition.
  const accountPartition = await partitionForUserId('user-123')
  assert.equal(canCacheApiDataForPartition(accountPartition), true)
  // Never for `anon`: a signed-out session answer (`{}`) must never be
  // cached — under `anon` there is no account data cache to hold it,
  // and caching it would let a signed-out answer pose as an identity.
  assert.equal(canCacheApiDataForPartition(ANON_PARTITION), false)
  assert.equal(canCacheApiDataForPartition('anon'), false)
  // Never when no partition is recorded (fail-closed), and never for a
  // malformed partition such as a raw user id.
  assert.equal(canCacheApiDataForPartition(null), false)
  assert.equal(canCacheApiDataForPartition(undefined), false)
  assert.equal(canCacheApiDataForPartition(''), false)
  assert.equal(canCacheApiDataForPartition('user-123'), false)
})

test('the definitive-sign-out probe reads a user id only from a real session body', () => {
  // ensurePwaPartition's probe: an answering session endpoint rules —
  // a body naming a user posts that user's partition; anything else
  // that answers is a definitive signed-out and posts `anon`. A thrown
  // fetch (offline, no cached answer) posts nothing; that branch lives
  // in the probe itself and cannot be exercised without a network.
  assert.equal(sessionUserIdFromBody({ user: { id: 'user-123' } }), 'user-123')
  assert.equal(sessionUserIdFromBody({ user: { id: 'user-123', email: 'a@example.com' }, expires: '2099-01-01' }), 'user-123')
  // The signed-out session answer is an empty object.
  assert.equal(sessionUserIdFromBody({}), null)
  assert.equal(sessionUserIdFromBody(null), null)
  assert.equal(sessionUserIdFromBody(undefined), null)
  assert.equal(sessionUserIdFromBody('user-123'), null)
  assert.equal(sessionUserIdFromBody({ user: null }), null)
  assert.equal(sessionUserIdFromBody({ user: {} }), null)
  assert.equal(sessionUserIdFromBody({ user: { id: '' } }), null)
  assert.equal(sessionUserIdFromBody({ user: { id: 123 } }), null)
})
