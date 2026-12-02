import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import {
  classifyLinkStatus,
  deadBodyVerified,
  fetchVerdict,
  fingerprintBody,
  hostHasDeadMarkers,
  DEAD_BODY_PREFIX_BYTES,
  planLinkHealth,
  readBodyBytes,
  readBodyPrefix,
  type LinkCheckInput,
  type LinkCheckResult,
  type LinkFingerprint,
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

test('a host reading dead at an implausible rate is suspicious: its misses do not count, its hides are held, and banked misses unwind', () => {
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
  // The dead results do not count — and the miss each carrier banked is
  // unwound to zero, so a later single dead read cannot complete a hide
  // the wall half-built.
  assert.ok(p.upserts.every((u) => u.misses === 0))
})

test('a dead share between genuine rot and the old bound still trips the guard', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, 'alive' | 'dead'> = {}
  // 40 events on one host: 5 dead (12.5%) — far above the measured genuine
  // rate (~1–3%), far below the pre-fix 30% bound. One carrier is a miss
  // away from hiding; under the old bound it would have hidden here.
  for (let i = 0; i < 40; i++) {
    const c = check({ eventId: `w${i}`, misses: i === 0 ? 1 : 0 })
    checks.push(c)
    verdicts[c.url] = i < 5 ? 'dead' : 'alive'
  }
  const p = plan(checks, verdicts)
  assert.deepEqual(p.suspiciousHosts, ['tickets.example.com'])
  assert.deepEqual(p.hideEventIds, [])
  assert.deepEqual(p.heldEventIds, ['w0'])
  assert.equal(p.upserts.find((u) => u.eventId === 'w0')?.misses, 0)
})

test('genuine-rate rot does not trip the guard: a few dead among many still count', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, 'alive' | 'dead'> = {}
  // 100 events on one host, 2 dead (2% — the measured genuine rate); one
  // already carries a miss and must still hide.
  for (let i = 0; i < 100; i++) {
    const c = check({ eventId: `r${i}`, misses: i === 0 ? 1 : 0 })
    checks.push(c)
    verdicts[c.url] = i < 2 ? 'dead' : 'alive'
  }
  const p = plan(checks, verdicts)
  assert.deepEqual(p.suspiciousHosts, [])
  assert.deepEqual(p.hideEventIds, ['r0'])
  assert.deepEqual(p.heldEventIds, [])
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

test('a body-verified dead rate above the old guard thresholds counts and hides — the guard judges unverified verdicts only', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, LinkCheckResult> = {}
  // 20 events on one host, all body-verified dead; half already carry a miss.
  for (let i = 0; i < 20; i++) {
    const c = check({ eventId: `v${i}`, url: `https://events.humanitix.com/event-${i}`, misses: i % 2 })
    checks.push(c)
    verdicts[c.url] = { verdict: 'dead', verified: true }
  }
  const p = planVerified(checks, verdicts)
  // Verification was validated against an independent egress (85 of 85
  // verdicts agreed, 2026-12-03), so a verified rate that would have
  // tripped the old guard is a genuinely dead population, not a broken
  // target: nothing is suspicious, nothing is held, and the ten carriers
  // hide — exactly at the per-host cap, so nothing is capped either.
  assert.deepEqual(p.suspiciousHosts, [])
  assert.equal(p.verifiedDead, 20)
  assert.equal(p.dead, 20)
  assert.deepEqual(p.hideEventIds.sort(), ['v1', 'v3', 'v5', 'v7', 'v9', 'v11', 'v13', 'v15', 'v17', 'v19'].sort())
  assert.deepEqual(p.heldEventIds, [])
  assert.deepEqual(p.cappedEventIds, [])
  assert.deepEqual(p.byHost['events.humanitix.com'], { judged: 20, dead: 20, verifiedDead: 20, capped: 0 })
})

test('the per-host hide cap defers excess verified hides with their misses intact', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, LinkCheckResult> = {}
  // 25 events on one host, all verified dead and all carrying a miss;
  // 3 more on a second host in the same state.
  for (let i = 0; i < 25; i++) {
    const c = check({ eventId: `c${i}`, url: `https://events.humanitix.com/event-${i}`, misses: 1 })
    checks.push(c)
    verdicts[c.url] = { verdict: 'dead', verified: true }
  }
  for (let i = 0; i < 3; i++) {
    const c = check({ eventId: `o${i}`, url: `https://tickets.example.com/other-${i}`, misses: 1 })
    checks.push(c)
    verdicts[c.url] = { verdict: 'dead', verified: false }
  }
  const p = planVerified(checks, verdicts)
  // The first ten Humanitix candidates hide; the other fifteen are capped
  // (deferred, not held: no suspicion, no audit, misses stand at 2 with no
  // ownership stamped). The second host is under its own cap and hides fully.
  assert.equal(p.hideEventIds.filter((id) => id.startsWith('c')).length, 10)
  assert.deepEqual(p.hideEventIds.filter((id) => id.startsWith('o')).sort(), ['o0', 'o1', 'o2'])
  assert.equal(p.cappedEventIds.length, 15)
  assert.equal(p.cappedByHost['events.humanitix.com'], 15)
  assert.deepEqual(p.heldEventIds, [])
  for (const u of p.upserts) {
    if (p.cappedEventIds.includes(u.eventId)) {
      assert.equal(u.retiredAt, null)
      assert.equal(u.misses, 2)
    }
    if (p.hideEventIds.includes(u.eventId)) {
      assert.equal(u.retiredAt?.getTime(), NOW.getTime())
    }
  }
  assert.deepEqual(p.byHost['events.humanitix.com'], { judged: 25, dead: 25, verifiedDead: 25, capped: 15 })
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

test('mixed evidence: on a host the guard distrusts, verified dead still hides while unverified dead is held and unwound', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, LinkCheckResult> = {}
  // 20 events on one host: 10 verified dead, 10 unverified dead; every one already carries a miss.
  for (let i = 0; i < 20; i++) {
    const c = check({ eventId: `m${i}`, url: `https://events.humanitix.com/event-${i}`, misses: 1 })
    checks.push(c)
    verdicts[c.url] = { verdict: 'dead', verified: i < 10 }
  }
  const p = planVerified(checks, verdicts)
  // The unverified half (10 of 20 judged) trips the guard on its own. The
  // verified half is body evidence the guard does not judge: those ten
  // hide (exactly at the cap). The unverified ten are held and unwound.
  assert.deepEqual(p.suspiciousHosts, ['events.humanitix.com'])
  assert.deepEqual(p.hideEventIds.sort(), ['m0', 'm1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9'].sort())
  assert.deepEqual(
    p.heldEventIds.sort(),
    ['m10', 'm11', 'm12', 'm13', 'm14', 'm15', 'm16', 'm17', 'm18', 'm19'].sort(),
  )
  assert.equal(p.heldByHost['events.humanitix.com'], 10)
  assert.equal(p.verifiedDead, 10)
  for (const u of p.upserts) {
    if (p.heldEventIds.includes(u.eventId)) assert.equal(u.misses, 0)
    if (p.hideEventIds.includes(u.eventId)) assert.equal(u.misses, 2)
  }
  // An all-unknown host still shows in the breakdown with zero judged.
  const unknownOnly = planVerified(
    [check({ eventId: 'u0', url: 'https://www.ticketmaster.com.au/event/x' })],
    { 'https://www.ticketmaster.com.au/event/x': { verdict: 'unknown', verified: false } },
  )
  assert.deepEqual(unknownOnly.byHost['www.ticketmaster.com.au'], { judged: 0, dead: 0, verifiedDead: 0, capped: 0 })
})

test('fingerprintBody: the marker, its byte offset and both hashes describe the body', () => {
  const body = new TextEncoder().encode('x'.repeat(100) + 'This event is currently not available' + 'y'.repeat(50))
  const fp = fingerprintBody('events.humanitix.com', body)
  assert.equal(fp.marker, 'This event is currently not available')
  assert.equal(fp.markerOffset, 100)
  assert.equal(fp.bodyHash, createHash('sha256').update(body).digest('hex'))
  assert.equal(fp.prefixHash, createHash('sha256').update(body.subarray(0, DEAD_BODY_PREFIX_BYTES)).digest('hex'))
  // A different body fingerprints differently — genuine not-found pages are per-event documents.
  const other = fingerprintBody('events.humanitix.com', new TextEncoder().encode('x'.repeat(101) + 'This event is currently not available'))
  assert.notEqual(other.bodyHash, fp.bodyHash)
  assert.equal(other.markerOffset, 101)
})

test('fingerprintBody: the earliest marker wins, and a markerless or unlisted-host body matches nothing', () => {
  const both = new TextEncoder().encode('The page you were looking for' + 'z'.repeat(10) + 'This event is currently not available')
  const fp = fingerprintBody('events.humanitix.com', both)
  assert.equal(fp.marker, 'The page you were looking for')
  assert.equal(fp.markerOffset, 0)
  const none = fingerprintBody('events.humanitix.com', new TextEncoder().encode('<html>checking your browser</html>'))
  assert.equal(none.marker, null)
  assert.equal(none.markerOffset, -1)
  const unlisted = fingerprintBody('tickets.oztix.com.au', new TextEncoder().encode('Something went wrong'))
  assert.equal(unlisted.marker, null)
  assert.equal(unlisted.markerOffset, -1)
})

test('readBodyBytes: reads to the cap and reports truncation; short bodies read whole', async () => {
  const capped = await readBodyBytes(new Response('x'.repeat(1000)), 100)
  assert.equal(capped.bytes.byteLength, 100)
  assert.equal(capped.truncated, true)
  const whole = await readBodyBytes(new Response('short body'), 100)
  assert.equal(new TextDecoder().decode(whole.bytes), 'short body')
  assert.equal(whole.truncated, false)
})

test('fetchVerdict: the fingerprint sink fires for marker-host 404s and never changes the verdict', async () => {
  const seen: LinkFingerprint[] = []
  const sink = (fp: LinkFingerprint) => seen.push(fp)
  const body = '<meta name="description" content="This event is currently not available."/>'
  const dead = await withFetch(
    new Response(body, { status: 404, headers: { server: 'cloudflare', 'x-sveltekit-page': 'true' } }),
    null,
    () => fetchVerdict('https://events.humanitix.com/some-event', sink),
  )
  assert.deepEqual(dead, { verdict: 'dead', verified: true })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].host, 'events.humanitix.com')
  assert.equal(seen[0].status, 404)
  assert.equal(seen[0].marker, 'This event is currently not available')
  assert.equal(seen[0].markerOffset, body.indexOf('This event is currently not available'))
  assert.equal(seen[0].bodyBytes, new TextEncoder().encode(body).byteLength)
  assert.equal(seen[0].bodyTruncated, false)
  assert.equal(seen[0].server, 'cloudflare')
  assert.equal(seen[0].appServed, true)
  // A marker-host 404 whose body carries no marker still fingerprints (that
  // is the block-page case the log exists to identify) and stays unknown.
  const blocked = await withFetch(new Response('<html>Access denied</html>', { status: 404 }), null, () =>
    fetchVerdict('https://events.humanitix.com/some-event', sink),
  )
  assert.deepEqual(blocked, { verdict: 'unknown', verified: false })
  assert.equal(seen.length, 2)
  assert.equal(seen[1].marker, null)
  assert.equal(seen[1].appServed, false)
  // No fingerprint for a live page or a non-marker host: the log stays
  // scoped to the responses under investigation.
  const alive = await withFetch(new Response('<html>ok</html>', { status: 200 }), null, () =>
    fetchVerdict('https://events.humanitix.com/some-event', sink),
  )
  assert.deepEqual(alive, { verdict: 'alive', verified: false })
  const other = await withFetch(new Response('', { status: 404 }), null, () =>
    fetchVerdict('https://tickets.oztix.com.au/outlet/event/abc', sink),
  )
  assert.deepEqual(other, { verdict: 'dead', verified: false })
  assert.equal(seen.length, 2)
})

test('on a suspicious host, an unknown verdict also unwinds a banked miss — but a retired event is untouched', () => {
  const checks: LinkCheckInput[] = []
  const verdicts: Record<string, LinkCheckResult> = {}
  // 20 events on one host read unverified-dead (the host trips); one more
  // event on the same host reads unknown this pass while carrying a miss.
  for (let i = 0; i < 20; i++) {
    const c = check({ eventId: `d${i}`, url: `https://events.humanitix.com/dead-${i}` })
    checks.push(c)
    verdicts[c.url] = { verdict: 'dead', verified: false }
  }
  const carrier = check({ eventId: 'u0', url: 'https://events.humanitix.com/blocked', misses: 1 })
  checks.push(carrier)
  verdicts[carrier.url] = { verdict: 'unknown', verified: false }
  const retired = check({
    eventId: 'u1',
    url: 'https://events.humanitix.com/retired',
    misses: 2,
    retiredAt: DELETED,
    deletedAt: DELETED,
  })
  checks.push(retired)
  verdicts[retired.url] = { verdict: 'unknown', verified: false }
  const p = planVerified(checks, verdicts)
  assert.deepEqual(p.suspiciousHosts, ['events.humanitix.com'])
  assert.equal(p.upserts.find((u) => u.eventId === 'u0')?.misses, 0)
  const retiredUpsert = p.upserts.find((u) => u.eventId === 'u1')
  assert.equal(retiredUpsert?.retiredAt?.getTime(), DELETED.getTime())
  assert.equal(retiredUpsert?.misses, 2)
  assert.deepEqual(p.restoreEventIds, [])
})

test('fingerprintBody: a marker past the verdict prefix is flagged as not verdict-bearing', () => {
  const past = fingerprintBody('www.eventbrite.com.au', new TextEncoder().encode('x'.repeat(20_000) + 'Something went wrong'))
  assert.equal(past.marker, 'Something went wrong')
  assert.equal(past.markerOffset, 20_000)
  assert.equal(past.markerInPrefix, false)
  const inside = fingerprintBody('www.eventbrite.com.au', new TextEncoder().encode('Something went wrong' + 'x'.repeat(100)))
  assert.equal(inside.markerInPrefix, true)
})
