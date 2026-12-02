import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildSignals,
  hasAnySignal,
  railReasons,
  rankPersonalEvents,
  savedDayPicks,
  scorePersonalEvent,
  summariseNew,
  type PersonalCandidate,
} from './home-personal'
import { venueKey } from './together'

const signals = buildSignals({
  preferredCategories: ['Music'],
  vibeCategories: ['Sports'],
  venueFollows: [{ venueKey: venueKey('Enmore Theatre', 'Sydney'), venueName: 'Enmore Theatre' }],
  promoterFollows: [{ promoterId: 'prom-1', name: 'Good Nights Co' }],
  saved: [
    { eventId: 'saved-1', category: 'Comedy', venueName: 'Factory Theatre', city: 'Sydney' },
    { eventId: 'saved-2', category: 'Comedy', venueName: 'Giant Dwarf', city: 'Sydney' },
    { eventId: 'saved-3', category: 'Music', venueName: 'Oxford Art Factory', city: 'Sydney' },
  ],
})

const ev = (id: string, extra: Partial<PersonalCandidate> = {}): PersonalCandidate => ({
  id,
  date: '2026-12-10',
  venueName: 'Some Hall',
  city: 'Sydney',
  category: 'Business',
  promoterId: null,
  ...extra,
})

test('a member with no follows, saves or vibe has no signals — nothing is dressed up', () => {
  const empty = buildSignals({ preferredCategories: [], vibeCategories: [], venueFollows: [], promoterFollows: [], saved: [] })
  assert.equal(hasAnySignal(empty), false)
  assert.equal(hasAnySignal(signals), true)
})

test('followed venue beats everything; the reason names the venue as followed', () => {
  const scored = scorePersonalEvent(ev('a', { venueName: 'Enmore Theatre', category: 'Music' }), signals)
  assert.equal(scored?.score, 100)
  assert.equal(scored?.reason.label, 'you follow Enmore Theatre')
})

test('a same-named venue in another city is not the followed venue', () => {
  const scored = scorePersonalEvent(ev('a', { venueName: 'Enmore Theatre', city: 'Melbourne', category: 'Business' }), signals)
  assert.equal(scored, null)
})

test('followed promoter, saved venue, followed category, saved category and vibe rank in that order', () => {
  const byPromoter = scorePersonalEvent(ev('a', { promoterId: 'prom-1' }), signals)
  const bySavedVenue = scorePersonalEvent(ev('b', { venueName: 'Factory Theatre' }), signals)
  const byCategory = scorePersonalEvent(ev('c', { category: 'Music', venueName: 'Elsewhere' }), signals)
  const bySavedCategory = scorePersonalEvent(ev('d', { category: 'Comedy', venueName: 'Elsewhere' }), signals)
  const byVibe = scorePersonalEvent(ev('e', { category: 'Sports', venueName: 'Elsewhere' }), signals)
  assert.ok(byPromoter!.score > bySavedVenue!.score)
  assert.ok(bySavedVenue!.score > byCategory!.score)
  assert.ok(byCategory!.score > bySavedCategory!.score)
  assert.ok(bySavedCategory!.score > byVibe!.score)
  assert.equal(byPromoter?.reason.label, 'you follow Good Nights Co')
  assert.equal(bySavedCategory?.reason.label, 'more Comedy like your saves')
})

test('an event outside every signal does not belong in the rail', () => {
  assert.equal(scorePersonalEvent(ev('a', { category: 'Business' }), signals), null)
})

test('the rail drops the member’s own saves, dedupes, and orders by strength then soonest', () => {
  const rows = [
    ev('saved-1', { category: 'Music' }),
    ev('late-venue', { venueName: 'Enmore Theatre', date: '2026-12-20' }),
    ev('early-venue', { venueName: 'Enmore Theatre', date: '2026-12-05' }),
    ev('early-venue', { venueName: 'Enmore Theatre', date: '2026-12-05' }),
    ev('cat', { category: 'Music', date: '2026-12-04' }),
    ev('none', { category: 'Business', date: '2026-12-03' }),
  ]
  const ranked = rankPersonalEvents(rows, signals)
  assert.deepEqual(ranked.map((r) => r.event.id), ['early-venue', 'late-venue', 'cat'])
})

test('rail reasons are distinct, strongest first, capped at two', () => {
  const ranked = rankPersonalEvents([
    ev('a', { venueName: 'Enmore Theatre' }),
    ev('b', { category: 'Music' }),
    ev('c', { category: 'Comedy' }),
  ], signals)
  assert.deepEqual(railReasons(ranked), ['you follow Enmore Theatre', 'you follow Music'])
})

test('new-since counts only the member’s world, and names followed venues with new dates', () => {
  const rows = [
    { id: '1', venueName: 'Enmore Theatre', city: 'Sydney', category: 'Business', promoterId: null },
    { id: '2', venueName: 'Enmore Theatre', city: 'Sydney', category: 'Music', promoterId: null },
    { id: '3', venueName: 'Random Hall', city: 'Sydney', category: 'Music', promoterId: null },
    { id: '4', venueName: 'Random Hall', city: 'Sydney', category: 'Business', promoterId: null },
    { id: '5', venueName: 'Enmore Theatre', city: 'Melbourne', category: 'Music', promoterId: null },
    { id: '6', venueName: 'Random Hall', city: 'Sydney', category: 'Business', promoterId: 'prom-1' },
  ]
  const summary = summariseNew(rows, signals)
  // 1, 2 (followed venue), 3 (followed category), 6 (followed promoter) count.
  // 4 matches nothing; 5 is the wrong city's Enmore (its Music category still counts it) — see below.
  assert.equal(summary.total, 5)
  assert.deepEqual(summary.venues, [{ venueName: 'Enmore Theatre', count: 2 }])
})

test('saved day picks speak only for live copies, soonest first, capped at two per day', () => {
  const saved = [
    { eventId: 'a', title: 'Late show', date: '2026-12-03', time: '21:00', venueName: 'Hall', status: 'SCHEDULED', duplicateOfId: null },
    { eventId: 'b', title: 'Early show', date: '2026-12-03', time: '18:30', venueName: 'Hall', status: 'SCHEDULED', duplicateOfId: null },
    { eventId: 'c', title: 'Third show', date: '2026-12-03', time: '22:00', venueName: 'Hall', status: 'SCHEDULED', duplicateOfId: null },
    { eventId: 'd', title: 'Cancelled', date: '2026-12-03', time: '19:00', venueName: 'Hall', status: 'CANCELLED', duplicateOfId: null },
    { eventId: 'e', title: 'Dupe copy', date: '2026-12-03', time: '19:00', venueName: 'Hall', status: 'SCHEDULED', duplicateOfId: 'a' },
    { eventId: 'h', title: 'Postponed', date: '2026-12-03', time: '19:30', venueName: 'Hall', status: 'POSTPONED', duplicateOfId: null },
    { eventId: 'i', title: 'Sold out', date: '2026-12-03', time: '19:45', venueName: 'Hall', status: 'SOLD_OUT', duplicateOfId: null },
    { eventId: 'j', title: 'Rescheduled', date: '2026-12-04', time: '20:00', venueName: 'Hall', status: 'RESCHEDULED', duplicateOfId: null },
    { eventId: 'f', title: 'Tomorrow gig', date: '2026-12-04', time: null, venueName: 'Hall', status: 'SCHEDULED', duplicateOfId: null },
    { eventId: 'g', title: 'Later', date: '2026-12-09', time: '19:00', venueName: 'Hall', status: 'SCHEDULED', duplicateOfId: null },
  ]
  // Midnight at the start of 3 Dec in Sydney (the rows' default city):
  // nothing has started yet, so every phrase is the start clock's own.
  const picks = savedDayPicks(saved, new Date('2026-12-03T00:00:00+11:00'))
  assert.deepEqual(picks.map((p) => p.id), ['b', 'a', 'j', 'f'])
  // Tomorrow: the rescheduled gig (20:00) speaks; the timeless one sorts last.
  assert.deepEqual(picks.map((p) => p.when), ['tonight', 'tonight', 'tomorrow night', 'tomorrow'])
})

test('a saved 2:00pm gig is announced as this afternoon, never tonight', () => {
  const saved = [
    { eventId: 'w', title: 'Warehouse sale', date: '2026-12-03', time: '14:00', venueName: 'Studio', status: 'SCHEDULED', duplicateOfId: null },
    { eventId: 'm', title: 'Morning market', date: '2026-12-03', time: '09:30', venueName: 'Grounds', status: 'SCHEDULED', duplicateOfId: null },
  ]
  const picks = savedDayPicks(saved, new Date('2026-12-03T08:00:00+11:00'))
  assert.deepEqual(picks.map((p) => [p.id, p.when]), [['m', 'this morning'], ['w', 'this afternoon']])
})
