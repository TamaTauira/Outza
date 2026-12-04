import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { gatePromoterEventCounters, promoterEventUnlocked } from './promoter-events-payload'

// Audit v4 H5, fix round 2: the dashboard's display gating was not enough —
// /api/promoter/events shipped the raw views/ticketClicks counters to every
// free promoter's browser. The payload itself now nulls the gated counters
// for non-unlocked events, under the reach loader's unlock rule. These
// tests fail if a non-unlocked event's payload ever carries a non-null
// gated counter again.

const noUnlock = { pro: false, campaignEventIds: new Set<string>() }

test('a free promoter\'s payload carries null gated counters, not the stored numbers', () => {
  const [gated] = gatePromoterEventCounters(
    [{ id: 'ev-free', views: 1234, ticketClicks: 56, promotions: [] }],
    noUnlock,
  )
  assert.equal(gated.views, null)
  assert.equal(gated.ticketClicks, null)
  // The raw counters must not survive anywhere in the serialised payload.
  const wire = JSON.stringify(gated)
  assert.ok(!wire.includes('1234'), 'payload must not contain the raw views counter')
  assert.ok(!wire.includes('"ticketClicks":56'), 'payload must not contain the raw ticket-clicks counter')
})

test('the payload unlock rule is the reach loader rule', () => {
  const base = { id: 'ev-1', views: 10, ticketClicks: 2 }
  // Promotion ACTIVE or EXPIRED unlocks; PENDING and PAUSED promotions do not.
  assert.equal(promoterEventUnlocked({ ...base, promotions: [{ status: 'ACTIVE' }] }, noUnlock), true)
  assert.equal(promoterEventUnlocked({ ...base, promotions: [{ status: 'EXPIRED' }] }, noUnlock), true)
  assert.equal(promoterEventUnlocked({ ...base, promotions: [{ status: 'PENDING' }] }, noUnlock), false)
  assert.equal(promoterEventUnlocked({ ...base, promotions: [{ status: 'PAUSED' }] }, noUnlock), false)
  assert.equal(promoterEventUnlocked({ ...base, promotions: [] }, noUnlock), false)
  // A Campaign on the event unlocks it (the caller supplies the
  // ACTIVE/EXPIRED/PAUSED campaign event-id set, as the reach loader does).
  assert.equal(
    promoterEventUnlocked({ ...base, promotions: [] }, { pro: false, campaignEventIds: new Set(['ev-1']) }),
    true,
  )
  // Promoter Pro (or an admin) unlocks every event.
  assert.equal(promoterEventUnlocked({ ...base, promotions: [] }, { pro: true, campaignEventIds: new Set() }), true)
})

test('unlocked events keep their real counters in the payload', () => {
  const [open] = gatePromoterEventCounters(
    [{ id: 'ev-pro', views: 77, ticketClicks: 8, promotions: [{ status: 'ACTIVE' }] }],
    noUnlock,
  )
  assert.equal(open.views, 77)
  assert.equal(open.ticketClicks, 8)
})

test('the events route gates its payload through this helper', () => {
  const route = readFileSync(new URL('../app/api/promoter/events/route.ts', import.meta.url), 'utf8')
  assert.ok(route.includes('gatePromoterEventCounters(events'), 'route must map its events through the payload gate')
  assert.ok(route.includes("status: { in: ['ACTIVE', 'EXPIRED', 'PAUSED'] }"), 'route must build the campaign unlock set with the loader statuses')
  assert.ok(!route.includes('events: events.map((event) => ({ ...event'), 'route must not spread raw events into the response')
})
