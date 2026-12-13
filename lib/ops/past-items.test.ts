import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyUndoneGuard,
  eventEndMs,
  eventIsPast,
  isProtectedListing,
  itemIsPast,
  pastGraceMs,
  primaryIsUnparseable,
  selectActionable,
  targetStillAwaitingDecision,
  undoneGuardSince,
  undoneWithinGuard,
  type EventDates,
  type ItemFacts,
  type PastItem,
} from './past-items'
import { dedupeBySubject, distinctDescribedSample } from './sample'
import { restoreVerdict } from './types'

const DAY = 24 * 60 * 60 * 1000
// Monday 14 Dec 2026, 09:30 AEDT.
const NOW = new Date('2026-12-13T22:30:00.000Z')

function event(overrides: Partial<EventDates> = {}): EventDates {
  return {
    id: 'evt1',
    date: new Date('2026-11-07T00:00:00.000Z'),
    endDate: null,
    startsAt: null,
    endsAt: null,
    seriesKey: null,
    recurrence: null,
    status: 'SCHEDULED',
    ...overrides,
  }
}

function facts(overrides: Partial<ItemFacts> = {}): ItemFacts {
  return {
    eventId: 'evt1',
    primaryId: null,
    reportReason: null,
    targetExists: true,
    targetAwaitingDecision: true,
    primaryUnparseable: false,
    auditAction: null,
    protectedSubject: false,
    ...overrides,
  }
}

/** Facts for a quality-audit item whose row action agrees with its kind. */
function auditFacts(kind: string, overrides: Partial<ItemFacts> = {}): ItemFacts {
  return facts({ auditAction: kind, ...overrides })
}

test('a November duplicate pair is past and expires', () => {
  assert.equal(eventIsPast(event(), NOW), true)
  const item = { id: 'i1', kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit', targetId: 'qa1' }
  assert.equal(itemIsPast(item, auditFacts('DUPLICATE_REVIEW', { primaryId: 'evt2' }), true, true), true)
  // Kept listing named by the flag but gone: the flagged side being
  // past is enough. (Unparseable is different — see the R1 test.)
  assert.equal(itemIsPast(item, auditFacts('DUPLICATE_REVIEW', { primaryId: 'evt2' }), true, null), true)
})

test('future items stay with the owner', () => {
  const future = event({ date: new Date('2027-02-06T00:00:00.000Z') })
  assert.equal(eventIsPast(future, NOW), false)
  const item = { id: 'i1', kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit', targetId: 'qa1' }
  assert.equal(itemIsPast(item, auditFacts('DUPLICATE_REVIEW', { primaryId: 'evt2' }), false, false), false)
  // One side still upcoming: linking is still a live decision.
  assert.equal(itemIsPast(item, auditFacts('DUPLICATE_REVIEW', { primaryId: 'evt2' }), true, false), false)
  assert.equal(itemIsPast(item, auditFacts('DUPLICATE_REVIEW', { primaryId: 'evt2' }), false, true), false)
})

test('same-day, ongoing and multi-day listings are not closed early', () => {
  // Today (Sydney): not past.
  assert.equal(eventIsPast(event({ date: new Date('2026-12-14T00:00:00.000Z') }), NOW), false)
  // Yesterday evening, inside the 48-hour grace: not past yet.
  assert.equal(eventIsPast(event({
    date: new Date('2026-12-12T00:00:00.000Z'),
    endsAt: new Date('2026-12-12T12:00:00.000Z'),
  }), NOW), false)
  // Multi-day run that started last week and ends next week: alive.
  assert.equal(eventIsPast(event({
    date: new Date('2026-12-07T00:00:00.000Z'),
    endDate: new Date('2026-12-20T00:00:00.000Z'),
  }), NOW), false)
  // A stale endsAt cannot close a listing whose date moved future.
  assert.equal(eventIsPast(event({
    date: new Date('2027-01-10T00:00:00.000Z'),
    endsAt: new Date('2026-11-07T12:00:00.000Z'),
  }), NOW), false)
  // Well past the grace: past.
  assert.equal(eventIsPast(event({ date: new Date('2026-12-10T00:00:00.000Z') }), NOW), true)
  assert.equal(eventEndMs(event()), new Date('2026-11-08T00:00:00.000Z').getTime())
})

test('postponed, rescheduled and unknown statuses are never past', () => {
  // Old date long past, but the new date has not landed: not past,
  // however old the stored date is.
  for (const status of ['POSTPONED', 'RESCHEDULED']) {
    assert.equal(eventIsPast(event({ status }), NOW), false, status)
    assert.equal(
      eventIsPast(event({ status, date: new Date(NOW.getTime() - 365 * DAY) }), NOW),
      false,
      status,
    )
  }
  // A status outside the known set is uncertain, so it stays too.
  assert.equal(eventIsPast(event({ status: 'TBA' }), NOW), false)
  assert.equal(eventIsPast(event({ status: '' }), NOW), false)
  // Terminal/ordinary statuses with a past date are past.
  assert.equal(eventIsPast(event({ status: 'CANCELLED' }), NOW), true)
  assert.equal(eventIsPast(event({ status: 'SOLD_OUT' }), NOW), true)
  assert.equal(eventIsPast(event({ status: 'SCHEDULED' }), NOW), true)
})

test('a series with future occurrences stays', () => {
  const seriesRow = event({ seriesKey: 'trivia|the-local|sydney', recurrence: 'WEEKLY' })
  assert.equal(eventIsPast(seriesRow, NOW, { hasFutureSeriesSibling: true }), false)
  assert.equal(eventIsPast(seriesRow, NOW, { hasFutureOccurrence: true }), false)
  // Recurrence alone gets the longer grace, then expires: last
  // occurrence 20 days ago with nothing future on file is over.
  const recent = event({ date: new Date(NOW.getTime() - 10 * DAY), recurrence: 'WEEKLY' })
  assert.equal(eventIsPast(recent, NOW), false)
  const stale = event({ date: new Date(NOW.getTime() - 20 * DAY), recurrence: 'WEEKLY' })
  assert.equal(eventIsPast(stale, NOW), true)
})

test('recurrence grace is period-aware and monthly-safe', () => {
  assert.equal(pastGraceMs(null), 48 * 60 * 60 * 1000)
  assert.equal(pastGraceMs('WEEKLY'), 14 * DAY)
  assert.equal(pastGraceMs('FORTNIGHTLY'), 28 * DAY)
  assert.equal(pastGraceMs('MONTHLY'), 45 * DAY)
  // Unknown-period markers get the monthly-safe maximum.
  assert.equal(pastGraceMs('RECURRING'), 45 * DAY)
  assert.equal(pastGraceMs('SOMETHING_NEW'), 45 * DAY)

  // A monthly series 20 days after its last known date is mid-cycle,
  // not over: the next occurrence may simply not be ingested yet.
  const monthlyMidCycle = event({ date: new Date(NOW.getTime() - 20 * DAY), recurrence: 'MONTHLY' })
  assert.equal(eventIsPast(monthlyMidCycle, NOW), false)
  const monthly44 = event({ date: new Date(NOW.getTime() - 44 * DAY), recurrence: 'MONTHLY' })
  assert.equal(eventIsPast(monthly44, NOW), false)
  // 47 days after the date (46 after its end-of-day) the 45-day
  // grace has run: over.
  const monthlyStale = event({ date: new Date(NOW.getTime() - 47 * DAY), recurrence: 'MONTHLY' })
  assert.equal(eventIsPast(monthlyStale, NOW), true)
  // Fortnightly sits between weekly and monthly.
  const fortnightlyMid = event({ date: new Date(NOW.getTime() - 20 * DAY), recurrence: 'FORTNIGHTLY' })
  assert.equal(eventIsPast(fortnightlyMid, NOW), false)
  const fortnightlyStale = event({ date: new Date(NOW.getTime() - 30 * DAY), recurrence: 'FORTNIGHTLY' })
  assert.equal(eventIsPast(fortnightlyStale, NOW), true)
})

test('protected listings are detected the same way the resolver detects them', () => {
  const plain = { promoterId: null, organiserEditedAt: null, promotions: [], fieldOverrides: [] }
  assert.equal(isProtectedListing(plain), false)
  assert.equal(isProtectedListing({ ...plain, promoterId: 'user1' }), true)
  assert.equal(isProtectedListing({ ...plain, organiserEditedAt: new Date() }), true)
  assert.equal(isProtectedListing({ ...plain, promotions: [{ id: 'promo1' }] }), true)
  assert.equal(isProtectedListing({ ...plain, fieldOverrides: [{ id: 'override1' }] }), true)
})

test('human-reserved classes never expire, however past the event', () => {
  const base = { id: 'i1', targetId: 't1' }
  const protectedPair = (kind: string) => auditFacts(kind, { primaryId: 'evt2', protectedSubject: true })
  // Protected duplicate pairs stay with a person, both kinds, even
  // when both sides are past or the kept side is gone.
  assert.equal(itemIsPast({ ...base, kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit' }, protectedPair('DUPLICATE_REVIEW'), true, true), false)
  assert.equal(itemIsPast({ ...base, kind: 'DUPLICATE_FLAGGED', targetType: 'quality_audit' }, protectedPair('DUPLICATE_FLAGGED'), true, true), false)
  assert.equal(itemIsPast({ ...base, kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit' }, auditFacts('DUPLICATE_REVIEW', { primaryId: 'evt2', protectedSubject: true }), true, null), false)
  // The coords phase digests protected listings, so their flags stay.
  assert.equal(itemIsPast({ ...base, kind: 'MISSING_COORDS', targetType: 'quality_audit' }, auditFacts('MISSING_COORDS', { protectedSubject: true }), true, null), false)
  // A duplicate report on a protected listing is a duplicate
  // judgement for a person; other structured reports still expire.
  assert.equal(itemIsPast({ ...base, kind: 'EVENT_REPORT', targetType: 'event_report' }, facts({ reportReason: 'DUPLICATE', protectedSubject: true }), true, null), false)
  assert.equal(itemIsPast({ ...base, kind: 'EVENT_REPORT', targetType: 'event_report' }, facts({ reportReason: 'WRONG_DATE', protectedSubject: true }), true, null), true)
  // Time-conflict / expired-hidden flags are auto-closed by their
  // phases even on protected listings, so expiry may retire them.
  assert.equal(itemIsPast({ ...base, kind: 'TIME_CONFLICT', targetType: 'quality_audit' }, auditFacts('TIME_CONFLICT', { protectedSubject: true }), true, null), true)
  assert.equal(itemIsPast({ ...base, kind: 'EXPIRED_HIDDEN', targetType: 'quality_audit' }, auditFacts('EXPIRED_HIDDEN', { protectedSubject: true }), true, null), true)
  // Claims never expire: no auto-REJECTED for competing, promoted,
  // disputed or evidence-requested claims — or any claim.
  assert.equal(itemIsPast({ ...base, kind: 'EVENT_CLAIM', targetType: 'event_claim' }, facts(), true, null), false)
  assert.equal(itemIsPast({ ...base, kind: 'EVENT_CLAIM', targetType: 'event_claim' }, facts({ protectedSubject: true }), true, null), false)
})

test('a switched-off rule class neither expires nor hides', () => {
  const base = { id: 'i1', targetId: 't1' }
  const pair = { ...base, kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit' }
  const pairFacts = auditFacts('DUPLICATE_REVIEW', { primaryId: 'evt2' })
  assert.equal(itemIsPast(pair, pairFacts, true, true, { duplicate_review: false }), false)
  assert.equal(itemIsPast(pair, pairFacts, true, true, { duplicate_review: true }), true)
  // Switching off one class does not stop another.
  assert.equal(itemIsPast(pair, pairFacts, true, true, { claims: false }), true)
  assert.equal(
    itemIsPast({ ...base, kind: 'HELD_EVENT', targetType: 'event' }, facts(), true, null, { held_events: false }),
    false,
  )
  assert.equal(
    itemIsPast({ ...base, kind: 'EVENT_REPORT', targetType: 'event_report' }, facts({ reportReason: 'WRONG_DATE' }), true, null, { event_reports: false }),
    false,
  )
  assert.equal(
    itemIsPast({ ...base, kind: 'MISSING_COORDS', targetType: 'quality_audit' }, auditFacts('MISSING_COORDS'), true, null, { missing_coords: false }),
    false,
  )
  assert.equal(
    itemIsPast({ ...base, kind: 'TIME_CONFLICT', targetType: 'quality_audit' }, auditFacts('TIME_CONFLICT'), true, null, { time_conflict: false }),
    false,
  )
  assert.equal(
    itemIsPast({ ...base, kind: 'EXPIRED_HIDDEN', targetType: 'quality_audit' }, auditFacts('EXPIRED_HIDDEN'), true, null, { expired_hidden: false }),
    false,
  )
  assert.equal(
    itemIsPast({ ...base, kind: 'DUPLICATE_FLAGGED', targetType: 'quality_audit' }, auditFacts('DUPLICATE_FLAGGED', { primaryId: 'evt2' }), true, true, { duplicate_flagged: false }),
    false,
  )
})

test('class table: event-bound classes expire, persistent subjects do not', () => {
  const base = { id: 'i1', targetId: 't1' }
  assert.equal(itemIsPast({ ...base, kind: 'MISSING_COORDS', targetType: 'quality_audit' }, auditFacts('MISSING_COORDS'), true, null), true)
  assert.equal(itemIsPast({ ...base, kind: 'TIME_CONFLICT', targetType: 'quality_audit' }, auditFacts('TIME_CONFLICT'), true, null), true)
  assert.equal(itemIsPast({ ...base, kind: 'EXPIRED_HIDDEN', targetType: 'quality_audit' }, auditFacts('EXPIRED_HIDDEN'), true, null), true)
  assert.equal(itemIsPast({ ...base, kind: 'HELD_EVENT', targetType: 'event' }, facts(), true, null), true)
  assert.equal(itemIsPast({ ...base, kind: 'EVENT_REPORT', targetType: 'event_report' }, facts({ reportReason: 'WRONG_DATE' }), true, null), true)
  assert.equal(itemIsPast({ ...base, kind: 'EVENT_REPORT', targetType: 'event_report' }, facts({ reportReason: 'DUPLICATE' }), true, null), true)
  // Free-text reports may concern the organiser beyond this listing,
  // and an unrecognised reason fails safe the same way.
  assert.equal(itemIsPast({ ...base, kind: 'EVENT_REPORT', targetType: 'event_report' }, facts({ reportReason: 'OTHER' }), true, null), false)
  assert.equal(itemIsPast({ ...base, kind: 'EVENT_REPORT', targetType: 'event_report' }, facts({ reportReason: 'UNSAFE' }), true, null), false)
  assert.equal(itemIsPast({ ...base, kind: 'EVENT_REPORT', targetType: 'event_report' }, facts(), true, null), false)
  // Venue subjects persist beyond any event.
  assert.equal(itemIsPast({ ...base, kind: 'VENUE_CLAIM', targetType: 'venue_claim' }, facts({ eventId: null }), true, null), false)
  assert.equal(itemIsPast({ ...base, kind: 'VENUE_PROFILE', targetType: 'venue_profile' }, facts({ eventId: null }), true, null), false)
  // Unknown classes and missing targets fail safe to the owner,
  // including audit kinds expiry does not know.
  assert.equal(itemIsPast({ ...base, kind: 'WHATEVER', targetType: 'mystery' }, facts(), true, null), false)
  assert.equal(itemIsPast({ ...base, kind: 'SUSPECT_IMAGE', targetType: 'quality_audit' }, auditFacts('SUSPECT_IMAGE'), true, null), false)
  assert.equal(itemIsPast({ ...base, kind: 'SOURCE_FAILURE', targetType: 'quality_audit' }, auditFacts('SOURCE_FAILURE'), true, null), false)
  assert.equal(itemIsPast({ ...base, kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit' }, auditFacts('DUPLICATE_REVIEW', { targetExists: false }), true, true), false)
  assert.equal(itemIsPast({ ...base, kind: 'MISSING_COORDS', targetType: 'quality_audit' }, auditFacts('MISSING_COORDS', { eventId: null }), true, null), false)
})

test('the undone-expiry guard windows on the undo, not the decision', () => {
  // Decision created day 0, undone on day 29 (inside the 30-day undo
  // window), checked on day 31: still suppressed, because the guard
  // runs 30 days from the undo. A creation-anchored window would
  // have re-expired it around day 30.
  const undoneAt = new Date(NOW.getTime() - 2 * DAY)
  assert.equal(undoneWithinGuard(undoneAt, NOW), true)
  assert.equal(undoneGuardSince(NOW).getTime(), NOW.getTime() - 30 * DAY)
  // An undo 31 days ago no longer suppresses; no undo never does.
  assert.equal(undoneWithinGuard(new Date(NOW.getTime() - 31 * DAY), NOW), false)
  assert.equal(undoneWithinGuard(null, NOW), false)

  const past = new Map<string, PastItem>([
    ['i1', { item: { id: 'i1', kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit', targetId: 'qa1' }, eventId: 'evt1', primaryId: 'evt2' }],
    ['i2', { item: { id: 'i2', kind: 'HELD_EVENT', targetType: 'event', targetId: 'evt9' }, eventId: 'evt9', primaryId: null }],
  ])
  const guarded = applyUndoneGuard(past, [
    { targetType: 'quality_audit', targetId: 'qa1', undoneAt },
    // Same target id under a different type does not suppress.
    { targetType: 'event_report', targetId: 'evt9', undoneAt },
    // A stale undo does not suppress either.
    { targetType: 'event', targetId: 'evt9', undoneAt: new Date(NOW.getTime() - 31 * DAY) },
  ], NOW)
  assert.deepEqual([...guarded.keys()], ['i2'])
  // The input map is left alone.
  assert.equal(past.size, 2)
})

test('email selection excludes past items from the shown list and the count', () => {
  const items = Array.from({ length: 40 }, (_, i) => ({ id: `item-${i}` }))
  const pastIds = new Set(items.slice(0, 24).map((item) => item.id))
  const selection = selectActionable(items, pastIds, 40, 30)
  assert.equal(selection.waiting, 16)
  assert.equal(selection.shownItems.length, 16)
  assert.equal(selection.extra, 0)
  assert.ok(selection.shownItems.every((item) => !pastIds.has(item.id)))

  // More actionable than shown: extra counts only actionable items.
  const big = Array.from({ length: 100 }, (_, i) => ({ id: `b-${i}` }))
  const bigPast = new Set(big.slice(0, 10).map((item) => item.id))
  const bigSelection = selectActionable(big, bigPast, 100, 30)
  assert.equal(bigSelection.waiting, 90)
  assert.equal(bigSelection.shownItems.length, 30)
  assert.equal(bigSelection.extra, 60)

  // Window smaller than the queue: beyond-window items count as
  // waiting (headline overstates, never understates).
  const capped = selectActionable(items, pastIds, 247, 30)
  assert.equal(capped.waiting, 16 + (247 - 40))
  assert.equal(capped.shownItems.length, 16)
})

test('spot-check sample dedupes by subject and oversamples to fill the cap', () => {
  const rows = [
    { id: 'd1', subject: 'earnest' },
    { id: 'd2', subject: 'earnest' },
    { id: 'd3', subject: 'earnest' },
    { id: 'd4', subject: 'earnest' },
    { id: 'd5', subject: 'laneway' },
    { id: 'd6', subject: 'laneway' },
    { id: 'd7', subject: 'rodeo' },
    { id: 'd8', subject: 'gig-a' },
    { id: 'd9', subject: 'gig-b' },
  ]
  const deduped = dedupeBySubject(rows, (row) => row.subject, 20)
  assert.deepEqual(deduped.map((row) => row.id), ['d1', 'd5', 'd7', 'd8', 'd9'])
  // Cap still honoured, first occurrence wins.
  assert.deepEqual(dedupeBySubject(rows, (row) => row.subject, 2).map((row) => row.id), ['d1', 'd5'])
  assert.deepEqual(dedupeBySubject([], (row: { subject: string }) => row.subject, 20), [])
})

test('spot-check sample past the describe bound shrinks instead of repeating', () => {
  // Only the first rows were described (the bound was hit); the
  // undescribed tail repeats subjects already in the sample. Filling
  // the cap from it by target would reintroduce those repeats, so
  // the sample comes back short and distinct instead.
  const rows = [
    { id: 'd1', subject: 'earnest' },
    { id: 'd2', subject: 'earnest' },
    { id: 'd3', subject: 'laneway' },
    { id: 'd4', subject: 'earnest' },
    { id: 'd5', subject: 'laneway' },
    { id: 'd6', subject: 'rodeo' },
  ]
  const described = new Set(['d1', 'd2', 'd3'])
  const sample = distinctDescribedSample(rows, described, (row) => row.subject, 20)
  assert.deepEqual(sample.map((row) => row.id), ['d1', 'd3'])
  // With everything described, oversampling still fills past repeats.
  const all = distinctDescribedSample(rows, new Set(rows.map((row) => row.id)), (row) => row.subject, 20)
  assert.deepEqual(all.map((row) => row.id), ['d1', 'd3', 'd6'])
})

test('an unparseable duplicate flag never expires; a parsed-but-gone kept side may', () => {
  // The mapping the classifier applies to the audit row: only a
  // duplicate action with no parsed id is a parse failure. A parsed
  // id is not, whatever happened to that row since, and other audit
  // kinds never carry a kept listing to parse.
  assert.equal(primaryIsUnparseable('DUPLICATE_REVIEW', null), true)
  assert.equal(primaryIsUnparseable('DUPLICATE_FLAGGED', null), true)
  assert.equal(primaryIsUnparseable('DUPLICATE_REVIEW', 'evt2'), false)
  assert.equal(primaryIsUnparseable('MISSING_COORDS', null), false)
  assert.equal(primaryIsUnparseable(null, null), false)

  const base = { id: 'i1', targetId: 'qa1' }
  for (const kind of ['DUPLICATE_REVIEW', 'DUPLICATE_FLAGGED']) {
    const item = { ...base, kind, targetType: 'quality_audit' }
    // Flagged side past and unprotected, kept side unknown: it may
    // be upcoming or protected, so neither pair invariant can be
    // checked and the item stays with the owner — in the shared
    // verdict, so the digest shows and counts it too.
    const unparseable = auditFacts(kind, { primaryUnparseable: primaryIsUnparseable(kind, null) })
    assert.equal(itemIsPast(item, unparseable, true, null), false, kind)
    const shown = selectActionable([item], new Set<string>(), 1, 30)
    assert.deepEqual(shown.shownItems.map((row) => row.id), ['i1'], kind)
    assert.equal(shown.waiting, 1, kind)
    // Parsed id, row gone (primaryPast null): the flagged side
    // alone is judged, as the duplicate phase itself dismisses it.
    const gone = auditFacts(kind, { primaryId: 'evt2', primaryUnparseable: primaryIsUnparseable(kind, 'evt2') })
    assert.equal(itemIsPast(item, gone, true, null), true, kind)
    // Parsed id, row present and upcoming: still a live decision.
    assert.equal(itemIsPast(item, gone, true, false), false, kind)
  }
})

test('a target no longer awaiting a decision fails safe, so sweep and email agree', () => {
  // The mapping the classifier applies to the loaded target state:
  // only the state the sweep would close counts as awaiting.
  assert.equal(targetStillAwaitingDecision('quality_audit', 'OPEN'), true)
  assert.equal(targetStillAwaitingDecision('quality_audit', 'DISMISSED'), false)
  assert.equal(targetStillAwaitingDecision('quality_audit', 'APPROVED'), false)
  // A status-null audit is a log row, not a question.
  assert.equal(targetStillAwaitingDecision('quality_audit', null), false)
  assert.equal(targetStillAwaitingDecision('event_report', 'OPEN'), true)
  assert.equal(targetStillAwaitingDecision('event_report', 'RESOLVED'), false)
  assert.equal(targetStillAwaitingDecision('event_report', 'DISMISSED'), false)
  assert.equal(targetStillAwaitingDecision('event', 'review'), true)
  assert.equal(targetStillAwaitingDecision('event', 'approved'), false)
  assert.equal(targetStillAwaitingDecision('event', 'hidden'), false)
  assert.equal(targetStillAwaitingDecision('event', null), false)
  assert.equal(targetStillAwaitingDecision('event_claim', 'PENDING'), false)

  const base = { id: 'i1', targetId: 't1' }
  // Event long past in every case; only the target state differs.
  // Terminal audit/report and no-longer-held listing stay
  // owner-visible instead of being hidden from the email while the
  // sweep skips them forever (duplicate legacy items for one target
  // strand the same way after the first expires, and now surface).
  const pair = { ...base, kind: 'DUPLICATE_REVIEW', targetType: 'quality_audit' }
  for (const status of ['DISMISSED', 'APPROVED', null]) {
    const terminal = auditFacts('DUPLICATE_REVIEW', {
      primaryId: 'evt2',
      targetAwaitingDecision: targetStillAwaitingDecision('quality_audit', status),
    })
    assert.equal(itemIsPast(pair, terminal, true, true), false, String(status))
  }
  const report = { ...base, kind: 'EVENT_REPORT', targetType: 'event_report' }
  for (const status of ['RESOLVED', 'DISMISSED']) {
    const terminal = facts({
      reportReason: 'WRONG_DATE',
      targetAwaitingDecision: targetStillAwaitingDecision('event_report', status),
    })
    assert.equal(itemIsPast(report, terminal, true, null), false, status)
  }
  const held = { ...base, kind: 'HELD_EVENT', targetType: 'event' }
  for (const moderationStatus of ['approved', 'hidden', null]) {
    const noLongerHeld = facts({
      targetAwaitingDecision: targetStillAwaitingDecision('event', moderationStatus),
    })
    assert.equal(itemIsPast(held, noLongerHeld, true, null), false, String(moderationStatus))
  }
  // The awaiting counterparts still expire, and a terminal-target
  // item is shown and counted by the email selection.
  assert.equal(itemIsPast(pair, auditFacts('DUPLICATE_REVIEW', { primaryId: 'evt2' }), true, true), true)
  assert.equal(itemIsPast(report, facts({ reportReason: 'WRONG_DATE' }), true, null), true)
  assert.equal(itemIsPast(held, facts(), true, null), true)
  const shown = selectActionable([pair], new Set<string>(), 1, 30)
  assert.deepEqual(shown.shownItems.map((row) => row.id), ['i1'])
  assert.equal(shown.waiting, 1)
})

test('the audit kind comes from the audit row, and a mislabelled item fails safe', () => {
  const base = { id: 'i1', targetId: 'qa1' }
  // A TIME_CONFLICT item over a protected duplicate-pair audit must
  // not expire it under the time-conflict class, which auto-closes
  // even on protected listings.
  const mislabelled = { ...base, kind: 'TIME_CONFLICT', targetType: 'quality_audit' }
  const pairAudit = auditFacts('DUPLICATE_REVIEW', { primaryId: 'evt2', protectedSubject: true })
  assert.equal(itemIsPast(mislabelled, pairAudit, true, true), false)
  // Any disagreement fails safe, even between two expirable kinds,
  // and a missing action on an existing audit row does too.
  const coordsItem = { ...base, kind: 'MISSING_COORDS', targetType: 'quality_audit' }
  assert.equal(itemIsPast(coordsItem, auditFacts('TIME_CONFLICT'), true, null), false)
  assert.equal(itemIsPast(coordsItem, facts({ auditAction: null }), true, null), false)
  // Agreement expires as before.
  assert.equal(itemIsPast(coordsItem, auditFacts('MISSING_COORDS'), true, null), true)
})

test('conditional restore counts already-in-before-state as restored, for safe retry', () => {
  // The update put the row back.
  assert.equal(restoreVerdict({ count: 1, beforeStatus: 'OPEN', currentStatus: 'DISMISSED' }), 'restored')
  // Partial-success undo, retried: the audit was restored on the
  // first attempt (OPEN, its before-state) and the item write then
  // failed. On retry the audit's conditional restore matches
  // nothing, but it is already back — counting it as restored is
  // what lets the waiting item reopen instead of the undo being
  // marked done with the item still HANDLED.
  assert.equal(restoreVerdict({ count: 0, beforeStatus: 'OPEN', currentStatus: 'OPEN' }), 'already-restored')
  assert.equal(restoreVerdict({ count: 0, beforeStatus: 'PENDING', currentStatus: 'PENDING' }), 'already-restored')
  // A digest item restored to QUEUED and since promoted is waiting
  // either way; an owner-decided item is not.
  assert.equal(
    restoreVerdict({ count: 0, beforeStatus: 'QUEUED', currentStatus: 'OPEN', equivalentStatuses: ['OPEN', 'QUEUED'] }),
    'already-restored',
  )
  assert.equal(
    restoreVerdict({ count: 0, beforeStatus: 'OPEN', currentStatus: 'APPROVED', equivalentStatuses: ['OPEN', 'QUEUED'] }),
    'moved-on',
  )
  // Moved on to a different closed state, or gone: not restored,
  // and the restore must not clobber it.
  assert.equal(restoreVerdict({ count: 0, beforeStatus: 'OPEN', currentStatus: 'APPROVED' }), 'moved-on')
  assert.equal(restoreVerdict({ count: 0, beforeStatus: 'OPEN', currentStatus: null }), 'moved-on')
  assert.equal(restoreVerdict({ count: 0, beforeStatus: 'OPEN', currentStatus: 'DISMISSED' }), 'moved-on')
})
