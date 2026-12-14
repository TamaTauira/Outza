import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { ageState } from './profile-shared'

/**
 * Children's Code P1 — collection-time profiling stop.
 *
 * The gates themselves key off ageState (pinned in profile-shared.test.ts);
 * these pins lock the WIRING: each behavioural write path must consult the
 * stored birth year and refuse to write for a child-grade person (under 18,
 * or age never ascertained), while the paths already gated in P0 (#714
 * audience analytics, #716 first-party email routes) stay gated, and the
 * operational records that are not profiling (unsubscribe audit rows,
 * bounce/complaint suppression) stay ungated.
 */

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

const NOW = new Date('2026-06-15T00:00:00Z')

test('the child-grade predicate covers declared minors and the unascertained, never an ascertained adult', () => {
  assert.equal(ageState(2007, NOW), 'adult')
  assert.equal(ageState(1990, NOW), 'adult')
  assert.equal(ageState(2008, NOW), 'child')
  assert.equal(ageState(2010, NOW), 'child')
  assert.equal(ageState(null, NOW), 'unascertained')
  assert.equal(ageState(undefined, NOW), 'unascertained')
  for (const year of [2008, 2010, null, undefined] as const) {
    assert.notEqual(ageState(year, NOW), 'adult', `${year} must be child-grade`)
  }
})

test('recordSignal reads the stored birth year and gates before the EventSignal write', () => {
  const src = read('./event-signals.ts')
  assert.match(src, /ageState\(user\.birthYear\) !== 'adult'/)
  const gate = src.indexOf("ageState(user.birthYear) !== 'adult'")
  const write = src.indexOf('eventSignal.createMany')
  assert.ok(gate > -1 && write > gate, 'the age gate must precede the createMany write')
  assert.match(src, /prisma\.user\.findUnique\(\{ where: \{ id: userId \}, select: \{ birthYear: true \} \}\)/)
})

test('the Resend webhook gates opens and clicks on the send owner being an ascertained adult', () => {
  const src = read('../app/api/webhooks/resend/route.ts')
  assert.match(src, /ageState\(owner\.birthYear\) !== 'adult'/)
  assert.match(src, /select: \{ id: true, userId: true \}/)
  const gate = src.indexOf("ageState(owner.birthYear) !== 'adult'")
  const openWrite = src.indexOf('openedAt: new Date()')
  const clickWrite = src.indexOf('newsletterClick.create')
  assert.ok(gate > -1 && openWrite > gate, 'the gate must precede the open stamp')
  assert.ok(clickWrite > gate, 'the gate must precede the click write')
  // A FAILED owner lookup must not be swallowed as "child-grade": the
  // dedupe row is already written at that point, so the route releases
  // it and answers 500 for a Resend retry (an adult's open/click is
  // never lost to a transient error).
  const lookupFail = src.indexOf("'[resend] webhook owner lookup'")
  assert.ok(lookupFail > -1 && lookupFail < gate, 'the lookup-failure branch must sit before the gate')
  const failBlock = src.slice(lookupFail, gate)
  assert.match(failBlock, /emailWebhookEvent\.delete\(\{ where: \{ id \} \}\)/)
  assert.match(failBlock, /status: 500/)
  // Same for the send lookup ahead of it: a transient failure releases
  // the dedupe row and answers 500 instead of being read as "no send".
  const sendFail = src.indexOf("'[resend] webhook send lookup'")
  assert.ok(sendFail > -1 && sendFail < lookupFail, 'the send-lookup failure branch must sit before the gate')
  const sendBlock = src.slice(sendFail, lookupFail)
  assert.match(sendBlock, /emailWebhookEvent\.delete\(\{ where: \{ id \} \}\)/)
  assert.match(sendBlock, /status: 500/)
  assert.ok(!/findFirst\(\{[\s\S]*?\}\)\.catch\(\(\) => null\)/.test(src), 'the send lookup must not swallow failures as null')
})

test('the Resend webhook suppression path (bounce/complaint) stays ahead of the age gate', () => {
  const src = read('../app/api/webhooks/resend/route.ts')
  const suppression = src.indexOf('emailSuppression.upsert')
  const gate = src.indexOf("ageState(owner.birthYear) !== 'adult'")
  assert.ok(suppression > -1 && gate > suppression, 'deliverability suppression is operational and must not be age-gated')
})

test('campaign conversions store the actor hash only for an ascertained adult', () => {
  const src = read('./sponsorship-store.ts')
  const fn = src.slice(src.indexOf('export async function recordCampaignConversion'))
  assert.match(fn, /ageState\(owner\.birthYear\) === 'adult'\) hash = actorHash\(userId\)/)
  assert.match(fn, /let hash: string \| null = null/)
  assert.ok(!/const hash = userId \? actorHash\(userId\)/.test(fn), 'the unconditional hash assignment must not return')
  assert.match(fn, /kind === 'TICKET' && hash/, 'REPEAT detection stays keyed to the (adult-only) hash')
})

test('listing-change mail derives child-grade itinerary recipients from the itinerary record, adults untouched', () => {
  const src = read('./listing-change-mail.ts')
  assert.match(src, /prisma\.userItinerary\.findMany/)
  assert.match(src, /cleanItineraryItems\(row\.items\)/)
  assert.match(src, /if \(ageState\(user\.birthYear\) === 'adult'\) continue/)
  const signals = src.indexOf("prisma.eventSignal.findMany({ where: { eventId, kind: 'ITINERARY' }")
  const itin = src.indexOf('prisma.userItinerary.findMany')
  assert.ok(signals > -1 && itin > signals, 'the itinerary-record source supplements, never replaces, the existing sources')
  // The exclusions inside the compensation block: already-covered users
  // are skipped, only real event stops count, and removed (tombstoned)
  // stops stay removed.
  const block = src.slice(itin, itin + 1600)
  assert.match(block, /covered\.has\(row\.userId\)/)
  assert.match(block, /item\.id === eventId && item\.kind === 'event' && !isTombstoned\(item, tombstones\)/)
  assert.match(block, /cleanTombstones\(row\.tombstones\)/)
})

test('already-gated paths stay gated (P0 regression pins)', () => {
  const pixel = read('../app/api/nl/o/route.ts')
  assert.match(pixel, /emailActivityAllowed\(user\.emailActivityPersonalisation, user\.birthYear\)/)
  const click = read('../app/api/nl/c/route.ts')
  assert.match(click, /emailActivityAllowed\(person\.emailActivityPersonalisation, person\.birthYear\)/)
  const track = read('./audience-track.ts')
  assert.match(track, /ageState\(user\.birthYear\) === 'adult'/)
})

test('the unsubscribe audit rows stay ungated (rights-action record, excluded from profiling inputs)', () => {
  const click = read('../app/api/nl/c/route.ts')
  const unsub = click.indexOf("if (send && t === 'unsubscribe')")
  assert.ok(unsub > -1)
  const block = click.slice(unsub, unsub + 400)
  assert.match(block, /newsletterClick\.create/)
  assert.ok(!/emailActivityAllowed|ageState/.test(block), 'the unsubscribe record must not be age- or flag-gated')
  const rank = read('./newsletter/rank.ts')
  assert.match(rank, /target: \{ not: 'unsubscribe' \}/)
})
