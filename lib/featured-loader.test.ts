import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

// Loader parity for the featured rail (B1 round 4). The rail's price
// participants are resolved in lib/featured-rail at board parity:
// POSTPONED and SOLD_OUT duplicate copies price against a showing,
// exactly as they do in the board collapse, so a conflicting $99
// SOLD_OUT copy blanks the price and a POSTPONED $40 copy stamps an
// unpriced live one. That behaviour is unreachable in production if
// the loader filters those copies out first — the board's boardWhere
// excludes only CANCELLED. These source pins hold the loader at the
// same parity, so the lib-level participant tests describe what the
// live route can actually produce.

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8')

test('the featured route loads rail price participants at board parity', () => {
  const src = read('../app/api/featured/route.ts')
  assert.ok(
    !src.includes("notIn: ['CANCELLED', 'POSTPONED', 'SOLD_OUT']"),
    'no rail-feeding query in the featured route may exclude POSTPONED/SOLD_OUT copies — they are price participants, as on the board',
  )
  // Both rail-feeding status filters — listable() for the organic
  // pools and the promotions event filter for package cards — exclude
  // CANCELLED copies only.
  // Compound-cancelled parity (RED 796 H-B): listable() carries
  // the shared NOT_CANCELLED arm; promotions carry discovery.
  assert.ok(src.includes('NOT_CANCELLED_STATUS_WHERE'), 'listable() excludes compound-cancelled copies')
  assert.ok(!src.includes("status: { not: 'CANCELLED' }"), 'no exact-only cancelled exclusion')
})

test('the featured loader keeps the board duplicate and deleted-row guards', () => {
  const src = read('../app/api/featured/route.ts')
  assert.ok(src.includes('duplicateOfId: null'), 'listable() still excludes merged duplicates at load time')
  const promo = src.slice(src.indexOf('prisma.promotion.findMany'), src.indexOf('const frontRow'))
  assert.ok(promo.includes('duplicateOfId: null'), 'the promotions event filter still excludes merged duplicates')
  assert.ok(promo.includes('deletedAt: null'), 'the promotions event filter still excludes deleted rows')
  // The organic pools take the shared discovery judgement (deletedAt, status, duplicate, held-back).
  assert.ok(src.includes('...PUBLIC_DISCOVERY_AND'), 'the organic pools apply the shared discovery judgement')
})

test('rail card selection still drops blocked statuses in the lib', () => {
  // Widening the loader is safe only while every displayed card is
  // chosen through the lib's blocked-status guards: a POSTPONED or
  // SOLD_OUT row may price a showing but must never become the card.
  const rail = read('./featured-rail.ts')
  assert.ok(
    rail.includes('isCancelledStatus(status)') && rail.includes("new Set(['POSTPONED', 'SOLD_OUT'])"),
    'featured-rail blocks compound-cancelled, POSTPONED and SOLD_OUT for selection',
  )
  assert.ok(rail.includes('function chooseOccurrence'), 'occurrences are still chosen through chooseOccurrence')
  assert.ok(rail.includes('!occurrenceOver(row, day, nowMinutes)'), 'chooseOccurrence still drops over occurrences, blocked statuses included')
  assert.ok(rail.includes('export function featuredIneligible'), 'featuredIneligible still guards the crowd and paid selection paths')
})
