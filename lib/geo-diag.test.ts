import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { NextRequest } from 'next/server'
import { POST } from '../app/api/geo-diag/route'

// TEMPORARY geo-diag: these tests pin the diagnostic beacon built for the
// Near Me device diagnosis (a tapped Near Me goes straight to the denied
// card on the owner's iPhone even with per-site Location set to Allow).
// They are removed with the beacon itself once the diagnosis lands.

async function postAndCapture(body: string) {
  const lines: unknown[][] = []
  const original = console.log
  console.log = (...args: unknown[]) => { lines.push(args) }
  try {
    // sendBeacon posts as text/plain, so the request is built the same way.
    const res = await POST(new NextRequest('http://localhost/api/geo-diag', {
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      body,
    }))
    return { res, lines }
  } finally {
    console.log = original
  }
}

test('the geo-diag route logs a JSON beacon body and returns 204', async () => {
  const { res, lines } = await postAndCapture(JSON.stringify({ code: 1, message: 'User denied Geolocation', silent: false }))
  assert.equal(res.status, 204)
  assert.equal(lines.length, 1)
  assert.equal(lines[0][0], '[geo-diag]')
  assert.deepEqual(JSON.parse(String(lines[0][1])), { code: 1, message: 'User denied Geolocation', silent: false })
})

test('the geo-diag route logs a non-JSON body raw and still returns 204', async () => {
  const { res, lines } = await postAndCapture('not json at all')
  assert.equal(res.status, 204)
  assert.equal(lines.length, 1)
  assert.equal(lines[0][0], '[geo-diag]')
  assert.equal(lines[0][1], 'not json at all')
})

test('the geo-diag beacon fires only on the locate error path, never on success', () => {
  // The beacon lives in the component, not a pure helper, so pin it at
  // source level like the other placement pins in this repo: it must sit
  // in getCurrentPosition's error callback, and the success callback —
  // the only path that ever holds coordinates — must send nothing.
  const src = readFileSync(new URL('../components/map-view.tsx', import.meta.url), 'utf8')
  const successCb = src.slice(src.indexOf('(pos) => {'), src.indexOf('(err) => {'))
  const errCb = src.slice(src.indexOf('(err) => {'), src.indexOf('{ enableHighAccuracy: false'))
  assert.ok(errCb.includes("navigator.sendBeacon('/api/geo-diag'"), 'the error callback beacons the refusal to /api/geo-diag')
  assert.ok(!successCb.includes('sendBeacon'), 'the success callback sends nothing')
  assert.ok(!successCb.includes('geo-diag'), 'the success callback never references geo-diag')
  assert.equal((src.match(/sendBeacon/g) ?? []).length, 1, 'the beacon exists exactly once in the component')
})
