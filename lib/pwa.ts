'use client'

/**
 * PWA client module (Phase 1, Batch 1): service-worker registration,
 * per-account cache partitioning and the sign-out cache purge.
 *
 * Why partitioning exists: Saved and Itinerary are personal, and a shared
 * browser must never serve one account's cached pages or data to the next
 * account that signs in on it (the cross-account leak class, E2E-38). The
 * service worker therefore keeps pages/data in caches named for a partition
 * derived from the account id — SHA-256, never the raw id, so the id itself
 * is not written into cache names on the device — and the worker deletes
 * every other partition's caches the moment the active partition changes.
 *
 * The pure policy helpers below are the testable mirror of the rules in
 * `public/sw.js`. A service worker cannot import this module, so the worker
 * carries its own copy of the same lists; keep the two in sync — the tests
 * in `lib/pwa.test.ts` pin this side, and the worker is reviewed against it.
 */

export const PWA_CACHE_PREFIX = 'vibepeep-pwa'
/** Must match `VERSION` in public/sw.js. Bumped on any worker change. */
export const PWA_CACHE_VERSION = 'v5'

export const ANON_PARTITION = 'anon'

export const PWA_SET_PARTITION_MESSAGE = 'vibepeep:set-partition'
export const PWA_PURGE_MESSAGE = 'vibepeep:purge-account-caches'

/**
 * The only API responses the worker may ever cache (GET, HTTP 200 only,
 * real account partition only — see canCacheApiDataForPartition).
 *
 * `/api/auth/session` is on this list as the offline session bridge
 * (pre-live audit, PR #663, probe 3): when it was never cached, a cold
 * offline document load resolved as signed-out, the `anon` partition
 * was posted, and the worker deleted the signed-in account's caches —
 * the feature could not work. Cached inside the account's own data
 * cache, the account's last session answer lets the app resolve as
 * that account offline and render its on-device data; online answers
 * are always authoritative (NetworkFirst) and re-cache, and the entry
 * is purged with the rest of the partition's data cache on sign-out.
 */
export const CACHEABLE_API_PATHS: readonly string[] = [
  '/api/me/saved',
  '/api/me/itinerary',
  '/api/auth/session',
]

/** The session endpoint whose cached answer bridges offline loads. */
export const SESSION_API_PATH = '/api/auth/session'

/**
 * Whether the worker may write an allowlisted API response at all:
 * only while a real account partition is recorded — never for `anon`,
 * never with no partition recorded (fail-closed), never for a malformed
 * partition. The worker applies exactly this rule in
 * networkFirstApiData (public/sw.js); this mirror exists so the rule is
 * pinned by unit tests on this side too. For the session endpoint this
 * is the load-bearing condition: a signed-out session answer (`{}`)
 * seen under `anon` or no partition is never cached anywhere.
 */
export function canCacheApiDataForPartition(
  partition: string | null | undefined,
): boolean {
  return isValidPartition(partition) && partition !== ANON_PARTITION
}

/**
 * The account id a `/api/auth/session` response body names, or null
 * when the body is an empty/signed-out session (or anything else that
 * does not carry a user id). Pure so the definitive-sign-out probe in
 * ensurePwaPartition is testable without a network.
 */
export function sessionUserIdFromBody(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const user = (body as { user?: unknown }).user
  if (!user || typeof user !== 'object') return null
  const id = (user as { id?: unknown }).id
  return typeof id === 'string' && id.length > 0 ? id : null
}

/**
 * Whether a `/api/auth/session` response body may be written into the
 * recorded partition's data cache — the page-side mirror of the
 * worker's C1 body-match gate (red re-review, PR 663). True ONLY when
 * the body names an account whose derived partition EQUALS the
 * recorded partition. A body naming no account (signed-out, revoked,
 * unparseable), a body naming a different account, and any body seen
 * under `anon` or no recorded partition all return false: no write,
 * and no overwrite of any existing entry. WHY: a cached signed-out
 * answer under an account partition re-creates the probe-3 wipe — the
 * next cold offline load serves it, confirms it, posts `anon`, and
 * the worker deletes the account's offline caches.
 */
export async function shouldCacheSessionResponse(
  body: unknown,
  recordedPartition: string | null | undefined,
): Promise<boolean> {
  if (!canCacheApiDataForPartition(recordedPartition)) return false
  const userId = sessionUserIdFromBody(body)
  if (!userId) return false
  const derived = await partitionForUserId(userId)
  return derived === recordedPartition
}

export type SessionProbeResult =
  | { definitive: true; userId: string | null }
  | { definitive: false }

/**
 * Classify a session-probe response — the C2 rule (red re-review,
 * PR 663). The probe is definitive ONLY for HTTP 200 with a parseable
 * JSON body that is an object or the JSON literal null: a user id
 * means that account, no user id means signed-out — and null IS the
 * signed-out answer Auth.js v5 gives (see the round-5 note in the
 * function body). Any non-200 status (a 500/429/error page from
 * an endpoint that has historically taken 10-20s and failed under DB
 * load), an unparseable body, or a non-object body (array, string,
 * number) is NOT definitive — the caller posts nothing, exactly as
 * for a thrown fetch. Pure so the rule is pinned by literal tests.
 */
export function sessionProbeResult(
  status: number,
  body: unknown,
  bodyParseFailed: boolean = false,
): SessionProbeResult {
  if (status !== 200) return { definitive: false }
  if (bodyParseFailed) return { definitive: false }
  // Round 5 (pre-live re-audit, PR 663, probe 1): a parseable JSON
  // null body IS a definitive signed-out answer. Auth.js v5
  // (next-auth 5.0.0-beta.32, the handlers exported from auth.ts)
  // answers a signed-out session request with the JSON literal null,
  // not the empty object NextAuth v4 returned — the original C2 rule
  // classified that null as a non-object non-answer, so the probe
  // never ruled for a genuinely signed-out user, the post callback
  // in runGuardedSessionProbe never ran, and registration — which
  // lives only inside that post path (postForUser) — was never
  // reached: a fresh anonymous context never registered the worker
  // at all, while signed-in resolutions (whose probe body is an
  // object naming the user) registered fine. A parseable null can
  // only be the endpoint's own signed-out answer: an unparseable
  // body is caught by the bodyParseFailed check above, and a thrown
  // fetch (offline, no cached answer) never reaches this function,
  // so the probe-3 offline protection is unchanged.
  if (body === null) return { definitive: true, userId: null }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { definitive: false }
  }
  return { definitive: true, userId: sessionUserIdFromBody(body) }
}

/**
 * A monotonic generation guard for partition postings — the C3 rule
 * (red re-review, PR 663). Every ensurePwaPartition invocation
 * advances the generation; a slow probe captures its generation
 * before probing and may post its result only while that generation
 * is still current. A factory (not a singleton export) so the guard
 * logic is unit-testable in isolation, in the injectable style of
 * attemptSignOut in lib/sign-out.ts.
 */
export interface PwaGenerationGuard {
  advance: () => number
  isCurrent: (generation: number) => boolean
  current: () => number
}

export function createPwaGenerationGuard(): PwaGenerationGuard {
  let generation = 0
  return {
    advance: () => {
      generation += 1
      return generation
    },
    isCurrent: (candidate) => candidate === generation,
    current: () => generation,
  }
}

/** The module-level guard every partition posting is sequenced by. */
export const pwaPartitionGuard = createPwaGenerationGuard()

export type GuardedProbeOutcome = 'posted' | 'not-definitive' | 'superseded'

/**
 * Run a session probe under the generation guard and post its result
 * only if it is definitive AND still current — the C3 sequencing at
 * the heart of ensurePwaPartition's null path, injectable so the
 * stale-probe race is unit-testable without a network or a worker.
 * `post` receives the probe's user id (null means definitive
 * signed-out, i.e. post `anon`).
 */
export async function runGuardedSessionProbe(
  probe: () => Promise<SessionProbeResult>,
  post: (userId: string | null) => Promise<void>,
  guard: PwaGenerationGuard,
): Promise<GuardedProbeOutcome> {
  const captured = guard.advance()
  const result = await probe()
  if (!result.definitive) return 'not-definitive'
  // A newer ensurePwaPartition invocation (e.g. a sign-in) superseded
  // this probe while it was in flight: post NOTHING. Posting the
  // stale result last would delete the newer account's caches and,
  // because the newer caller already marked its partition posted,
  // nothing would ever re-post.
  if (!guard.isCurrent(captured)) return 'superseded'
  await post(result.userId)
  return 'posted'
}

/**
 * Paths whose navigations are never cached and never served from cache:
 * account, auth and staff surfaces must always come from the network, so a
 * signed-out or different account can never be shown a cached copy.
 */
export const EXCLUDED_NAVIGATION_PREFIXES: readonly string[] = [
  '/admin',
  '/promoter',
  '/account',
  '/login',
  '/signup',
  '/api',
]

/** Brand icons and the manifest: content-stable, safe to share across accounts. */
export const STATIC_PATHS: ReadonlySet<string> = new Set([
  '/favicon.ico',
  '/icon-192.png',
  '/icon-512.png',
  '/apple-touch-icon.png',
  '/vibepeep-icon.png',
  '/vibepeep-icon.svg',
  '/manifest.webmanifest',
  '/offline.html',
])

export type PwaRequestClass = 'static' | 'navigation' | 'api-data' | 'never'

export function isValidPartition(partition: unknown): partition is string {
  return (
    typeof partition === 'string' &&
    (partition === ANON_PARTITION || /^[a-f0-9]{64}$/.test(partition))
  )
}

export function staticCacheName(version: string = PWA_CACHE_VERSION): string {
  return `${PWA_CACHE_PREFIX}-${version}-static`
}

export function metaCacheName(version: string = PWA_CACHE_VERSION): string {
  return `${PWA_CACHE_PREFIX}-${version}-meta`
}

export function pagesCacheName(
  partition: string,
  version: string = PWA_CACHE_VERSION,
): string {
  return `${PWA_CACHE_PREFIX}-${version}-pages-${partition}`
}

export function dataCacheName(
  partition: string,
  version: string = PWA_CACHE_VERSION,
): string {
  return `${PWA_CACHE_PREFIX}-${version}-data-${partition}`
}

/**
 * True for the worker's meta cache of ANY version (the cache that records
 * the active partition). The sign-out purge deletes these too — across
 * versions, not just the current one — because a surviving meta record
 * would let a worker keep treating a dead partition as active. Kept
 * separate from isPartitionedCacheName so that helper's meaning (pages/
 * data only) does not silently change for its other callers.
 */
export function isMetaCacheName(name: string): boolean {
  return (
    name.startsWith(`${PWA_CACHE_PREFIX}-`) && name.endsWith('-meta')
  )
}

/** True for the per-partition pages/data caches (never static or meta). */
export function isPartitionedCacheName(name: string): boolean {
  return (
    name.startsWith(`${PWA_CACHE_PREFIX}-`) &&
    (name.includes('-pages-') || name.includes('-data-'))
  )
}

/** Segment-aware prefix match: '/admin' matches '/admin/x', not '/administer'. */
export function isExcludedNavigationPath(pathname: string): boolean {
  return EXCLUDED_NAVIGATION_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  )
}

export function isStaticPath(pathname: string): boolean {
  return (
    pathname.startsWith('/_next/static/') ||
    pathname.startsWith('/brand/') ||
    STATIC_PATHS.has(pathname)
  )
}

/**
 * Which cache rule applies to a request — the single classification the
 * worker's fetch handler mirrors. Anything not positively classified is
 * 'never': the worker does not intercept it at all.
 */
export function classifyPwaRequest(input: {
  url: string
  method?: string
  mode?: string
  origin?: string
}): PwaRequestClass {
  if ((input.method ?? 'GET').toUpperCase() !== 'GET') return 'never'
  let url: URL
  // The fallback origin is the production origin, so a cross-origin URL is
  // recognised as such even when the caller does not pass an origin.
  const base = input.origin ?? 'https://outza-outza.vercel.app'
  try {
    url = new URL(input.url, base)
  } catch {
    return 'never'
  }
  // Cross-origin requests are never intercepted.
  if (url.origin !== new URL(base).origin) return 'never'
  const { pathname } = url
  if (isStaticPath(pathname)) return 'static'
  if (pathname.startsWith('/api/') || pathname === '/api') {
    return CACHEABLE_API_PATHS.includes(pathname) ? 'api-data' : 'never'
  }
  if (input.mode === 'navigate') {
    return isExcludedNavigationPath(pathname) ? 'never' : 'navigation'
  }
  return 'never'
}

/**
 * A response may be written to a cache only when it is a plain, complete,
 * successful one: never an error, an opaque cross-origin response, a
 * `Vary: *` response (uncacheable by definition) or a range/206 partial.
 */
export function isCacheableResponseLike(input: {
  status: number
  type?: string
  vary?: string | null
  hasContentRange?: boolean
  hasRangeRequest?: boolean
}): boolean {
  if (input.status !== 200) return false
  if (input.type === 'opaque' || input.type === 'opaqueredirect') return false
  if (input.hasContentRange || input.hasRangeRequest) return false
  if (input.vary && input.vary.split(',').map((part) => part.trim()).includes('*')) {
    return false
  }
  return true
}

/**
 * Derive the cache partition for an account: SHA-256 hex of the user id, or
 * the shared `anon` partition when signed out. Deterministic per account and
 * distinct between accounts, without exposing the raw id on the device.
 */
export async function partitionForUserId(
  userId: string | null | undefined,
): Promise<string> {
  if (!userId) return ANON_PARTITION
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(userId),
  )
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function serviceWorkerSupported(): boolean {
  return (
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator
  )
}

/**
 * Register the worker once. `updateViaCache: 'none'` means the browser
 * always revalidates /sw.js itself, so a new deploy's worker is never held
 * back by an HTTP-cached old worker script.
 */
export async function registerPwaServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!serviceWorkerSupported()) return null
  try {
    return await navigator.serviceWorker.register('/sw.js', {
      updateViaCache: 'none',
    })
  } catch {
    // Registration failing (old browser, private mode) must never break the
    // page: the site simply runs without offline support, as it did before.
    return null
  }
}

function postToWorker(message: unknown): void {
  if (!serviceWorkerSupported()) return
  const controller = navigator.serviceWorker.controller
  if (controller) {
    controller.postMessage(message)
    return
  }
  // No controller yet (first visit, worker still installing): the active
  // worker from `ready` is the one that will control the next navigation,
  // and it records the partition in its meta cache for then.
  void navigator.serviceWorker.ready
    .then((registration) => registration.active?.postMessage(message))
    .catch(() => {})
}

interface PartitionMemoEntry {
  userId: string | null
  promise: Promise<void>
}

/**
 * The injectable seams of the partition ensurer, in the style of
 * attemptSignOut in lib/sign-out.ts: production wires the real
 * registration, session probe and worker post; tests wire deferred
 * fakes so the REAL ensure logic (not a simulation of it) can be
 * driven through the C3 races without a browser or a network.
 */
export interface PwaPartitionDeps {
  register: () => Promise<unknown>
  probe: () => Promise<SessionProbeResult>
  postPartition: (partition: string) => Promise<void>
  derivePartition?: (userId: string | null) => Promise<string>
}

export interface PwaPartitionEnsurer {
  ensure: (
    userId: string | null,
    options?: { force?: boolean },
  ) => Promise<void>
  postForUser: (
    userId: string | null,
    options?: { force?: boolean; generation?: number },
  ) => Promise<void>
}

/**
 * Build an ensurer with its own memo and generation guard. The
 * memoised register + post at its heart is postForUser; ensure adds
 * the definitive-sign-out probe rule on the null path.
 *
 * At-post-time validity (red re-review, PR 663, C3, round 4): a post
 * lands only if it is still the CURRENT invocation's post when the
 * registration await settles. The probe path proves that with the
 * generation it carries (checked below, exactly as before). A direct
 * post carries no generation — a duplicate call for the same account
 * advances the guard yet must not invalidate the in-flight post it
 * joins — so it proves currency by memo-entry identity instead:
 * postForUser captures its memo ENTRY OBJECT, and at post time skips
 * the post if the memo no longer points at that entry. A newer
 * invocation for a different account (or a probe result) replaces
 * the entry, so the stale post is skipped; a duplicate same-account
 * call returns the SAME entry, so the shared post survives and lands
 * exactly once.
 */
export function createPwaPartitionEnsurer(
  deps: PwaPartitionDeps,
  guard: PwaGenerationGuard = createPwaGenerationGuard(),
): PwaPartitionEnsurer {
  let partitionMemo: PartitionMemoEntry | null = null

  function postForUser(
    userId: string | null,
    options: { force?: boolean; generation?: number } = {},
  ): Promise<void> {
    if (!options.force && partitionMemo?.userId === userId) {
      return partitionMemo.promise
    }
    const entry: PartitionMemoEntry = {
      userId,
      promise: Promise.resolve(),
    }
    const promise = (async () => {
      try {
        await deps.register()
        // Probe path, unchanged: a carried generation that is no
        // longer current means a newer invocation superseded this
        // post while registration was in flight — skip it.
        if (
          options.generation !== undefined &&
          !guard.isCurrent(options.generation)
        ) {
          return
        }
        // Direct path (and a second net for the probe path): if the
        // memo no longer points at THIS entry, a newer invocation
        // replaced it while registration was in flight and this post
        // is stale — skip it; the newer invocation posts its own
        // partition. A duplicate same-account call never replaces
        // the entry, so it cannot trip this check.
        if (partitionMemo !== entry) return
        const partition = await (deps.derivePartition ?? partitionForUserId)(
          userId,
        )
        // Derivation is itself an await: re-check before posting, so
        // a newer invocation landing during it still wins.
        if (partitionMemo !== entry) return
        await deps.postPartition(partition)
      } catch {
        // Never reject: a partition failure must not block account
        // sync — with no working worker there is no cache risk to
        // gate against.
      }
    })()
    entry.promise = promise
    partitionMemo = entry
    return promise
  }

  function ensure(
    userId: string | null,
    options: { force?: boolean } = {},
  ): Promise<void> {
    if (userId !== null) {
      // A definitive account resolution advances the generation
      // FIRST, so any probe still in flight from an earlier
      // signed-out resolution is superseded and will post nothing
      // when it lands. The post itself carries no generation: it is
      // validated at post time by memo-entry identity (see
      // createPwaPartitionEnsurer), which is what lets a duplicate
      // same-account call join this post instead of invalidating it.
      guard.advance()
      return postForUser(userId, options)
    }
    return (async () => {
      try {
        await runGuardedSessionProbe(
          deps.probe,
          (probedUserId) =>
            postForUser(probedUserId, {
              ...options,
              // Carry the guard's CURRENT generation (the one
              // runGuardedSessionProbe just validated) so the
              // at-post-time generation check inside postForUser can
              // still skip this post if a newer invocation lands
              // while registration is in flight.
              generation: guard.current(),
            }),
          guard,
        )
      } catch {
        // Never reject (see postForUser): callers gate syncs on
        // this, and a partition failure must not block them.
      }
    })()
  }

  return { ensure, postForUser }
}

/**
 * Ask the session endpoint directly who is signed in, for the
 * definitive-sign-out rule in ensurePwaPartition. Only a CLEAN answer
 * rules (red re-review, PR 663, C2): HTTP 200 with a parseable JSON
 * object body or the JSON literal null — a body naming a user is
 * that account; an empty session (an empty object, or the null body
 * Auth.js v5 actually answers with) is a definitive signed-out. A non-200 status, an
 * unparseable or non-object body, and a THROWN fetch (the endpoint
 * unreachable, i.e. offline with no cached session answer for the
 * worker to serve) are all NOT definitive: nothing is posted.
 * (Offline WITH a cached session answer, this fetch is served that
 * answer by the worker, so it still rules: the last account on this
 * device stays the offline identity.)
 */
async function probeSessionUserId(): Promise<SessionProbeResult> {
  try {
    const response = await fetch(SESSION_API_PATH)
    let body: unknown = null
    let bodyParseFailed = false
    try {
      body = await response.json()
    } catch {
      bodyParseFailed = true
    }
    return sessionProbeResult(response.status, body, bodyParseFailed)
  } catch {
    return { definitive: false }
  }
}

/**
 * Register the worker (if needed) and post the cache partition for
 * `userId`, resolving in ALL cases — service worker unsupported or
 * registration failing resolves too, because with no worker there is no
 * cache and therefore nothing for a caller to wait on. Memoised per
 * account id, so the session watchers share one post.
 *
 * Why callers gate on this (red review, PR #663): SavedSync fires the
 * first account sync the moment the session resolves. If that sync ran
 * before the new account's partition reached the worker, its response
 * was written under the PREVIOUS account's partition — and a failed
 * fetch could be answered from that partition's cache, persisting the
 * previous account's saves into the new account's store. Awaiting this
 * before the first sync closes that race; the `?owner=` discriminator
 * on the saved read (lib/saved.ts) is the second, independent layer.
 *
 * The `anon` partition is posted ONLY when signed-out is definitive
 * (pre-live audit, PR #663, probe 3): a `useSession` resolution of
 * "unauthenticated" is NOT proof of sign-out — on a cold offline load
 * the session fetch simply fails and the app resolves as signed-out
 * while the account's caches sit on the device, and posting `anon`
 * then made the worker delete them. So a null `userId` is confirmed
 * with a direct probe of the session endpoint first: if the probe
 * answers, its answer rules (empty session ⇒ `anon`; a user ⇒ that
 * user's partition); if the probe throws (endpoint unreachable —
 * offline), NOTHING is posted and the recorded partition is left
 * untouched, so the last account on this device remains the offline
 * identity.
 *
 * Sequencing (red re-review, PR 663, C3, completed in round 4):
 * the LAST invocation's posting is the one that lands, enforced at
 * post time by one gate per path — not by posting order alone. On
 * the probe path the gate is the monotonic pwaPartitionGuard: a probe
 * is slow (session fetches can take seconds); if the user signs in
 * while a signed-out probe is in flight, the sign-in's invocation
 * advances the generation, and the stale probe — even if it later
 * resolves as a definitive signed-out — posts NOTHING instead of
 * landing last, deleting the new account's caches and stranding the
 * worker on `anon` while the app is signed in. On the direct path
 * the gate is memo-entry identity (see createPwaPartitionEnsurer):
 * a direct post suspended at the registration await is skipped if a
 * newer invocation has since replaced its memo entry, while a
 * duplicate call for the same account shares the entry and so never
 * invalidates the post it joined.
 *
 * `force` bypasses the memo — used after a `controllerchange`, when a
 * mid-session worker update may have deleted the meta cache and the
 * partition must be posted again or offline caching silently pauses
 * for the rest of the session.
 */
const defaultPwaPartitionEnsurer = createPwaPartitionEnsurer(
  {
    register: () => registerPwaServiceWorker(),
    probe: () => probeSessionUserId(),
    postPartition: (partition) => postActivePartition(partition),
  },
  pwaPartitionGuard,
)

export function ensurePwaPartition(
  userId: string | null,
  options: { force?: boolean } = {},
): Promise<void> {
  return defaultPwaPartitionEnsurer.ensure(userId, options)
}

/** Tell the worker which account partition is active on this device now. */
export async function postActivePartition(partition: string): Promise<void> {
  if (!isValidPartition(partition)) return
  postToWorker({ type: PWA_SET_PARTITION_MESSAGE, partition })
}

/**
 * Delete every partitioned (per-account) cache AND every meta cache
 * (any version) from the page side — this works even while the worker is
 * asleep — and tell the worker to forget the recorded partition, so
 * nothing personal survives a sign-out on a shared device. The meta
 * caches go too: a surviving meta record names the dead account's
 * partition as active, which is exactly the stale-partition state the
 * red review's first-sync race exploited. Best-effort by design:
 * callers must not block on it.
 */
export async function purgeAccountCaches(): Promise<void> {
  try {
    if (typeof caches !== 'undefined') {
      const names = await caches.keys()
      await Promise.all(
        names
          .filter(
            (name) => isPartitionedCacheName(name) || isMetaCacheName(name),
          )
          .map((name) => caches.delete(name)),
      )
    }
  } catch {
    // A failed enumeration/delete leaves caches for the worker's own purge
    // message and the next partition change to clear; never throw into the
    // sign-out path.
  }
  postToWorker({ type: PWA_PURGE_MESSAGE })
}
