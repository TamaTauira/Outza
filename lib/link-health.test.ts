import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyLinkStatus, planLinkHealth, type LinkCheckInput } from './link-health'

const NOW = new Date(Date.UTC(2026, 10, 30, 0, 0, 0))
const DELETED = new Date(Date.UTC(2026, 10, 29, 0, 0, 0))

function check(partial: Partial<LinkCheckInput> & { eventId: string }): LinkCheckInput {
  return {
    url: `https://tickets.example.com/${partial.eventId}`,
    lastUrl: null,
    deletedAt: null,
    misses: 0,
    retiredAt: null,
    ...partial,
  }
}

function plan(checks: LinkCheckInput[], verdicts: Record<string, 'alive' | 'dead' | 'unknown'>) {
  return planLinkHealth({ checks, verdicts: new Map(Object.entries(verdicts)), now: NOW })
}

test('only 404 and 410 are dead; blocks, rate limits and server errors prove nothing', () => {
  assert.equal(classifyLinkStatus(404), 'dead')
  assert.equal(classifyLinkStatus(410), 'dead')
  assert.equal(classifyLinkStatus(200), 'alive')
  assert.equal(classifyLinkStatus(301), 'alive')
  assert.equal(classifyLinkStatus(403), 'unknown')
  assert.equal(classifyLinkStatus(401), 'unknown')
  assert.equal(classifyLinkStatus(429), 'unknown')
  assert.equal(classifyLinkStatus(500), 'unknown')
  assert.equal(classifyLinkStatus(503), 'unknown')
})

test('a first dead result counts a miss but never hides', () => {
  const c = check({ eventId: 'a' })
  const p = plan([c], { [c.url]: 'dead' })
  assert.deepEqual(p.hideEventIds, [])
  assert.equal(p.upserts[0].misses, 1)
  assert.equal(p.upserts[0].retiredAt, null)
})

test('a second consecutive dead result hides and stamps ownership', () => {
  const c = check({ eventId: 'a', misses: 1, lastUrl: 'https://tickets.example.com/a' })
  const p = plan([c], { [c.url]: 'dead' })
  assert.deepEqual(p.hideEventIds, ['a'])
  assert.equal(p.upserts[0].misses, 2)
  assert.equal(p.upserts[0].retiredAt?.getTime(), NOW.getTime())
})

test('an unknown verdict holds the miss count exactly where it was', () => {
  const c = check({ eventId: 'a', misses: 1 })
  const p = plan([c], { [c.url]: 'unknown' })
  assert.deepEqual(p.hideEventIds, [])
  assert.equal(p.upserts[0].misses, 1)
})

test('a live result resets the miss count', () => {
  const c = check({ eventId: 'a', misses: 1 })
  const p = plan([c], { [c.url]: 'alive' })
  assert.equal(p.upserts[0].misses, 0)
  assert.deepEqual(p.restoreEventIds, [])
})

test('a live result restores an event this pass hid', () => {
  const c = check({ eventId: 'a', misses: 2, retiredAt: DELETED, deletedAt: DELETED })
  const p = plan([c], { [c.url]: 'alive' })
  assert.deepEqual(p.restoreEventIds, ['a'])
  assert.equal(p.upserts[0].retiredAt, null)
  assert.equal(p.upserts[0].misses, 0)
})

test('a dead result on an already-retired event changes nothing but the stamp', () => {
  const c = check({ eventId: 'a', misses: 2, retiredAt: DELETED, deletedAt: DELETED })
  const p = plan([c], { [c.url]: 'dead' })
  assert.deepEqual(p.hideEventIds, [])
  assert.equal(p.upserts[0].retiredAt?.getTime(), DELETED.getTime())
})

test('a delete lifted out-of-band releases ownership, so the event can hide again', () => {
  const stale = check({ eventId: 'a', misses: 2, retiredAt: DELETED, deletedAt: null })
  const p1 = plan([stale], { [stale.url]: 'alive' })
  assert.deepEqual(p1.restoreEventIds, [])
  assert.equal(p1.upserts[0].retiredAt, null)
  const again = check({ eventId: 'a', misses: 1, retiredAt: p1.upserts[0].retiredAt })
  const p2 = plan([again], { [again.url]: 'dead' })
  assert.deepEqual(p2.hideEventIds, ['a'])
})

test('an event with no verdict this pass is left completely untouched', () => {
  const c = check({ eventId: 'a', misses: 1 })
  const p = plan([c], {})
  assert.equal(p.upserts.length, 0)
  assert.deepEqual(p.hideEventIds, [])
})

test('a changed URL restarts the miss count — the old page proves nothing about the new one', () => {
  const moved = check({ eventId: 'a', misses: 1, lastUrl: 'https://tickets.example.com/old-slug' })
  const p1 = plan([moved], { [moved.url]: 'dead' })
  assert.deepEqual(p1.hideEventIds, [])
  assert.equal(p1.upserts[0].misses, 1)
  const settled = check({ eventId: 'a', misses: 1, lastUrl: moved.url })
  const p2 = plan([settled], { [settled.url]: 'dead' })
  assert.deepEqual(p2.hideEventIds, ['a'])
})

test('a retired event whose URL changed keeps its ownership; a live verdict on the new URL restores it', () => {
  const c = check({
    eventId: 'a',
    misses: 2,
    retiredAt: DELETED,
    deletedAt: DELETED,
    lastUrl: 'https://tickets.example.com/old-slug',
  })
  const alive = plan([c], { [c.url]: 'alive' })
  assert.deepEqual(alive.restoreEventIds, ['a'])
  const dead = plan([c], { [c.url]: 'dead' })
  assert.deepEqual(dead.hideEventIds, [])
  assert.equal(dead.upserts[0].misses, 1)
  assert.equal(dead.upserts[0].retiredAt?.getTime(), DELETED.getTime())
})

test('a host reading dead at an implausible rate is suspicious: its misses do not count and its hides are held', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, 'dead'> = {}
  // 20 events on one host, each with its own URL, all dead this pass; half already carry a miss.
  for (let i = 0; i < 20; i++) {
    const c = check({ eventId: `h${i}`, misses: i % 2 })
    checks.push(c)
    verdicts[c.url] = 'dead'
  }
  const p = plan(checks, verdicts)
  assert.deepEqual(p.suspiciousHosts, ['tickets.example.com'])
  assert.deepEqual(p.hideEventIds, [])
  assert.equal(p.heldEventIds.length, 10)
  assert.equal(p.heldByHost['tickets.example.com'], 10)
  assert.ok(p.upserts.every((u) => u.misses === (checks.find((c) => c.eventId === u.eventId)?.misses ?? 0)))
})

test('suspicion is judged per unique URL: one dead page shared by many events is one observation', () => {
  const shared = 'https://tickets.example.com/festival-pass'
  const checks: LinkCheckInput[] = []
  for (let i = 0; i < 20; i++) {
    checks.push(check({ eventId: `s${i}`, url: shared, lastUrl: shared, misses: i === 0 ? 1 : 0 }))
  }
  const p = plan(checks, { [shared]: 'dead' })
  assert.equal(p.judged, 1)
  assert.equal(p.dead, 1)
  assert.deepEqual(p.suspiciousHosts, [])
  assert.deepEqual(p.hideEventIds, ['s0'])
})

test('ordinary rot on a healthy host still hides at two misses', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, 'alive' | 'dead'> = {}
  for (let i = 0; i < 20; i++) {
    const c = check({ eventId: `h${i}`, misses: i === 0 ? 1 : 0 })
    checks.push(c)
    verdicts[c.url] = i === 0 ? 'dead' : 'alive'
  }
  const p = plan(checks, verdicts)
  assert.deepEqual(p.suspiciousHosts, [])
  assert.deepEqual(p.hideEventIds, ['h0'])
  assert.equal(p.dead, 1)
  assert.equal(p.judged, 20)
})
