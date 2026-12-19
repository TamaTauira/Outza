import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SafeFetchError, assertPublicFetchUrl, isPrivateAddress, safeFetch, type SafeFetchFn, type SafeFetchLookup } from './safe-fetch'

/**
 * SSRF guard (Phase 2, F-02/F-03): every server-side fetch of a stored or
 * user-influenced URL must refuse private targets — literal, resolved, or
 * reached by redirect. DNS and fetch are stubbed through the guard's
 * injection seams, the same way the repo's other tests stub externals
 * (e.g. images.test.ts replaces globalThis.fetch).
 */

const DNS_TABLE: Record<string, string[]> = {
  'public.example': ['93.184.216.34'],
  'public6.example': ['2606:4700:4700::1111'],
  'also-public.example': ['8.8.8.8'],
  'private.example': ['10.0.0.5'],
  'loopback.example': ['127.0.0.1'],
  'metadata.example': ['169.254.169.254'],
  'cgnat.example': ['100.64.0.1'],
  'mixed.example': ['8.8.8.8', '192.168.1.1'],
  'v6loop.example': ['::1'],
}

const stubLookup: SafeFetchLookup = async (host) => DNS_TABLE[host] ?? []

type Route = { status: number; location?: string; body?: string }
function stubFetch(routes: Record<string, Route>, calls: string[]): SafeFetchFn {
  return async (url) => {
    const key = url.toString()
    calls.push(key)
    const route = routes[key]
    if (!route) return new Response('missing', { status: 404 })
    return new Response(route.body ?? null, {
      status: route.status,
      headers: route.location ? { location: route.location } : { 'content-type': 'image/jpeg' },
    })
  }
}

test('isPrivateAddress covers the blocked ranges and lets public addresses through', () => {
  for (const ip of [
    '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.0.1', '127.0.0.1', '0.0.0.0',
    '169.254.169.254', '100.64.0.0', '100.127.255.255', '224.0.0.1', '255.255.255.255',
    '192.0.2.1', '198.51.100.1', '203.0.113.1', '198.18.0.1',
    '::1', '::', 'fe80::1', 'fd00::1', 'fc00::1', 'ff02::1', '::ffff:10.0.0.1', '2001:db8::1',
    // IPv6 translation/encapsulation forms that embed an IPv4 address, and
    // deprecated site-local: the embedded/encapsulated target can be
    // private even though the outer address looks like public unicast.
    '64:ff9b::a9fe:a9fe', '64:ff9b::7f00:1', '2002:a9fe:a9fe::', '2001::a9fe:a9fe', 'fec0::1',
  ]) assert.equal(isPrivateAddress(ip), true, ip)
  for (const ip of [
    '8.8.8.8', '93.184.216.34', '172.15.0.1', '172.32.0.1', '100.63.255.255', '100.128.0.0',
    '2606:4700:4700::1111', '::ffff:8.8.8.8',
  ]) assert.equal(isPrivateAddress(ip), false, ip)
})

test('literal private, loopback, link-local and CGNAT hosts are rejected before any fetch', async () => {
  const calls: string[] = []
  const fetchFn = stubFetch({}, calls)
  for (const url of [
    'https://127.0.0.1/admin', 'https://10.1.2.3/x.jpg', 'https://192.168.1.1/x.jpg',
    'https://172.16.0.9/x.jpg', 'https://169.254.169.254/latest/meta-data',
    'https://100.64.0.1/x.jpg', 'https://[::1]/x.jpg', 'https://[fe80::1]/x.jpg',
    'https://localhost/x.jpg', 'https://foo.local/x.jpg', 'https://metadata.google.internal/x.jpg',
  ]) {
    await assert.rejects(safeFetch(url, { fetchFn, lookupFn: stubLookup }), SafeFetchError, url)
  }
  assert.deepEqual(calls, [])
})

test('a hostname resolving to a private address is rejected, even alongside a public answer', async () => {
  const calls: string[] = []
  const fetchFn = stubFetch({}, calls)
  for (const host of ['private.example', 'loopback.example', 'metadata.example', 'cgnat.example', 'mixed.example', 'v6loop.example']) {
    await assert.rejects(safeFetch(`https://${host}/x.jpg`, { fetchFn, lookupFn: stubLookup }), SafeFetchError, host)
  }
  assert.deepEqual(calls, [])
})

test('an unresolvable hostname fails closed', async () => {
  const calls: string[] = []
  await assert.rejects(
    safeFetch('https://no-such-host.example/x.jpg', { fetchFn: stubFetch({}, calls), lookupFn: stubLookup }),
    SafeFetchError,
  )
  assert.deepEqual(calls, [])
})

test('scheme policy is per call site and credentials in the URL are refused', async () => {
  const calls: string[] = []
  const fetchFn = stubFetch({ 'http://public.example/x.jpg': { status: 200, body: 'ok' } }, calls)
  // Default posture (image pipeline): http is allowed, as before.
  const res = await safeFetch('http://public.example/x.jpg', { fetchFn, lookupFn: stubLookup })
  assert.equal(res.status, 200)
  // The nl/img posture: https only.
  await assert.rejects(
    safeFetch('http://public.example/x.jpg', { fetchFn, lookupFn: stubLookup, schemes: ['https:'] }),
    SafeFetchError,
  )
  await assert.rejects(
    safeFetch('https://user:pass@public.example/x.jpg', { fetchFn, lookupFn: stubLookup }),
    SafeFetchError,
  )
})

test('a legitimate public URL passes and returns the response', async () => {
  const calls: string[] = []
  const fetchFn = stubFetch({ 'https://public.example/poster.jpg': { status: 200, body: 'jpeg-bytes' } }, calls)
  const res = await safeFetch('https://public.example/poster.jpg', { fetchFn, lookupFn: stubLookup })
  assert.equal(res.status, 200)
  assert.equal(await res.text(), 'jpeg-bytes')
  assert.deepEqual(calls, ['https://public.example/poster.jpg'])
})

test('a redirect chain of public URLs passes, with every hop fetched in order', async () => {
  const calls: string[] = []
  const fetchFn = stubFetch({
    'https://public.example/a.jpg': { status: 302, location: 'https://also-public.example/b.jpg' },
    'https://also-public.example/b.jpg': { status: 301, location: '/c.jpg' },
    'https://also-public.example/c.jpg': { status: 200, body: 'final' },
  }, calls)
  const res = await safeFetch('https://public.example/a.jpg', { fetchFn, lookupFn: stubLookup })
  assert.equal(res.status, 200)
  assert.equal(await res.text(), 'final')
  assert.deepEqual(calls, [
    'https://public.example/a.jpg',
    'https://also-public.example/b.jpg',
    'https://also-public.example/c.jpg',
  ])
})

test('a redirect hop to a private address is rejected and the private target is never fetched', async () => {
  const calls: string[] = []
  const fetchFn = stubFetch({
    'https://public.example/a.jpg': { status: 302, location: 'https://169.254.169.254/latest/meta-data' },
  }, calls)
  await assert.rejects(safeFetch('https://public.example/a.jpg', { fetchFn, lookupFn: stubLookup }), SafeFetchError)
  assert.deepEqual(calls, ['https://public.example/a.jpg'])
})

test('a redirect hop to a hostname resolving to a private address is rejected', async () => {
  const calls: string[] = []
  const fetchFn = stubFetch({
    'https://public.example/a.jpg': { status: 302, location: 'https://private.example/secret.jpg' },
  }, calls)
  await assert.rejects(safeFetch('https://public.example/a.jpg', { fetchFn, lookupFn: stubLookup }), SafeFetchError)
  assert.deepEqual(calls, ['https://public.example/a.jpg'])
})

test('a redirect loop is stopped by the hop cap', async () => {
  const calls: string[] = []
  const fetchFn = stubFetch({
    'https://public.example/loop.jpg': { status: 302, location: 'https://public.example/loop.jpg' },
  }, calls)
  await assert.rejects(
    safeFetch('https://public.example/loop.jpg', { fetchFn, lookupFn: stubLookup, maxRedirects: 3 }),
    /too many redirects/,
  )
  assert.equal(calls.length, 4) // initial fetch + 3 followed hops, then refusal
})

test('a rejection message names the host but never leaks the resolved non-public address', async () => {
  const calls: string[] = []
  const fetchFn = stubFetch({}, calls)
  await assert.rejects(
    safeFetch('https://private.example/x.jpg', { fetchFn, lookupFn: stubLookup }),
    (err: unknown) => {
      assert.ok(err instanceof SafeFetchError)
      assert.match(err.message, /private\.example/)
      assert.ok(!err.message.includes('10.0.0.5'), err.message)
      return true
    },
  )
  await assert.rejects(
    safeFetch('https://mixed.example/x.jpg', { fetchFn, lookupFn: stubLookup }),
    (err: unknown) => {
      assert.ok(err instanceof SafeFetchError)
      assert.ok(!err.message.includes('192.168.1.1'), err.message)
      return true
    },
  )
  assert.deepEqual(calls, [])
})

test('an already-aborted signal rejects before any DNS lookup or fetch', async () => {
  const calls: string[] = []
  let lookups = 0
  const countingLookup: SafeFetchLookup = async (host) => {
    lookups++
    return stubLookup(host)
  }
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(
    safeFetch('https://public.example/x.jpg', { fetchFn: stubFetch({}, calls), lookupFn: countingLookup, signal: controller.signal }),
    (err: unknown) => (err as { name?: string })?.name === 'AbortError',
  )
  assert.equal(lookups, 0)
  assert.deepEqual(calls, [])
})

test('an abort during DNS resolution rejects promptly instead of waiting for the lookup', async () => {
  const calls: string[] = []
  const hangingLookup: SafeFetchLookup = () => new Promise<string[]>(() => {})
  const controller = new AbortController()
  const pending = safeFetch('https://public.example/x.jpg', {
    fetchFn: stubFetch({}, calls),
    lookupFn: hangingLookup,
    signal: controller.signal,
  })
  setTimeout(() => controller.abort(), 10)
  await assert.rejects(pending, (err: unknown) => (err as { name?: string })?.name === 'AbortError')
  assert.deepEqual(calls, [])
})

test('an abort between redirect hops stops re-validation of the next hop', async () => {
  const calls: string[] = []
  let lookups = 0
  const countingLookup: SafeFetchLookup = async (host) => {
    lookups++
    return stubLookup(host)
  }
  const controller = new AbortController()
  const abortingFetch: SafeFetchFn = async (url) => {
    calls.push(url.toString())
    controller.abort()
    return new Response(null, { status: 302, headers: { location: 'https://also-public.example/b.jpg' } })
  }
  await assert.rejects(
    safeFetch('https://public.example/a.jpg', { fetchFn: abortingFetch, lookupFn: countingLookup, signal: controller.signal }),
    (err: unknown) => (err as { name?: string })?.name === 'AbortError',
  )
  assert.equal(lookups, 1) // only the initial hop was validated
  assert.deepEqual(calls, ['https://public.example/a.jpg'])
})

test('assertPublicFetchUrl returns the URL for a public host and honours the extra per-hop check', async () => {
  const u = await assertPublicFetchUrl('https://public.example/x.jpg', { lookupFn: stubLookup })
  assert.equal(u.hostname, 'public.example')
  await assert.rejects(
    assertPublicFetchUrl('https://public.example/x.svg', { lookupFn: stubLookup, extraCheck: (url) => !url.pathname.endsWith('.svg') }),
    SafeFetchError,
  )
})
