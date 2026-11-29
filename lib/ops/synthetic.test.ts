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
  })
  assert.ok(checks.every((check) => !check.ok && check.detail === 'connection reset'), JSON.stringify(checks))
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
  })
  const sydney = checks.find((check) => check.name === 'sydney')
  assert.equal(sydney?.ok, false)
  assert.ok(checks.filter((check) => check.name !== 'sydney').every((check) => check.ok), JSON.stringify(checks))
})
