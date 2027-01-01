import assert from 'node:assert/strict'
import test from 'node:test'
import { runSyntheticChecks } from './synthetic'

function fakeResponse(body: string, contentType = 'text/html'): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: (name: string) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => body,
  } as unknown as Response
}

function healthyFetch(url: string): Promise<Response> {
  if (url.endsWith('/api/ai-search')) return Promise.resolve(fakeResponse('{"results":[]}', 'application/json'))
  if (url.endsWith('/sitemap.xml')) return Promise.resolve(fakeResponse('<urlset></urlset>', 'application/xml'))
  if (url.endsWith('/og-image.png')) return Promise.resolve(fakeResponse('', 'image/png'))
  if (url.endsWith('/')) return Promise.resolve(fakeResponse('<title>VibePeep</title>'))
  return Promise.resolve(fakeResponse('x'.repeat(300)))
}

test('all checks pass against healthy targets', async () => {
  const checks = await runSyntheticChecks({
    origin: 'https://example.test',
    eventPath: '/events/some-show-1',
    fetchImpl: (async (url: string) => healthyFetch(url)) as typeof fetch,
  })
  assert.equal(checks.length, 6)
  assert.ok(checks.every((check) => check.ok), JSON.stringify(checks))
})

test('a target that never answers becomes a failed check, not a hung run', async () => {
  const started = Date.now()
  const checks = await runSyntheticChecks({
    origin: 'https://example.test',
    eventPath: null,
    fetchImpl: (() => new Promise<Response>(() => {})) as typeof fetch,
    probeTimeoutMs: 50,
    askTimeoutMs: 50,
    guideTimeoutMs: 50,
    sitemapTimeoutMs: 50,
  })
  const elapsed = Date.now() - started
  assert.equal(checks.length, 5)
  assert.ok(checks.every((check) => !check.ok), JSON.stringify(checks))
  assert.ok(checks.every((check) => /timed out after 50ms/.test(check.detail)), JSON.stringify(checks))
  assert.ok(elapsed < 2_000, `run took ${elapsed}ms`)
})

test('a rejecting fetch is a failed check with the error as its detail', async () => {
  const checks = await runSyntheticChecks({
    origin: 'https://example.test',
    eventPath: null,
    fetchImpl: (async () => { throw new Error('connection reset') }) as typeof fetch,
    probeTimeoutMs: 50,
    askTimeoutMs: 50,
    guideTimeoutMs: 50,
    sitemapTimeoutMs: 50,
  })
  assert.ok(checks.every((check) => !check.ok && check.detail === 'connection reset'), JSON.stringify(checks))
})

test('each probe fetch receives a timeout signal that actually aborts', async () => {
  const signals: (AbortSignal | undefined)[] = []
  const checks = await runSyntheticChecks({
    origin: 'https://example.test',
    eventPath: null,
    fetchImpl: ((_url: string, init?: RequestInit) => {
      const signal = init?.signal ?? undefined
      signals.push(signal)
      // A well-behaved fetch: hangs until its signal aborts, then rejects.
      return new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason))
      })
    }) as typeof fetch,
    probeTimeoutMs: 50,
    askTimeoutMs: 50,
    guideTimeoutMs: 50,
    sitemapTimeoutMs: 50,
  })
  assert.ok(checks.every((check) => !check.ok), JSON.stringify(checks))
  // The abort rejection is normalised to the same detail the deadline race gives.
  assert.ok(checks.every((check) => check.detail === 'timed out after 50ms'), JSON.stringify(checks))
  assert.equal(signals.length, checks.length)
  assert.ok(signals.every((signal) => signal instanceof AbortSignal))
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.ok(signals.every((signal) => signal?.aborted), 'every probe signal must have fired')
})

test('a response whose body never arrives still times out', async () => {
  const hangingBody = {
    ok: true,
    status: 200,
    headers: { get: () => 'text/html' },
    text: () => new Promise<string>(() => {}),
  } as unknown as Response
  const checks = await runSyntheticChecks({
    origin: 'https://example.test',
    eventPath: null,
    fetchImpl: (async () => hangingBody) as typeof fetch,
    probeTimeoutMs: 50,
    askTimeoutMs: 50,
    guideTimeoutMs: 50,
    sitemapTimeoutMs: 50,
  })
  assert.ok(checks.every((check) => !check.ok && check.detail === 'timed out after 50ms'), JSON.stringify(checks))
})

test('the Ask probe runs on its own, longer timeout', async () => {
  const started = Date.now()
  const checks = await runSyntheticChecks({
    origin: 'https://example.test',
    eventPath: null,
    fetchImpl: (() => new Promise<Response>(() => {})) as typeof fetch,
    probeTimeoutMs: 40,
    askTimeoutMs: 400,
    guideTimeoutMs: 40,
    sitemapTimeoutMs: 40,
  })
  const elapsed = Date.now() - started
  const ask = checks.find((check) => check.name === 'ask')
  assert.equal(ask?.detail, 'timed out after 400ms')
  assert.ok(checks.filter((check) => check.name !== 'ask').every((check) => check.detail === 'timed out after 40ms'), JSON.stringify(checks))
  assert.ok(elapsed >= 350 && elapsed < 2_000, `run took ${elapsed}ms`)
})

test('the Sydney guide probe runs on its own, longer timeout', async () => {
  const started = Date.now()
  const checks = await runSyntheticChecks({
    origin: 'https://example.test',
    eventPath: null,
    fetchImpl: (() => new Promise<Response>(() => {})) as typeof fetch,
    probeTimeoutMs: 40,
    askTimeoutMs: 40,
    guideTimeoutMs: 400,
    sitemapTimeoutMs: 40,
  })
  const elapsed = Date.now() - started
  const sydney = checks.find((check) => check.name === 'sydney')
  assert.equal(sydney?.detail, 'timed out after 400ms')
  assert.ok(checks.filter((check) => check.name !== 'sydney').every((check) => check.detail === 'timed out after 40ms'), JSON.stringify(checks))
  assert.ok(elapsed >= 350 && elapsed < 2_000, `run took ${elapsed}ms`)
})

test('one stuck target does not block the other checks', async () => {
  const checks = await runSyntheticChecks({
    origin: 'https://example.test',
    eventPath: null,
    fetchImpl: (async (url: string) => {
      if (url.endsWith('/sydney')) return new Promise<Response>(() => {})
      return healthyFetch(url)
    }) as typeof fetch,
    probeTimeoutMs: 50,
    askTimeoutMs: 50,
    guideTimeoutMs: 50,
    sitemapTimeoutMs: 50,
  })
  const sydney = checks.find((check) => check.name === 'sydney')
  assert.equal(sydney?.ok, false)
  assert.ok(checks.filter((check) => check.name !== 'sydney').every((check) => check.ok), JSON.stringify(checks))
})

test('the sitemap probe runs on its own, longer timeout', async () => {
  const started = Date.now()
  const checks = await runSyntheticChecks({
    origin: 'https://example.test',
    eventPath: null,
    fetchImpl: (() => new Promise<Response>(() => {})) as typeof fetch,
    probeTimeoutMs: 40,
    askTimeoutMs: 40,
    guideTimeoutMs: 40,
    sitemapTimeoutMs: 400,
  })
  const elapsed = Date.now() - started
  const sitemap = checks.find((check) => check.name === 'sitemap')
  assert.equal(sitemap?.detail, 'timed out after 400ms')
  assert.ok(checks.filter((check) => check.name !== 'sitemap').every((check) => check.detail === 'timed out after 40ms'), JSON.stringify(checks))
  assert.ok(elapsed >= 350 && elapsed < 2_000, `run took ${elapsed}ms`)
})
