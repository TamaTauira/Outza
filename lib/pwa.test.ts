import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  ANON_PARTITION,
  CACHEABLE_API_PATHS,
  canCacheApiDataForPartition,
  createPwaGenerationGuard,
  createPwaPartitionEnsurer,
  runGuardedSessionProbe,
  sessionProbeResult,
  type SessionProbeResult,
  shouldCacheSessionResponse,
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
  assert.equal(staticCacheName(), 'vibepeep-pwa-v5-static')
  assert.equal(metaCacheName(), 'vibepeep-pwa-v5-meta')
  assert.equal(pagesCacheName(partition), `vibepeep-pwa-v5-pages-${partition}`)
  assert.equal(dataCacheName(ANON_PARTITION), 'vibepeep-pwa-v5-data-anon')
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

test('C1: a session response writes only when its body names the recorded account', async () => {
  // Red re-review, PR 663, C1: the worker must never cache a session
  // body that does not name the recorded account — a cached
  // signed-out answer under an account partition re-creates the
  // probe-3 wipe on the next cold offline load.
  const partitionA = await partitionForUserId('user-a')
  const partitionB = await partitionForUserId('user-b')
  // The body names the recorded account: the write may proceed.
  assert.equal(await shouldCacheSessionResponse({ user: { id: 'user-a' } }, partitionA), true)
  // Signed-out / revoked bodies name no account: never write, never
  // overwrite an existing entry.
  assert.equal(await shouldCacheSessionResponse({}, partitionA), false)
  assert.equal(await shouldCacheSessionResponse({ user: {} }, partitionA), false)
  assert.equal(await shouldCacheSessionResponse({ user: { id: '' } }, partitionA), false)
  assert.equal(await shouldCacheSessionResponse(null, partitionA), false)
  assert.equal(await shouldCacheSessionResponse('garbage', partitionA), false)
  assert.equal(await shouldCacheSessionResponse([], partitionA), false)
  // A different account's body never writes under this partition.
  assert.equal(await shouldCacheSessionResponse({ user: { id: 'user-b' } }, partitionA), false)
  assert.equal(await shouldCacheSessionResponse({ user: { id: 'user-a' } }, partitionB), false)
  // Never under anon or with no recorded partition.
  assert.equal(await shouldCacheSessionResponse({ user: { id: 'user-a' } }, ANON_PARTITION), false)
  assert.equal(await shouldCacheSessionResponse({ user: { id: 'user-a' } }, null), false)
  assert.equal(await shouldCacheSessionResponse({ user: { id: 'user-a' } }, undefined), false)
})

test('C1: the worker session-write path keeps the body-match gate before its put', () => {
  // Parity pin for public/sw.js (which cannot import lib/pwa.ts): the
  // gate's structural markers must survive in the worker source, and
  // the gate must be consulted inside networkFirstApiData BEFORE the
  // session cache.put — losing the gate fails this test.
  const swSource = readFileSync(
    fileURLToPath(new URL('../public/sw.js', import.meta.url)),
    'utf8',
  )
  assert.ok(swSource.includes('async function sessionBodyMatchesPartition'), 'worker body-match gate missing')
  assert.ok(swSource.includes('function sessionUserIdFromBody'), 'worker session-body parser missing')
  assert.ok(swSource.includes('crypto.subtle.digest'), 'worker partition derivation missing')
  assert.ok(swSource.includes('derivedPartition === recordedPartition'), 'worker derived-partition comparison missing')
  assert.ok(swSource.includes('response.clone().json()'), 'worker must parse a clone, not the live response')
  const fnStart = swSource.indexOf('async function networkFirstApiData')
  assert.ok(fnStart !== -1, 'networkFirstApiData not found in sw.js')
  const fnSource = swSource.slice(fnStart)
  const gateAt = fnSource.indexOf('sessionBodyMatchesPartition(')
  // The definition-site call inside the helper itself is named
  // differently; the call site in networkFirstApiData is the awaited
  // assignment below.
  const callAt = fnSource.indexOf('await sessionBodyMatchesPartition(')
  assert.ok(callAt !== -1, 'networkFirstApiData does not consult the body-match gate')
  const putAt = fnSource.indexOf('cache.put', callAt)
  assert.ok(putAt !== -1 && callAt < putAt, 'the body-match gate must run before the session cache.put')
  assert.ok(gateAt !== -1)
  // The put-separation (minor, same round): the session/data put sits
  // in its own try whose catch swallows, after the fetch try — pin
  // the marker comment and the swallow so the structure cannot
  // silently regress into the fetch try.
  assert.ok(fnSource.includes('The put lives OUTSIDE the fetch try'), 'put-separation marker missing in networkFirstApiData')
  // Round 4 parity markers (red re-review, PR 663):
  // (i) The body-match gate is called with the CAPTURED partition —
  // the partition read into `partition` BEFORE the fetch — not with
  // a value re-read after the response arrives.
  const captureAt = fnSource.indexOf('var partition = record ? record.partition : null')
  const fetchAt = fnSource.indexOf('await fetch(request)')
  assert.ok(captureAt !== -1 && fetchAt !== -1 && captureAt < fetchAt, 'networkFirstApiData must capture the partition before its fetch')
  assert.ok(
    /await sessionBodyMatchesPartition\(\s*sessionBody,\s*partition,?\s*\)/.test(fnSource),
    'the body-match gate must be called with the captured (pre-fetch) partition',
  )
  // (ii) The post-gate meta re-read (getMetaRecord + metaRecordStill)
  // occurs AFTER the gate await and BEFORE the session cache.put, so
  // a purge or partition change that landed during the gate voids
  // the write.
  const rereadAt = fnSource.indexOf('await getMetaRecord()', callAt)
  const stillAt = fnSource.indexOf('metaRecordStill(current, partition, epoch)', callAt)
  assert.ok(rereadAt !== -1 && callAt < rereadAt && rereadAt < putAt, 'the meta record must be re-read after the gate await and before the session cache.put')
  assert.ok(stillAt !== -1 && callAt < stillAt && stillAt < putAt, 'metaRecordStill must guard the session put after the gate')
})

test('round 4: the worker serialises set-partition and purge through one chain', () => {
  // Parity pin for the round-4 serialisation (red re-review,
  // PR 663): both message handlers that write the shared meta record
  // must run through serialiseMetaWrite, so meta-record writes apply
  // in message-arrival order.
  const swSource = readFileSync(
    fileURLToPath(new URL('../public/sw.js', import.meta.url)),
    'utf8',
  )
  assert.ok(swSource.includes('function serialiseMetaWrite'), 'worker serialisation helper missing')
  const handlerAt = swSource.indexOf("addEventListener('message'")
  assert.ok(handlerAt !== -1, 'message handler not found in sw.js')
  const handlerSource = swSource.slice(handlerAt)
  assert.ok(handlerSource.includes('serialiseMetaWrite(function ()'), 'message handler does not serialise its meta writes')
  assert.ok(handlerSource.includes('return setActivePartition(data.partition)'), 'set-partition is not routed through the chain')
  assert.ok(handlerSource.includes('return purgeAccountCaches()'), 'purge is not routed through the chain')
})

test('C2: the probe is definitive only on a clean 200 object or null answer', () => {
  // Red re-review, PR 663, C2: a 500/429/HTML error page from the
  // session endpoint must post NOTHING, not anon — otherwise a
  // transient endpoint failure wipes a signed-in user's caches.
  assert.deepEqual(sessionProbeResult(200, { user: { id: 'user-123' } }), { definitive: true, userId: 'user-123' })
  assert.deepEqual(sessionProbeResult(200, {}), { definitive: true, userId: null })
  // Round 5 (pre-live re-audit, PR 663, probe 1): the signed-out
  // answer Auth.js v5 actually gives is the JSON literal null, and
  // a PARSEABLE null is a definitive signed-out — the original C2
  // pin below classified it as not definitive, which is exactly
  // why a fresh anonymous context never registered the worker.
  assert.deepEqual(sessionProbeResult(200, null), { definitive: true, userId: null })
  assert.deepEqual(sessionProbeResult(200, { user: { id: 'user-123', email: 'a@example.com' } }), { definitive: true, userId: 'user-123' })
  // Non-200 statuses are never definitive, whatever the body says.
  assert.deepEqual(sessionProbeResult(500, { user: { id: 'user-123' } }), { definitive: false })
  assert.deepEqual(sessionProbeResult(500, {}), { definitive: false })
  assert.deepEqual(sessionProbeResult(429, {}), { definitive: false })
  assert.deepEqual(sessionProbeResult(404, {}), { definitive: false })
  // A 200 whose body cannot be parsed (HTML error page, garbage) is
  // not definitive.
  assert.deepEqual(sessionProbeResult(200, null, true), { definitive: false })
  assert.deepEqual(sessionProbeResult(200, '<html>error</html>', true), { definitive: false })
  // A 200 with a parseable but non-object, non-null body is not
  // definitive. (Null is the exception above: it is the endpoint's
  // own signed-out answer, distinct from an unparseable body, which
  // also lands in `body === null` in the probe but arrives with
  // bodyParseFailed set and stays not definitive, as pinned above.)
  assert.deepEqual(sessionProbeResult(200, []), { definitive: false })
  assert.deepEqual(sessionProbeResult(200, 'user-123'), { definitive: false })
  assert.deepEqual(sessionProbeResult(200, 42), { definitive: false })
})

test('C3: a stale probe never posts after a newer invocation supersedes it', async () => {
  // Red re-review, PR 663, C3, as a literal sequence: a signed-out
  // probe starts (slow); the user signs in as B and B's invocation
  // advances the guard; the stale probe then resolves as a definitive
  // signed-out — it must post NOTHING.
  const guard = createPwaGenerationGuard()
  const posted: Array<string | null> = []
  let resolveProbe: ((value: { definitive: true; userId: null }) => void) | null = null
  const probePromise = runGuardedSessionProbe(
    () => new Promise((resolve) => { resolveProbe = resolve }),
    async (userId) => { posted.push(userId) },
    guard,
  )
  // B signs in while the probe is in flight: a newer invocation.
  guard.advance()
  resolveProbe!({ definitive: true, userId: null })
  assert.equal(await probePromise, 'superseded')
  assert.deepEqual(posted, [])
  // A current definitive probe still posts its result.
  const guard2 = createPwaGenerationGuard()
  const posted2: Array<string | null> = []
  const outcome2 = await runGuardedSessionProbe(
    async () => ({ definitive: true, userId: null }),
    async (userId) => { posted2.push(userId) },
    guard2,
  )
  assert.equal(outcome2, 'posted')
  assert.deepEqual(posted2, [null])
  // A current definitive probe naming an account posts that account.
  const guard3 = createPwaGenerationGuard()
  const posted3: Array<string | null> = []
  const outcome3 = await runGuardedSessionProbe(
    async () => ({ definitive: true, userId: 'user-b' }),
    async (userId) => { posted3.push(userId) },
    guard3,
  )
  assert.equal(outcome3, 'posted')
  assert.deepEqual(posted3, ['user-b'])
  // A non-definitive probe posts nothing (the C2/offline branch).
  const guard4 = createPwaGenerationGuard()
  const posted4: Array<string | null> = []
  const outcome4 = await runGuardedSessionProbe(
    async () => ({ definitive: false }),
    async (userId) => { posted4.push(userId) },
    guard4,
  )
  assert.equal(outcome4, 'not-definitive')
  assert.deepEqual(posted4, [])
})

// ---------------------------------------------------------------------------
// C3 round 4 (red re-review, PR 663): the races above are re-run
// through the REAL ensure logic. createPwaPartitionEnsurer is the
// factory ensurePwaPartition itself delegates to; the fakes below
// only replace its injectable seams (registration, probe, worker
// post, partition derivation), with deferred promises standing in
// for the registration await and the session probe — no bare
// guard.advance() simulation. On the pre-fix code these sequences
// posted the stale partition LAST; the stale post must now be
// skipped.
// ---------------------------------------------------------------------------

function deferredValue<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function makePwaHarness(
  options: {
    hangFirstRegister?: boolean
    probe?: () => Promise<SessionProbeResult>
  } = {},
) {
  const posted: string[] = []
  const firstRegister = deferredValue<null>()
  let registerCalls = 0
  const ensurer = createPwaPartitionEnsurer({
    register: () => {
      registerCalls += 1
      if (options.hangFirstRegister && registerCalls === 1) {
        return firstRegister.promise
      }
      return Promise.resolve(null)
    },
    probe:
      options.probe ??
      (async (): Promise<SessionProbeResult> => ({ definitive: false })),
    derivePartition: async (userId) =>
      userId === null ? ANON_PARTITION : `part-${userId}`,
    postPartition: async (partition) => {
      posted.push(partition)
    },
  })
  return {
    ensurer,
    posted,
    registerCalls: () => registerCalls,
    releaseFirstRegister: () => firstRegister.resolve(null),
  }
}

test('C3 round 4: a direct post suspended at registration is skipped when a newer sign-in lands', async () => {
  // The red-constructed interleaving, through the real ensure:
  // 1. ensure('user-b') creates its memo entry and suspends at the
  //    registration await.
  // 2. ensure('user-c') lands, posts C's partition.
  // 3. B's registration settles: B's post must be SKIPPED, leaving
  //    C's posting as the worker's final state.
  const harness = makePwaHarness({ hangFirstRegister: true })
  const pendingB = harness.ensurer.ensure('user-b')
  const pendingC = harness.ensurer.ensure('user-c')
  await pendingC
  assert.deepEqual(harness.posted, ['part-user-c'])
  harness.releaseFirstRegister()
  await pendingB
  assert.deepEqual(harness.posted, ['part-user-c'])
})

test('C3 round 4: a direct post suspended at registration is skipped when a definitive signed-out probe lands', async () => {
  // Same suspension, but the newer invocation is the null path: its
  // probe answers definitively signed-out and posts `anon`. The
  // stale direct post for B must not land after it.
  const probeGate = deferredValue<SessionProbeResult>()
  const harness = makePwaHarness({
    hangFirstRegister: true,
    probe: () => probeGate.promise,
  })
  const pendingB = harness.ensurer.ensure('user-b')
  const pendingProbe = harness.ensurer.ensure(null)
  probeGate.resolve({ definitive: true, userId: null })
  await pendingProbe
  assert.deepEqual(harness.posted, [ANON_PARTITION])
  harness.releaseFirstRegister()
  await pendingB
  assert.deepEqual(harness.posted, [ANON_PARTITION])
})

test('C3 round 4: a duplicate same-account call joins the in-flight post and it lands exactly once', async () => {
  // The memo case the entry-identity gate must NOT break: the second
  // call advances the generation but returns the SAME memo entry, so
  // the shared post survives and posts exactly once.
  const harness = makePwaHarness({ hangFirstRegister: true })
  const first = harness.ensurer.ensure('user-b')
  const duplicate = harness.ensurer.ensure('user-b')
  assert.equal(first, duplicate)
  assert.equal(harness.registerCalls(), 1)
  harness.releaseFirstRegister()
  await first
  await duplicate
  assert.deepEqual(harness.posted, ['part-user-b'])
})

test('C3 round 4: through the real ensure, a stale probe still posts nothing after a sign-in', async () => {
  // The original C3 sequence, now driven through the real null path
  // (not runGuardedSessionProbe alone): the probe starts, a sign-in
  // lands and posts, the probe resolves as a definitive signed-out —
  // nothing more is posted.
  const probeGate = deferredValue<SessionProbeResult>()
  const harness = makePwaHarness({ probe: () => probeGate.promise })
  const pendingProbe = harness.ensurer.ensure(null)
  await harness.ensurer.ensure('user-c')
  assert.deepEqual(harness.posted, ['part-user-c'])
  probeGate.resolve({ definitive: true, userId: null })
  await pendingProbe
  assert.deepEqual(harness.posted, ['part-user-c'])
})

test('round 5: a first signed-out resolution registers the worker and posts anon', async () => {
  // Pre-live re-audit, PR 663, probe 1: in a fresh anonymous context
  // the worker NEVER registered, because registration lives only
  // inside postForUser and the null path reaches it only through a
  // definitive probe — and the probe seam here is fed the REAL
  // classifier applied to the answer the real endpoint gives a
  // signed-out request: HTTP 200 with a JSON null body (Auth.js v5;
  // NextAuth v4's empty object is pinned in the C2 test above too).
  // On the pre-fix classifier that answer was not definitive, so
  // this sequence recorded zero registrations and zero posts.
  const harness = makePwaHarness({
    probe: async () => sessionProbeResult(200, null),
  })
  await harness.ensurer.ensure(null)
  assert.equal(harness.registerCalls(), 1)
  assert.deepEqual(harness.posted, [ANON_PARTITION])
  // Signed-out resolutions still re-probe (the round-2 rule this
  // area previously broke the other way): a second signed-out
  // resolution probes again rather than trusting a posted marker —
  // the memoised post is shared, so no second registration or post
  // lands, but the probe itself must run again.
  let probes = 0
  const reprobe = makePwaHarness({
    probe: async (): Promise<SessionProbeResult> => {
      probes += 1
      return sessionProbeResult(200, {})
    },
  })
  await reprobe.ensurer.ensure(null)
  await reprobe.ensurer.ensure(null)
  assert.equal(probes, 2)
  assert.equal(reprobe.registerCalls(), 1)
  assert.deepEqual(reprobe.posted, [ANON_PARTITION])
})
