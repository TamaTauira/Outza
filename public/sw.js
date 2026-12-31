/* VibePeep service worker (Phase 1, Batch 1) — hand-rolled on purpose.
 *
 * The caching rules here are security rules, not performance tuning:
 *  - Only GET, only same-origin. Non-GET is never intercepted, so an
 *    offline write can never be faked as a success by this worker — the
 *    app's own pending queues stay the honest record of offline writes.
 *  - Personal pages and data live in caches partitioned per account
 *    (SHA-256 of the user id, or `anon`), derived and posted by the page
 *    (lib/pwa.ts). On a partition change every other partition's caches
 *    are deleted, and with no recorded partition the partitioned caches
 *    are neither written nor read (fail-closed) — a shared browser must
 *    never serve one account's Saved/Itinerary to the next account
 *    (the cross-account leak class, E2E-38).
 *  - Only three API responses may be cached at all: GET /api/me/saved,
 *    GET /api/me/itinerary and GET /api/auth/session, HTTP 200 only, and
 *    only while a real account partition is active. Everything else
 *    under /api/ is network only.
 *  - The session endpoint is the bridge that makes offline work at all
 *    (pre-live audit, PR #663, probe 3): it was originally never cached,
 *    so a cold OFFLINE document load resolved as signed-out, the page
 *    posted the `anon` partition, and the partition change deleted the
 *    signed-in account's pages+data caches — the first offline load
 *    wiped the offline store and rendered the personal surfaces as
 *    guest state. Now the account's own session answer is cached in
 *    that account's data cache under the stricter rules in
 *    networkFirstApiData, so offline the app resolves as that account
 *    and renders its on-device data. Online answers are always
 *    authoritative (NetworkFirst) and re-cache; a cached session is
 *    only ever read from the CURRENT recorded partition's data cache,
 *    so no session answer can cross accounts. The write is body-gated
 *    (red re-review, PR 663, C1): a session response is written only
 *    when the account its body names derives to the recorded
 *    partition — a cached signed-out answer under an account partition
 *    re-creates the probe-3 wipe, because the next cold offline load
 *    would serve it, confirm it, post `anon` and delete the account's
 *    offline caches.
 *  - Navigations to /admin, /promoter, /account, /login, /signup and
 *    /api/* are network only, never cached.
 *
 * This file cannot import lib/pwa.ts, so it carries its own copy of the
 * policy lists. Keep the two in sync: lib/pwa.test.ts reads this file
 * from disk and asserts its VERSION, CACHEABLE_API_PATHS,
 * EXCLUDED_NAVIGATION_PREFIXES and STATIC_PATHS equal the lib exports.
 * For that parsing to stay robust, those declarations MUST remain
 * simple literals — one single-quoted string for VERSION, arrays of
 * single-quoted string literals for the lists. No expressions, no
 * concatenation, no template strings in them.
 * Bump VERSION on any change here: activate deletes other versions'
 * caches, so no device can be trapped on a stale shell.
 */
'use strict';

var VERSION = 'v5';
var PREFIX = 'vibepeep-pwa';
var STATIC_CACHE = PREFIX + '-' + VERSION + '-static';
var META_CACHE = PREFIX + '-' + VERSION + '-meta';
var PARTITION_KEY = '/__vibepeep/active-partition';
var MAX_PAGES_PER_PARTITION = 30;
var OFFLINE_URL = '/offline.html';

/** @type {any} */
var swSelf = self;

var CACHEABLE_API_PATHS = [
  '/api/me/saved',
  '/api/me/itinerary',
  '/api/auth/session',
];

var EXCLUDED_NAVIGATION_PREFIXES = [
  '/admin',
  '/promoter',
  '/account',
  '/login',
  '/signup',
  '/api',
];
var STATIC_PATHS = [
  '/favicon.ico',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  '/vibepeep-icon.png',
  '/vibepeep-icon.svg',
  '/manifest.webmanifest',
  '/offline.html',
];

/**
 * @param {string} partition
 */
function pagesCacheName(partition) {
  return PREFIX + '-' + VERSION + '-pages-' + partition;
}

/**
 * @param {string} partition
 */
function dataCacheName(partition) {
  return PREFIX + '-' + VERSION + '-data-' + partition;
}

/**
 * @param {unknown} partition
 */
function isValidPartition(partition) {
  return (
    typeof partition === 'string' &&
    (partition === 'anon' || /^[a-f0-9]{64}$/.test(partition))
  );
}

/* SHA-256 hex of a user id — the same derivation lib/pwa.ts performs
 * in partitionForUserId, so a partition derived here is comparable to
 * the recorded partition the page posted. */
/**
 * @param {string} userId
 */
async function partitionForUserId(userId) {
  var digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(userId),
  );
  return Array.from(new Uint8Array(digest))
    .map(function (byte) { return byte.toString(16).padStart(2, '0'); })
    .join('');
}

/* The account id a session body names, or null when it names none.
 * Mirrors sessionUserIdFromBody in lib/pwa.ts. */
/**
 * @param {any} body
 */
function sessionUserIdFromBody(body) {
  if (!body || typeof body !== 'object') return null;
  var user = body.user;
  if (!user || typeof user !== 'object') return null;
  return typeof user.id === 'string' && user.id.length > 0 ? user.id : null;
}

/* The C1 body-match gate (red re-review, PR 663): a session response
 * may be written into the recorded partition's data cache ONLY when
 * the account its body names derives to exactly that recorded
 * partition. A body naming no account (a signed-out `{}`, a revoked
 * session, an unparseable body) never writes and never overwrites an
 * existing entry; a body naming a different account never writes
 * either (the partition post will switch partitions and delete this
 * cache shortly anyway). Mirrors shouldCacheSessionResponse in
 * lib/pwa.ts; the parity test in lib/pwa.test.ts asserts this gate's
 * structural markers survive in this file. WHY it matters: a cached
 * signed-out answer under an account partition re-creates the probe-3
 * wipe — the next cold offline load serves it, the page confirms it,
 * posts `anon`, and the worker deletes the account's offline caches. */
/**
 * @param {any} body
 * @param {string} recordedPartition
 */
async function sessionBodyMatchesPartition(body, recordedPartition) {
  var userId = sessionUserIdFromBody(body);
  if (!userId) return false;
  if (!recordedPartition || recordedPartition === 'anon') return false;
  var derivedPartition = await partitionForUserId(userId);
  return derivedPartition === recordedPartition;
}

/**
 * @param {string} name
 */
function isPartitionedCacheName(name) {
  return (
    name.indexOf(PREFIX + '-') === 0 &&
    (name.indexOf('-pages-') !== -1 || name.indexOf('-data-') !== -1)
  );
}

/**
 * @param {string} name
 */
function partitionOfCacheName(name) {
  var marker = name.indexOf('-pages-') !== -1 ? '-pages-' : '-data-';
  return name.slice(name.indexOf(marker) + marker.length);
}

/**
 * @param {string} pathname
 */
function isExcludedNavigationPath(pathname) {
  return EXCLUDED_NAVIGATION_PREFIXES.some(function (prefix) {
    return pathname === prefix || pathname.indexOf(prefix + '/') === 0;
  });
}

/**
 * @param {string} pathname
 */
function isStaticPath(pathname) {
  return (
    pathname.indexOf('/_next/static/') === 0 ||
    pathname.indexOf('/brand/') === 0 ||
    STATIC_PATHS.indexOf(pathname) !== -1
  );
}

/* Mirrors classifyPwaRequest in lib/pwa.ts. */
/**
 * @param {Request} request
 * @param {URL} url
 */
function classify(request, url) {
  if (request.method !== 'GET') return 'never';
  if (url.origin !== self.location.origin) return 'never';
  var pathname = url.pathname;
  if (isStaticPath(pathname)) return 'static';
  if (pathname === '/api' || pathname.indexOf('/api/') === 0) {
    return CACHEABLE_API_PATHS.indexOf(pathname) !== -1 ? 'api-data' : 'never';
  }
  if (request.mode === 'navigate') {
    return isExcludedNavigationPath(pathname) ? 'never' : 'navigation';
  }
  return 'never';
}

/* Only a plain, complete HTTP 200 may be cached: never an error, an opaque
 * response, a `Vary: *` response or a range/206 partial. */
/**
 * @param {Request} request
 * @param {Response} response
 */
function isCacheable(request, response) {
  if (!response || response.status !== 200) return false;
  if (response.type === 'opaque' || response.type === 'opaqueredirect') {
    return false;
  }
  if (request.headers.has('range') || response.headers.has('content-range')) {
    return false;
  }
  var vary = response.headers.get('vary');
  if (vary) {
    var parts = vary.split(',').map(function (part) { return part.trim(); });
    if (parts.indexOf('*') !== -1) return false;
  }
  return true;
}

/* The meta record is JSON: {partition, epoch}. The epoch is the purge
 * guard (red review, PR #663): a purge increments it, and every cache
 * write captures partition+epoch before its fetch and re-reads the
 * record before cache.put — if either changed, the write is skipped.
 * Without it, a request that was in flight across a sign-out purge
 * could recreate the just-deleted data/pages cache and repopulate it
 * with the previous account's response. */
async function getMetaRecord() {
  try {
    var meta = await caches.open(META_CACHE);
    var recorded = await meta.match(PARTITION_KEY);
    if (!recorded) return null;
    var text = (await recorded.text()).trim();
    try {
      var parsed = JSON.parse(text);
      return {
        partition: isValidPartition(parsed.partition)
          ? parsed.partition
          : null,
        epoch: typeof parsed.epoch === 'number' ? parsed.epoch : 0,
      };
    } catch (err) {
      // A bare partition string (pre-epoch record): read it as epoch 0.
      return {
        partition: isValidPartition(text) ? text : null,
        epoch: 0,
      };
    }
  } catch (err) {
    return null;
  }
}

async function getActivePartition() {
  var record = await getMetaRecord();
  return record ? record.partition : null;
}

/**
 * @param {any} record
 */
async function writeMetaRecord(record) {
  var meta = await caches.open(META_CACHE);
  await meta.put(
    PARTITION_KEY,
    new Response(JSON.stringify(record), {
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

/* Serialisation for meta-record writes (red re-review, PR 663,
 * round 4): setActivePartition and purgeAccountCaches both read,
 * await, then write the shared meta record, so two legitimately
 * ordered messages could otherwise interleave at those awaits and
 * apply out of order — the later message's record overwritten by
 * the earlier one's late write. The message handler therefore runs
 * both through this promise chain, so each handler runs to
 * completion before the next starts and meta-record writes apply
 * in message-arrival order. The chain itself never rejects, so one
 * failed handler cannot wedge the writes behind it. */
var metaWriteChain = Promise.resolve();
/**
 * @param {() => Promise<any>} task
 */
function serialiseMetaWrite(task) {
  var run = metaWriteChain.then(task, task);
  metaWriteChain = run.then(
    function () {},
    function () {},
  );
  return run;
}

/* True only when the record still says exactly what the caller captured
 * before its fetch — same partition, same (un-purged) epoch. */
/**
 * @param {any} record
 * @param {string} partition
 * @param {number} epoch
 */
function metaRecordStill(record, partition, epoch) {
  return !!record && record.partition === partition && record.epoch === epoch;
}

/**
 * @param {string} activePartition
 */
async function deleteOtherPartitions(activePartition) {
  var names = await caches.keys();
  await Promise.all(
    names
      .filter(function (name) {
        return (
          isPartitionedCacheName(name) &&
          partitionOfCacheName(name) !== activePartition
        );
      })
      .map(function (name) { return caches.delete(name); }),
  );
}

/**
 * @param {string} partition
 */
async function setActivePartition(partition) {
  if (!isValidPartition(partition)) return;
  var record = await getMetaRecord();
  var previous = record ? record.partition : null;
  var epoch = record ? record.epoch : 0;
  // Delete the other partitions' caches BEFORE writing the new meta
  // record: if the worker dies mid-switch, the record still names the
  // old partition while its caches are already gone — fail-closed —
  // rather than naming the new account while the old account's caches
  // survive beside it.
  if (previous !== partition) await deleteOtherPartitions(partition);
  await writeMetaRecord({ partition: partition, epoch: epoch });
}

async function purgeAccountCaches() {
  var record = await getMetaRecord();
  var epoch = (record ? record.epoch : 0) + 1;
  var names = await caches.keys();
  await Promise.all(
    names
      .filter(isPartitionedCacheName)
      .map(function (name) { return caches.delete(name); }),
  );
  // The meta cache itself is NOT deleted: the record must survive with
  // its incremented epoch and no partition, so an in-flight request
  // that captured the old partition+epoch can see the world changed
  // and skip its cache.put instead of recreating a purged cache. With
  // no partition recorded, partitioned reads/writes fail closed.
  await writeMetaRecord({ partition: null, epoch: epoch });
}

/**
 * @param {Cache} cache
 */
async function trimPagesCache(cache) {
  var keys = await cache.keys();
  var excess = keys.length - MAX_PAGES_PER_PARTITION;
  for (var i = 0; i < excess; i += 1) {
    await cache.delete(keys[i]);
  }
}

/**
 * @param {Request} request
 * @param {any} event
 */
async function staleWhileRevalidate(request, event) {
  var cache = await caches.open(STATIC_CACHE);
  var cached = await cache.match(request);
  var network = fetch(request)
    .then(async function (response) {
      if (isCacheable(request, response)) {
        // The put is swallowed separately (red re-review, PR 663): a
        // throwing put (Vary: *, quota) must not turn a successful
        // fetch into a cache miss / error for the caller.
        try {
          await cache.put(request, response.clone());
        } catch (putErr) {
          // Best-effort: the live response is still returned below.
        }
      }
      return response;
    })
    .catch(function () { return null; });
  // When the cached copy is served, nothing else awaits the background
  // revalidation — hand it to the fetch event's waitUntil so the worker
  // is not terminated before the fresh copy lands in the cache.
  if (event) event.waitUntil(network);
  return cached || (await network) || Response.error();
}

/* Document-content guard: cached documents are shells/public data only
 * today — the Saved page renders no personal data server-side and the
 * Itinerary page is client-rendered from its (partitioned) data — so a
 * cached document cannot carry one account's personal content to
 * another. That is a property of the pages, not of this worker: any
 * non-excluded page that gains server-rendered personalisation must
 * join EXCLUDED_NAVIGATION_PREFIXES above in the same change. */
/**
 * @param {Request} request
 */
async function networkFirstNavigation(request) {
  var record = await getMetaRecord();
  var partition = record ? record.partition : null;
  var epoch = record ? record.epoch : 0;
  var response;
  try {
    response = await fetch(request);
  } catch (err) {
    if (partition) {
      var pages = await caches.open(pagesCacheName(partition));
      var cachedPage = await pages.match(request);
      if (cachedPage) return cachedPage;
    }
    var staticCache = await caches.open(STATIC_CACHE);
    var offline = await staticCache.match(OFFLINE_URL);
    if (offline) return offline;
    throw err;
  }
  // The fetch succeeded: the live response is returned whatever the
  // cache write does. The put lives OUTSIDE the fetch try (red
  // re-review, PR 663) so a throwing put (Vary: *, quota) can never
  // fall into the catch above and serve a stale cached page instead
  // of the live response just fetched.
  // Fail-closed: no recorded partition, no partitioned write — the page
  // is served from the network and simply is not kept for offline.
  if (partition && isCacheable(request, response)) {
    try {
      // Purge-epoch guard: if a purge or partition change landed while
      // this fetch was in flight, skip the write rather than recreate
      // a just-deleted cache under a dead partition.
      var current = await getMetaRecord();
      if (metaRecordStill(current, partition, epoch)) {
        var cache = await caches.open(pagesCacheName(partition));
        await cache.put(request, response.clone());
        await trimPagesCache(cache);
      }
    } catch (putErr) {
      // Best-effort: a failed write never masks the live response.
    }
  }
  return response;
}

/**
 * @param {Request} request
 */
async function networkFirstApiData(request) {
  var record = await getMetaRecord();
  var partition = record ? record.partition : null;
  var epoch = record ? record.epoch : 0;
  // Saved/Itinerary responses are personal: they are cached only while a
  // real account partition is active — never for `anon`, never with no
  // partition recorded.
  var canCache = !!partition && partition !== 'anon';
  // The session answer is held to the same conditions, and they are
  // stricter for it in effect: its cache key carries no `?owner=`
  // discriminator, so the partition's data cache name is the ONLY
  // isolation — the entry is written to, and read back from, the data
  // cache of the partition recorded above and no other. It therefore
  // dies with that cache: the sign-out purge and any partition change
  // delete it along with the account's saved/itinerary entries, so no
  // cached session can survive the sign-out that ends it. A session
  // response seen while `anon` or unpartitioned (a signed-out answer,
  // `{}`) is never written anywhere. On top of that, the session write
  // is body-gated (sessionBodyMatchesPartition, C1 above): even under
  // a real account partition, only a body naming THAT account writes.
  var isSessionRequest = false;
  try {
    isSessionRequest =
      new URL(request.url).pathname === '/api/auth/session';
  } catch (err) {
    isSessionRequest = false;
  }
  var response;
  try {
    response = await fetch(request);
  } catch (err) {
    if (canCache) {
      var data = await caches.open(dataCacheName(partition));
      var cachedData = await data.match(request);
      if (cachedData) return cachedData;
    }
    throw err;
  }
  // The fetch succeeded: the live response is returned whatever the
  // cache write does. The put lives OUTSIDE the fetch try (red
  // re-review, PR 663) so a throwing put (Vary: *, quota) can never
  // fall into the catch above and serve a stale cached response
  // instead of the live response just fetched.
  if (canCache && isCacheable(request, response)) {
    try {
      var shouldWrite = true;
      if (isSessionRequest) {
        // C1 body-match gate: parse a CLONE (the live response body
        // stays untouched for the page) and write only when the body
        // names the recorded account. No write — and no overwrite of
        // any existing entry — for a signed-out, revoked, unparseable
        // or different-account body; the existing entry, if any, is
        // left exactly as it was.
        var sessionBody = null;
        try {
          sessionBody = await response.clone().json();
        } catch (parseErr) {
          sessionBody = null;
        }
        shouldWrite = await sessionBodyMatchesPartition(
          sessionBody,
          partition,
        );
      }
      if (shouldWrite) {
        // Purge-epoch guard, as in networkFirstNavigation: a purge or
        // partition change during the fetch voids this write. The
        // record is re-read AFTER the (async) body gate, so a change
        // that landed while the body was being parsed also voids it.
        var current = await getMetaRecord();
        if (metaRecordStill(current, partition, epoch)) {
          var cache = await caches.open(dataCacheName(partition));
          await cache.put(request, response.clone());
        }
      }
    } catch (putErr) {
      // Best-effort: a failed write never masks the live response.
    }
  }
  return response;
}

swSelf.addEventListener('install', function (/** @type {any} */ event) {
  event.waitUntil(
    (async function () {
      // Pre-cache the offline fallback so the very first offline cold
      // navigation has something honest to show.
      try {
        var cache = await caches.open(STATIC_CACHE);
        await cache.add(OFFLINE_URL);
      } catch (err) {
        // Best-effort: a failed pre-cache must not block the update.
      }
      await swSelf.skipWaiting();
    })(),
  );
});

swSelf.addEventListener('activate', function (/** @type {any} */ event) {
  event.waitUntil(
    (async function () {
      var names = await caches.keys();
      await Promise.all(
        names
          .filter(function (name) {
            return (
              name.indexOf(PREFIX + '-') === 0 &&
              name.indexOf(PREFIX + '-' + VERSION + '-') !== 0
            );
          })
          .map(function (name) { return caches.delete(name); }),
      );
      await swSelf.clients.claim();
    })(),
  );
});

swSelf.addEventListener('message', function (/** @type {any} */ event) {
  var data = event.data || {};
  if (data.type === 'vibepeep:set-partition') {
    // Serialised (see serialiseMetaWrite): meta-record writes apply
    // in message-arrival order, never interleaved.
    event.waitUntil(
      serialiseMetaWrite(function () {
        return setActivePartition(data.partition);
      }),
    );
  } else if (data.type === 'vibepeep:purge-account-caches') {
    event.waitUntil(
      serialiseMetaWrite(function () {
        return purgeAccountCaches();
      }),
    );
  }
});

swSelf.addEventListener('fetch', function (/** @type {any} */ event) {
  var request = event.request;
  if (request.method !== 'GET') return;
  var url;
  try {
    url = new URL(request.url);
  } catch (err) {
    return;
  }
  var rule = classify(request, url);
  if (rule === 'never') return;
  if (rule === 'static') {
    event.respondWith(staleWhileRevalidate(request, event));
  } else if (rule === 'navigation') {
    event.respondWith(networkFirstNavigation(request));
  } else if (rule === 'api-data') {
    event.respondWith(networkFirstApiData(request));
  }
});
