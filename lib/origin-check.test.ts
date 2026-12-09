import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { crossOriginBlocked, originCheckExempt } from './origin-check'

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

// RT-C25: no global CSRF/origin defence existed on the cookie-authenticated
// API — SameSite=Lax and the JSON preflight carried the whole load. The
// check's decision table is pure, so it is tested exhaustively here; the
// proxy wiring is pinned by source assertions and exercised live by the
// release battery (cross-origin probe rejected, same-origin and
// header-less probes unchanged).

const HOST = 'outza-outza.vercel.app'
const base = { method: 'POST', pathname: '/api/community/manage', host: HOST, origin: null as string | null, referer: null as string | null }

test('a cross-origin Origin on a mutation is blocked', () => {
  assert.equal(crossOriginBlocked({ ...base, origin: 'https://evil.example' }), true)
  assert.equal(crossOriginBlocked({ ...base, method: 'PATCH', origin: 'http://outza-outza.vercel.app.evil.example' }), true)
  assert.equal(crossOriginBlocked({ ...base, method: 'DELETE', origin: 'null' }), true)
  assert.equal(crossOriginBlocked({ ...base, method: 'PUT', origin: 'not a url' }), true)
})

test('a same-origin Origin passes, on any deployment host', () => {
  assert.equal(crossOriginBlocked({ ...base, origin: `https://${HOST}` }), false)
  assert.equal(crossOriginBlocked({ ...base, host: 'outza-git-preview-audit-outza.vercel.app', origin: 'https://outza-git-preview-audit-outza.vercel.app' }), false)
})

test('reads are never blocked, whatever the Origin', () => {
  assert.equal(crossOriginBlocked({ ...base, method: 'GET', origin: 'https://evil.example' }), false)
  assert.equal(crossOriginBlocked({ ...base, method: 'HEAD', origin: 'https://evil.example' }), false)
})

test('no Origin and no Referer passes (non-browser callers keep their own auth)', () => {
  assert.equal(crossOriginBlocked(base), false)
})

test('a cross-origin Referer with no Origin is blocked; same-origin passes', () => {
  assert.equal(crossOriginBlocked({ ...base, referer: 'https://evil.example/page' }), true)
  assert.equal(crossOriginBlocked({ ...base, referer: `https://${HOST}/local` }), false)
})

test('non-API paths are out of scope', () => {
  assert.equal(crossOriginBlocked({ ...base, pathname: '/local', origin: 'https://evil.example' }), false)
})

test('auth, cron and webhook routes are exempt — their own credentials govern them', () => {
  for (const pathname of ['/api/auth/callback/credentials', '/api/auth/signin', '/api/cron/refresh/board', '/api/webhooks/stripe', '/api/webhooks/resend']) {
    assert.equal(originCheckExempt(pathname), true, pathname)
    assert.equal(crossOriginBlocked({ ...base, pathname, origin: 'https://evil.example' }), false, pathname)
  }
  // …while ordinary cookie-authenticated routes stay in scope.
  for (const pathname of ['/api/me', '/api/community/manage', '/api/refresh-events', '/api/promoter/campaigns', '/api/partners/export']) {
    assert.equal(originCheckExempt(pathname), false, pathname)
  }
})

test('proxy.ts runs the check for the whole API and keeps the event redirect', () => {
  const proxy = read('../proxy.ts')
  assert.ok(proxy.includes('crossOriginBlocked('), 'proxy must call the origin check')
  assert.ok(proxy.includes("'/api/:path*'"), 'the matcher must cover the API')
  assert.ok(proxy.includes("'/events/:id'"), 'the bare-event redirect matcher must stay')
  assert.ok(proxy.includes('lookupBareEventRedirect'), 'the bare-event redirect must stay')
})
