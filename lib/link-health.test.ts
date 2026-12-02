import assert from 'node:assert/strict'
import test from 'node:test'
import {
  classifyLinkStatus,
  deadBodyVerified,
  fetchVerdict,
  hostHasDeadMarkers,
  DEAD_BODY_PREFIX_BYTES,
  planLinkHealth,
  readBodyPrefix,
  type LinkCheckInput,
  type LinkCheckResult,
} from './link-health'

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
  const results: Record<string, LinkCheckResult> = {}
  for (const [url, verdict] of Object.entries(verdicts)) results[url] = { verdict, verified: false }
  return planLinkHealth({ checks, verdicts: new Map(Object.entries(results)), now: NOW })
}

function planVerified(checks: LinkCheckInput[], verdicts: Record<string, LinkCheckResult>) {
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

test('dead-body markers: the genuine not-found wording verifies, live pages do not', () => {
  assert.equal(hostHasDeadMarkers('events.humanitix.com'), true)
  assert.equal(hostHasDeadMarkers('www.eventbrite.com.au'), true)
  assert.equal(hostHasDeadMarkers('www.eventbrite.sg'), true)
  assert.equal(hostHasDeadMarkers('eventbrite.attacker.com'), false)
  assert.equal(hostHasDeadMarkers('tickets.oztix.com.au'), false)
  // Humanitix removed-event variant (markers inside the first 2KB).
  assert.equal(deadBodyVerified('events.humanitix.com', '<title>This event is yet to launch | Humanitix</title> This event is currently not available.'), true)
  // Humanitix unknown-slug variant.
  assert.equal(deadBodyVerified('events.humanitix.com', '<title>Humanitix | Not found</title> Not found The page you were looking for doesn’t exist'), true)
  // "Yet to launch" on its own is a pending event, not a dead one — it must never verify.
  assert.equal(deadBodyVerified('events.humanitix.com', '<title>This event is yet to launch | Humanitix</title> This event is yet to launch'), false)
  // A live Humanitix page carries none of the wording.
  assert.equal(deadBodyVerified('events.humanitix.com', '<title>Tea & Mindfulness | Humanitix</title> Sat, 5 Dec, 9:30am AEDT Book your seat'), false)
  // Eventbrite unknown-event page opens with its marker.
  assert.equal(deadBodyVerified('www.eventbrite.com.au', 'Something went wrong Eventbrite Search events'), true)
  // A host with no marker set never verifies.
  assert.equal(deadBodyVerified('tickets.oztix.com.au', 'Something went wrong'), false)
  // An empty/unreadable body verifies nothing.
  assert.equal(deadBodyVerified('events.humanitix.com', ''), false)
  // The bound is in bytes: 'é' is 2 bytes per character, so a marker after
  // 9,000 of them sits at byte 18,000 — past the bound — and must not verify.
  assert.equal(deadBodyVerified('www.eventbrite.com.au', 'é'.repeat(9000) + 'Something went wrong'), false)
})

test('the body prefix stops at the bound: a marker past it is never seen', async () => {
  const body = 'x'.repeat(DEAD_BODY_PREFIX_BYTES) + 'Something went wrong'
  const prefix = await readBodyPrefix(new Response(body), DEAD_BODY_PREFIX_BYTES)
  assert.equal(prefix.length, DEAD_BODY_PREFIX_BYTES)
  assert.equal(deadBodyVerified('www.eventbrite.com.au', prefix), false)
  const early = await readBodyPrefix(new Response('Something went wrong' + 'x'.repeat(100)), DEAD_BODY_PREFIX_BYTES)
  assert.equal(deadBodyVerified('www.eventbrite.com.au', early), true)
})

test('the prefix bound is in bytes, not characters', async () => {
  // 'é' is 2 bytes per character: 9,000 of them are 18,000 bytes, past the bound.
  const body = 'é'.repeat(9000) + 'Something went wrong'
  const prefix = await readBodyPrefix(new Response(body), DEAD_BODY_PREFIX_BYTES)
  assert.ok(new TextEncoder().encode(prefix).byteLength <= DEAD_BODY_PREFIX_BYTES)
  assert.equal(deadBodyVerified('www.eventbrite.com.au', prefix), false)
})

/** Run fn with global fetch stubbed to return the given Response (optionally reporting a final URL). */
async function withFetch<T>(res: Response, finalUrl: string | null, fn: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch
  const stub = async () => {
    if (finalUrl) Object.defineProperty(res, 'url', { value: finalUrl })
    return res
  }
  globalThis.fetch = stub as typeof fetch
  try {
    return await fn()
  } finally {
    globalThis.fetch = realFetch
  }
}

test('fetchVerdict: a marker-host 404 verifies only when the marker is inside the prefix', async () => {
  const live = await withFetch(new Response('Something went wrong Eventbrite', { status: 404 }), null, () =>
    fetchVerdict('https://www.eventbrite.com.au/e/gone-tickets-123'),
  )
  assert.deepEqual(live, { verdict: 'dead', verified: true })
  const pastBound = await withFetch(
    new Response('x'.repeat(DEAD_BODY_PREFIX_BYTES) + 'Something went wrong', { status: 404 }),
    null,
    () => fetchVerdict('https://www.eventbrite.com.au/e/gone-tickets-123'),
  )
  assert.deepEqual(pastBound, { verdict: 'unknown', verified: false })
  const wrongBody = await withFetch(new Response('<html><body>Access denied</body></html>', { status: 404 }), null, () =>
    fetchVerdict('https://events.humanitix.com/some-event'),
  )
  assert.deepEqual(wrongBody, { verdict: 'unknown', verified: false })
  const empty410 = await withFetch(new Response('', { status: 410 }), null, () =>
    fetchVerdict('https://events.humanitix.com/some-event'),
  )
  assert.deepEqual(empty410, { verdict: 'unknown', verified: false })
})

test('fetchVerdict: a fetch that throws is unknown, and the request carries the checker identity', async () => {
  const realFetch = globalThis.fetch
  let seenUrl: unknown
  let seenInit: RequestInit | undefined
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    seenUrl = url
    seenInit = init
    throw new Error('network down')
  }) as typeof fetch
  try {
    assert.deepEqual(await fetchVerdict('https://events.humanitix.com/some-event'), { verdict: 'unknown', verified: false })
  } finally {
    globalThis.fetch = realFetch
  }
  assert.equal(seenUrl, 'https://events.humanitix.com/some-event')
  assert.equal(seenInit?.redirect, 'follow')
  const headers = new Headers(seenInit?.headers)
  assert.match(headers.get('user-agent') ?? '', /Chrome\/131/)
})

test('fetchVerdict: a non-marker host keeps status-only dead, and the final URL decides the markers', async () => {
  const other = await withFetch(new Response('', { status: 404 }), null, () =>
    fetchVerdict('https://tickets.oztix.com.au/outlet/event/abc'),
  )
  assert.deepEqual(other, { verdict: 'dead', verified: false })
  const alive = await withFetch(new Response('<html>ok</html>', { status: 200 }), null, () =>
    fetchVerdict('https://events.humanitix.com/some-event'),
  )
  assert.deepEqual(alive, { verdict: 'alive', verified: false })
  // A marker-host URL redirected to a third-party error page verifies nothing:
  // the marker belongs to the final host, which has none — so this is an
  // unverified dead, still subject to the guard, not a verified one.
  const redirected = await withFetch(
    new Response('Something went wrong', { status: 404 }),
    'https://errors.example.com/blocked',
    () => fetchVerdict('https://events.humanitix.com/some-event'),
  )
  assert.deepEqual(redirected, { verdict: 'dead', verified: false })
})

test('a body-verified dead rate above the guard thresholds still holds hides', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, LinkCheckResult> = {}
  // 20 events on one host, all body-verified dead; half already carry a miss.
  for (let i = 0; i < 20; i++) {
    const c = check({ eventId: `v${i}`, url: `https://events.humanitix.com/event-${i}`, misses: i % 2 })
    checks.push(c)
    verdicts[c.url] = { verdict: 'dead', verified: true }
  }
  const p = planVerified(checks, verdicts)
  // Verified is evidence, not an exemption: 20 of 20 dead trips the guard,
  // so the hides that would have completed are held, not actioned.
  assert.deepEqual(p.suspiciousHosts, ['events.humanitix.com'])
  assert.equal(p.verifiedDead, 20)
  assert.equal(p.dead, 20)
  assert.deepEqual(p.hideEventIds, [])
  assert.deepEqual(p.heldEventIds.sort(), ['v1', 'v3', 'v5', 'v7', 'v9', 'v11', 'v13', 'v15', 'v17', 'v19'].sort())
  assert.equal(p.heldByHost['events.humanitix.com'], 10)
  assert.deepEqual(p.byHost['events.humanitix.com'], { judged: 20, dead: 20, verifiedDead: 20 })
})

test('a body-verified dead rate inside the guard thresholds hides at two misses', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, LinkCheckResult> = {}
  // 20 events on one host: 1 verified dead (already carrying a miss), 19 alive.
  for (let i = 0; i < 20; i++) {
    const c = check({ eventId: `g${i}`, url: `https://events.humanitix.com/event-${i}`, misses: i === 0 ? 1 : 0 })
    checks.push(c)
    verdicts[c.url] = i === 0 ? { verdict: 'dead', verified: true } : { verdict: 'alive', verified: false }
  }
  const p = planVerified(checks, verdicts)
  assert.deepEqual(p.suspiciousHosts, [])
  assert.equal(p.verifiedDead, 1)
  assert.deepEqual(p.hideEventIds, ['g0'])
  assert.deepEqual(p.heldEventIds, [])
})

test('mixed evidence: on a suspicious host, verified dead is held exactly like unverified dead', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, LinkCheckResult> = {}
  // 20 events on one host: 10 verified dead, 10 unverified dead; every one already carries a miss.
  for (let i = 0; i < 20; i++) {
    const c = check({ eventId: `m${i}`, url: `https://events.humanitix.com/event-${i}`, misses: 1 })
    checks.push(c)
    verdicts[c.url] = { verdict: 'dead', verified: i < 10 }
  }
  const p = planVerified(checks, verdicts)
  // 20 of 20 dead trips the guard, so nothing hides and everything is held.
  assert.deepEqual(p.suspiciousHosts, ['events.humanitix.com'])
  assert.deepEqual(p.hideEventIds, [])
  assert.deepEqual(
    p.heldEventIds.sort(),
    ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'm13', 'm14', 'm15', 'm16', 'm17', 'm18', 'm19'].sort(),
  )
  assert.equal(p.heldByHost['events.humanitix.com'], 20)
  assert.equal(p.verifiedDead, 10)
  // An all-unknown host still shows in the breakdown with zero judged.
  const unknownOnly = planVerified(
    [check({ eventId: 'u0', url: 'https://www.ticketmaster.com.au/event/x' })],
    { 'https://www.ticketmaster.com.au/event/x': { verdict: 'unknown', verified: false } },
  )
  assert.deepEqual(unknownOnly.byHost['www.ticketmaster.com.au'], { judged: 0, dead: 0, verifiedDead: 0 })
})
