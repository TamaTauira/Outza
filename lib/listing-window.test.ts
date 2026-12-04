import assert from 'node:assert/strict'
import { test } from 'node:test'
import { orderedDayParts } from './board'
import {
  fieldConflicts,
  boardClockLine,
  formatBoardRange,
  formatUpdated,
  hasPublishedEndTime,
  freshCheckedLabel,
  listingBucket,
  liveStatus,
  nearStartPlan,
  orderedWindow,
  rankBoard,
  rankWindow,
  refreshSuccessRate,
  repeatedSourceFailures,
  reportsPerThousand,
  resolveSchedule,
  sameRealWorldEvent,
  scheduleFields,
  sourceUpdatedLine,
  venueHoursFit,
} from './listing-window'

const day = '2026-10-30'
const base = {
  date: `${day}T00:00:00.000Z`,
  city: 'Sydney',
  status: 'SCHEDULED',
  venueName: 'Enmore Theatre',
  duplicateOfId: null as string | null,
}

test('tonight does not lead with morning-only, cancelled, sold-out or expired events', () => {
  const rows = [
    { ...base, id: 'morn', title: 'Morning market', time: '09:00', endTime: '12:00' },
    { ...base, id: 'span', title: 'Day fair', time: '10:00', endTime: '21:00' },
    { ...base, id: 'gig', title: 'Late show', time: '19:30', endTime: '22:00' },
    { ...base, id: 'all', title: 'Exhibition', time: null },
    { ...base, id: 'old', title: 'Yesterday', date: '2026-10-28T00:00:00.000Z', time: '19:00' },
    { ...base, id: 'cancel', title: 'Called off', time: '20:00', status: 'CANCELLED' },
    { ...base, id: 'sold', title: 'Sold out show', time: '18:00', status: 'SOLD_OUT' },
    { ...base, id: 'dup', title: 'Copy', time: '19:00', duplicateOfId: 'gig' },
    { ...base, id: 'ended', title: 'Early set', time: '17:00', endTime: '18:00' },
    { ...base, id: 'later', title: 'Headline', time: '21:00', endTime: '23:00' },
  ]
  const opts = { window: 'tonight' as const, day, nowMinutes: 20 * 60, dropEnded: true }
  const ranked = rankWindow(rows, opts)
  assert.deepEqual(ranked.confirmed.map((row) => row.id), ['gig', 'later'])
  assert.deepEqual(ranked.possibly.map((row) => row.id), ['all'])
  assert.deepEqual(ranked.soon, [])
  const ordered = orderedWindow(rows, opts)
  assert.equal(ordered[0].id, 'gig')
  assert.equal(ordered.at(-1)?.id, 'all')
  assert.equal(ordered.some((row) => ['morn', 'span', 'old', 'cancel', 'sold', 'dup', 'ended'].includes(row.id!)), false)
  assert.equal(listingBucket(rows[3], opts), 'possibly')
  assert.equal(listingBucket(rows[5], opts), 'exclude')
})

test('happening now keeps a real overlap ahead of an untimed listing', () => {
  const rows = [
    { ...base, id: 'morn', title: 'Morning only', time: '09:00', endTime: '12:00' },
    { ...base, id: 'live', title: 'On now', time: '18:00', endTime: '22:00' },
    { ...base, id: 'soon', title: 'Up next', time: '21:30', endTime: '23:00' },
    { ...base, id: 'maybe', title: 'No finish', time: '19:30' },
    { ...base, id: 'sold', title: 'Gone', time: '18:30', endTime: '21:00', status: 'SOLD_OUT' },
  ]
  const opts = { window: 'now' as const, day, nowMinutes: 20 * 60, dropEnded: true }
  const ranked = rankWindow(rows, opts)
  assert.deepEqual(ranked.confirmed.map((row) => row.id), ['live'])
  assert.deepEqual(ranked.soon.map((row) => row.id), ['soon'])
  assert.deepEqual(ranked.possibly.map((row) => row.id), ['maybe'])
  assert.equal(orderedWindow(rows, opts)[0].id, 'live')
  assert.equal(listingBucket(rows[0], opts), 'exclude')
  assert.equal(listingBucket(rows[4], opts), 'exclude')
})

test('venue hours outside the listing start are not treated as a confirmed window', () => {
  assert.equal(venueHoursFit(19 * 60, '09:00', '17:00'), 'outside')
  assert.equal(venueHoursFit(19 * 60, null, null), 'unknown')
  const row = { ...base, id: 'late', title: 'After close', time: '19:00', endTime: '21:00', venueOpen: '09:00', venueClose: '17:00' }
  assert.equal(listingBucket(row, { window: 'tonight', day, nowMinutes: 18 * 60, dropEnded: true }), 'possibly')
})

test('duplicates keep provenance conflicts and disagreeing organisers stay apart', () => {
  const a = { title: 'Jazz night', venueName: 'Enmore Theatre', time: '19:30', source: 'ticketmaster', organiserName: 'Frontier Touring' }
  const b = { title: 'Jazz night live', venueName: 'The Enmore Theatre', time: '20:00', source: 'moshtix', organiserName: 'Frontier' }
  assert.equal(sameRealWorldEvent(a, b), true)
  assert.deepEqual(fieldConflicts(
    { time: '19:30', endTime: '22:00', status: 'SCHEDULED', venueName: 'Enmore Theatre' },
    { time: '20:00', endTime: '22:30', status: 'CANCELLED', venueName: 'Enmore Theatre' },
  ), ['time 19:30 vs 20:00', 'end 22:00 vs 22:30', 'status SCHEDULED vs CANCELLED'])
  assert.equal(sameRealWorldEvent(a, { ...b, organiserName: 'Secret Sounds' }), false)
})

test('an untimed listing is not a confirmed window, and the public line has no score', () => {
  const sched = scheduleFields({
    ...base,
    title: 'Exhibition',
    time: null,
    source: 'ticketmaster',
    isFree: false,
    price: '$20',
    lastVerifiedAt: '2026-10-28T02:00:00.000Z',
  }, Date.parse('2026-10-30T08:00:00.000Z'))
  assert.equal(sched.allDay, true)
  assert.equal(typeof sched.confidenceScore, 'number')
  assert.equal(sched.timezone, 'Australia/Sydney')
  const line = sourceUpdatedLine('ticketmaster', '2026-10-28T02:00:00.000Z', new Date('2026-10-30T00:00:00.000Z'))
  assert.match(line, /^Source: Ticketmaster · Updated 28 Oct$/)
  assert.doesNotMatch(line, /verified|confidence|score/i)
  assert.equal(formatUpdated('2025-10-28T02:00:00.000Z', new Date('2026-10-30T00:00:00.000Z'))?.includes('2025'), true)
  const timed = scheduleFields({
    ...base,
    time: '19:30',
    source: 'ticketmaster',
    isFree: false,
    price: '$20',
  }, Date.parse('2026-10-30T00:00:00.000Z'))
  assert.equal(timed.allDay, false)
  assert.equal(timed.startsAt?.toISOString(), '2026-10-30T08:30:00.000Z')
})

test('near-start recheck is due only inside the window when the last check is stale', () => {
  const now = Date.parse('2026-10-30T00:00:00.000Z')
  const soon = new Date(now + 6 * 60 * 60 * 1000).toISOString()
  const later = new Date(now + 48 * 60 * 60 * 1000).toISOString()
  const fresh = new Date(now - 2 * 60 * 60 * 1000).toISOString()
  const stale = new Date(now - 20 * 60 * 60 * 1000).toISOString()
  assert.equal(nearStartPlan(stale, soon, now), 'due')
  assert.equal(nearStartPlan(fresh, soon, now), 'ok')
  assert.equal(nearStartPlan(stale, later, now), 'skip')
  assert.equal(nearStartPlan(null, soon, now), 'due')
})

test('at 8pm, now leads with evening overlap and parks all-day, ended and morning-only', () => {
  const eightPm = 20 * 60
  const rows = [
    { ...base, id: 'exhibit', title: 'Ai Weiwei', time: '00:00', endTime: '22:59' },
    { ...base, id: 'yoga', title: 'Outdoor Yoga Flow', time: '06:15', endTime: '06:00' },
    { ...base, id: 'morn', title: 'Morning only', time: '09:00', endTime: '12:00' },
    { ...base, id: 'sculpture', title: 'Sculpture by the Sea', time: '06:00', endTime: '18:00', endDate: '2026-11-02T00:00:00.000Z' },
    { ...base, id: 'look', title: 'The Infinite Look', time: '07:00', endTime: '21:00' },
    { ...base, id: 'hunt', title: 'Adventure clues', time: '17:00', endTime: '16:59' },
    { ...base, id: 'jazz', title: 'Curtains Jazz', time: '17:00', endTime: '02:00' },
    { ...base, id: 'gig', title: 'Late show', time: '19:30', endTime: '22:00' },
    { ...base, id: 'soon', title: 'Headline', time: '21:30', endTime: '23:30' },
    { ...base, id: 'maybe', title: 'No finish', time: '19:40' },
  ]
  const opts = { window: 'now' as const, day, nowMinutes: eightPm, dropEnded: true }
  const ranked = rankBoard(rows, opts)
  assert.deepEqual(ranked.lead.map((row) => row.id), ['hunt', 'jazz', 'gig'])
  assert.deepEqual(ranked.soon.map((row) => row.id), ['soon'])
  assert.deepEqual(ranked.still.map((row) => row.id), ['look'])
  assert.deepEqual(ranked.allday.map((row) => row.id), ['exhibit'])
  assert.deepEqual(ranked.possibly.map((row) => row.id), ['maybe'])
  for (const id of ['yoga', 'morn', 'sculpture']) {
    assert.equal(listingBucket(rows.find((row) => row.id === id)!, opts), 'exclude')
  }
  assert.equal(liveStatus(rows[1], day, day, eightPm).label, 'Ended')
  assert.equal(liveStatus(rows[3], day, day, eightPm).label, 'Ended')
  assert.equal(liveStatus(rows[4], day, day, eightPm).label, 'On now')
  assert.equal(liveStatus(rows[0], day, day, eightPm).label, 'All day')
  const order = [...ranked.lead, ...ranked.soon, ...ranked.still, ...ranked.allday, ...ranked.possibly].map((row) => row.id)
  assert.equal(order[0], 'hunt')
  assert.ok(order.indexOf('look') > order.indexOf('gig'))
  assert.ok(order.indexOf('exhibit') > order.indexOf('look'))
  assert.ok(order.indexOf('maybe') > order.indexOf('exhibit'))
})

test('overnight finishes keep a later date, and a backwards morning clock is not a finish', () => {
  const hunt = formatBoardRange({ ...base, time: '17:00', endTime: '16:59' })
  assert.equal(hunt.label, '5:00pm – 4:59pm')
  assert.equal(hunt.endLine, '– 4:59 pm')
  assert.equal(hunt.endNote, '+1')
  const jazz = formatBoardRange({ ...base, time: '17:00', endTime: '02:00' })
  assert.equal(jazz.label, '5:00pm – 2:00am')
  assert.equal(jazz.endLine, '– 2:00 am')
  assert.equal(jazz.endNote, '+1')
  const yoga = formatBoardRange({ ...base, time: '06:15', endTime: '06:00' })
  assert.equal(yoga.endLine, null)
  assert.equal(yoga.endNote, null)
  assert.equal(yoga.label, '6:15am')
  const show = formatBoardRange({ ...base, time: '19:30', endTime: '22:00' })
  assert.equal(show.label, '7:30pm – 10:00pm')
  assert.equal(show.endNote, null)
  const sculpture = formatBoardRange({ ...base, time: '06:00', endTime: '18:00', endDate: '2026-11-02T00:00:00.000Z' })
  assert.equal(sculpture.label, '6:00am – 6:00pm')
  assert.equal(sculpture.endLine, '– 6:00 pm')
  assert.equal(sculpture.endNote, '2 Nov')
  const noEnd = formatBoardRange({ ...base, time: '20:00', endTime: null })
  assert.equal(noEnd.endLine, null)
  assert.equal(resolveSchedule({ ...base, time: '17:00', endTime: '16:59' }, day).overnight, true)
  assert.equal(resolveSchedule({ ...base, time: '06:15', endTime: '06:00' }, day).bogusEnd, true)
})

test('a same-day 23:59 finish is the end-of-day default, not a published finish', () => {
  // Listings whose source states no end time arrive with the platforms'
  // 23:59 end-of-day stamp. Printing it as an 11:59pm finish is fake
  // precision, so the clock shows the start alone.
  const verao = formatBoardRange({ ...base, time: '15:00', endTime: '23:59' })
  assert.equal(verao.label, '3:00pm')
  assert.equal(verao.endLine, null)
  assert.equal(verao.endNote, null)
  assert.equal(boardClockLine({ ...base, time: '17:00', endTime: '23:59' }), '5:00pm')
  // A real finish before the default still shows.
  const real = formatBoardRange({ ...base, time: '15:00', endTime: '23:30' })
  assert.equal(real.label, '3:00pm – 11:30pm')
  // The multi-day guard's territory is untouched: a run's last-day
  // 23:59 finish still shows, with its date note.
  const run = formatBoardRange({ ...base, time: '15:00', endTime: '23:59', endDate: '2026-11-02T00:00:00.000Z' })
  assert.equal(run.label, '3:00pm – 11:59pm')
  assert.equal(run.endLine, '– 11:59 pm')
  assert.equal(run.endNote, '2 Nov')
  // A 23:59 start with a 23:59 finish is a backwards clock, not a finish.
  const backwards = formatBoardRange({ ...base, time: '23:59', endTime: '23:59' })
  assert.equal(backwards.label, '11:59pm')
  assert.equal(backwards.endLine, null)
})

test('the public clock line is the board formatter, in the event timezone', () => {
  assert.equal(boardClockLine({ ...base, time: '19:00' }), '7:00pm')
  assert.equal(boardClockLine({ ...base, time: '19:30', endTime: '22:30' }), '7:30pm – 10:30pm')
  assert.equal(boardClockLine({ ...base, time: '18:00', endTime: '01:00' }), '6:00pm – 1:00am')
  assert.equal(boardClockLine({ ...base, time: '20:00' }), '8:00pm')
  assert.equal(boardClockLine({ ...base, time: '06:00', endTime: '18:00', endDate: '2026-11-02T00:00:00.000Z' }), '6:00am – 6:00pm')
  assert.equal(boardClockLine({ ...base, time: null }), null)
  assert.equal(boardClockLine({ date: '2026-11-04', city: 'Brisbane', startsAt: '2026-11-04T09:00:00.000Z' }), '7:00pm')
  assert.equal(boardClockLine({ date: '2026-11-04', city: 'Sydney', startsAt: '2026-11-04T09:00:00.000Z' }), '8:00pm')
})

test('a finish before 6am the next morning is same-night, without the end date', () => {
  const one = formatBoardRange({ ...base, time: '18:00', endTime: '01:00', endDate: '2026-10-31T00:00:00.000Z' })
  assert.equal(one.label, '6:00pm – 1:00am')
  assert.equal(one.endLine, '– 1:00 am')
  assert.equal(one.endNote, '+1')
  const four = formatBoardRange({ ...base, time: '18:00', endTime: '04:00', endDate: '2026-10-31T00:00:00.000Z' })
  assert.equal(four.label, '6:00pm – 4:00am')
  assert.equal(four.endNote, '+1')
  const justBefore = formatBoardRange({ ...base, time: '22:30', endTime: '05:59' })
  assert.equal(justBefore.label, '10:30pm – 5:59am')
  assert.equal(justBefore.endNote, '+1')
  const six = formatBoardRange({ ...base, time: '18:00', endTime: '06:00', endDate: '2026-10-31T00:00:00.000Z' })
  assert.equal(six.endNote, '+1')
  assert.equal(six.endLine, '– 6:00 am')
})

test('a finish more than a day later stays a clock, with the date on the day heading', () => {
  const nextEvening = formatBoardRange({ ...base, time: '18:00', endTime: '20:00', endDate: '2026-10-31T00:00:00.000Z' })
  assert.equal(nextEvening.endLine, '– 8:00 pm')
  assert.equal(nextEvening.endNote, '31 Oct')
  assert.equal(nextEvening.label, '6:00pm – 8:00pm')
  const twoMornings = formatBoardRange({ ...base, time: '22:00', endTime: '01:00', endDate: '2026-11-01T00:00:00.000Z' })
  assert.equal(twoMornings.endLine, '– 1:00 am')
  assert.equal(twoMornings.endNote, '1 Nov')
  const sameDay = formatBoardRange({ ...base, time: '18:00', endTime: '22:30' })
  assert.equal(sameDay.label, '6:00pm – 10:30pm')
  assert.equal(sameDay.endNote, null)
})

test('stored instants follow the same overnight rule and do not invent a next-day yoga finish', () => {
  const yoga = scheduleFields({ ...base, time: '06:15', endTime: '06:00', source: 'cityofsydney', isFree: true }, Date.parse('2026-10-30T09:00:00.000Z'))
  assert.equal(yoga.endsAt, null)
  assert.equal(yoga.allDay, false)
  const hunt = scheduleFields({ ...base, time: '17:00', endTime: '16:59', source: 'cityofsydney', isFree: false, price: '$25' }, Date.parse('2026-10-30T09:00:00.000Z'))
  assert.equal(hunt.endsAt?.toISOString(), '2026-10-31T05:59:00.000Z')
  const jazz = scheduleFields({ ...base, time: '17:00', endTime: '02:00', source: 'cityofsydney', isFree: false, price: '$20' }, Date.parse('2026-10-30T09:00:00.000Z'))
  assert.equal(jazz.endsAt?.toISOString(), '2026-10-30T15:00:00.000Z')
  const show = scheduleFields({ ...base, time: '19:30', endTime: '22:00', source: 'ticketmaster', isFree: false, price: '$20' }, Date.parse('2026-10-30T00:00:00.000Z'))
  assert.equal(show.endsAt?.toISOString(), '2026-10-30T11:00:00.000Z')
})

test('full day at 8pm leads with the evening part, not morning', () => {
  assert.deepEqual(orderedDayParts(20 * 60).map((part) => part.key), ['evening', 'late', 'morning', 'afternoon'])
  assert.equal(orderedDayParts(9 * 60)[0].key, 'morning')
  assert.equal(orderedDayParts(null)[0].key, 'morning')
})

test('health rates and repeated source failures stay numeric and skip budget stops', () => {
  assert.equal(reportsPerThousand(4, 2000), 2)
  assert.equal(reportsPerThousand(1, 0), null)
  assert.equal(refreshSuccessRate(9, 1), 90)
  assert.equal(refreshSuccessRate(0, 0), null)
  const name = repeatedSourceFailures([
    { status: 'source:Moshtix', errors: 'Moshtix: HTTP 500', startedAt: '2026-10-30T00:00:00.000Z' },
    { status: 'source:Moshtix', errors: 'Moshtix: HTTP 500', startedAt: '2026-10-29T00:00:00.000Z' },
    { status: 'source:Oztix', errors: 'Oztix: time budget reached', startedAt: '2026-10-30T00:00:00.000Z' },
    { status: 'source:Oztix', errors: 'Oztix: time budget reached', startedAt: '2026-10-29T00:00:00.000Z' },
  ])
  assert.deepEqual(name, ['Moshtix'])
  assert.deepEqual(repeatedSourceFailures([
    { status: 'source:Moshtix', errors: 'Moshtix: This operation was aborted', startedAt: '2026-10-30T00:00:00.000Z' },
    { status: 'source:Moshtix', errors: 'Moshtix: This operation was aborted', startedAt: '2026-10-29T00:00:00.000Z' },
  ]), ['Moshtix'])
  assert.deepEqual(repeatedSourceFailures([
    { status: 'source:Moshtix', errors: 'Moshtix: Moshtix API 504', startedAt: '2026-11-05T00:12:26.000Z' },
    { status: 'source:Moshtix', errors: 'Moshtix: Moshtix API 504', startedAt: '2026-11-04T23:13:44.000Z' },
  ]), ['Moshtix'])
  assert.deepEqual(repeatedSourceFailures([
    { status: 'source:Moshtix', errors: 'Moshtix: upstream 504 after saving 294 events; continuing next run', startedAt: '2026-11-05T00:12:26.000Z' },
    { status: 'source:Moshtix', errors: 'Moshtix: upstream 504 after saving 796 events; continuing next run', startedAt: '2026-11-04T23:13:44.000Z' },
  ]), [])
  assert.deepEqual(repeatedSourceFailures([
    { status: 'source:Moshtix', errors: 'Moshtix: Moshtix API 400', startedAt: '2026-11-05T00:12:26.000Z' },
    { status: 'source:Moshtix', errors: 'Moshtix: upstream 504 after saving 796 events; continuing next run', startedAt: '2026-11-04T23:13:44.000Z' },
  ]), [])
  assert.deepEqual(repeatedSourceFailures([
    { status: 'source:Moshtix', errors: '[sweep:more]', startedAt: '2026-11-08T00:10:50.000Z' },
    { status: 'source:Moshtix', errors: '[sweep:continued]', startedAt: '2026-11-08T01:10:50.000Z' },
  ]), [])
  assert.deepEqual(repeatedSourceFailures([
    { status: 'source:Moshtix', errors: 'Moshtix: HTTP 500 [sweep:more]', startedAt: '2026-11-08T00:10:50.000Z' },
    { status: 'source:Moshtix', errors: 'Moshtix: HTTP 500 [sweep:continued+more]', startedAt: '2026-11-08T01:10:50.000Z' },
  ]), ['Moshtix'])
})

test('a midnight-to-midnight listing reads as all day', () => {
  const open = formatBoardRange({ ...base, time: '00:00', endTime: '23:59' })
  assert.equal(open.label, 'All day')
  assert.equal(formatBoardRange({ ...base, time: '00:00', endTime: null }).label, 'All day')
  assert.equal(formatBoardRange({ ...base, time: '00:00', endTime: '00:00' }).label, 'All day')
  assert.match(formatBoardRange({ ...base, time: '00:00', endTime: '03:00' }).label, /12:00am/)
  assert.equal(formatBoardRange({ ...base, time: '00:00', endTime: '01:00' }).label, 'time TBA')
  const flagged = formatBoardRange({ ...base, allDay: true, time: '00:00', endTime: '23:59' })
  assert.equal(flagged.label, 'All day')
  const timed = formatBoardRange({ ...base, time: '19:30', endTime: null })
  assert.equal(timed.label, '7:30pm')
})

test('the C8 floor is off unless a caller opts in: tonight order is start, then title', () => {
  const rows = [
    { ...base, id: 'agm', title: 'Building Belonging Together: Community Gathering & AGM', time: '17:00', endTime: '18:30' },
    { ...base, id: 'gig', title: "Chuck Trailer's Presents Halfpipe Anthems Unplugged", time: '17:00', endTime: '19:00' },
    { ...base, id: 'jp', title: 'Justice of the Peace (JP) – St Clair Library', time: '18:00', endTime: '20:00' },
    { ...base, id: 'zebra', title: 'Zebra Night Markets', time: '18:00', endTime: '21:00' },
  ]
  const opts = { window: 'tonight' as const, day, nowMinutes: 16 * 60, dropEnded: true }
  assert.deepEqual(rankWindow(rows, opts).confirmed.map((row) => row.id), ['agm', 'gig', 'jp', 'zebra'])
  assert.deepEqual(rankWindow(rows, { ...opts, floorServices: false }).confirmed.map((row) => row.id), ['agm', 'gig', 'jp', 'zebra'])
})

test('the C8 floor demotes AGM and JP listings behind genuine events in the tonight window', () => {
  const rows = [
    { ...base, id: 'agm', title: 'Building Belonging Together: Community Gathering & AGM', time: '17:00', endTime: '18:30' },
    { ...base, id: 'gig', title: "Chuck Trailer's Presents Halfpipe Anthems Unplugged", time: '17:00', endTime: '19:00' },
    { ...base, id: 'jp', title: 'Justice of the Peace (JP) – St Clair Library', time: '18:00', endTime: '20:00' },
    { ...base, id: 'zebra', title: 'Zebra Night Markets', time: '18:00', endTime: '21:00' },
  ]
  const opts = { window: 'tonight' as const, day, nowMinutes: 16 * 60, dropEnded: true, floorServices: true }
  assert.deepEqual(rankWindow(rows, opts).confirmed.map((row) => row.id), ['gig', 'zebra', 'agm', 'jp'])
  assert.deepEqual(orderedWindow(rows, opts).map((row) => row.id), ['gig', 'zebra', 'agm', 'jp'])
})

test('the C8 floor demotes service listings in the now buckets, and the still bucket keeps the floor unreversed', () => {
  const rows = [
    { ...base, id: 'jp', title: 'Justice of the Peace (JP) – Penrith Library', time: '12:30', endTime: '16:00' },
    { ...base, id: 'gig', title: 'Alpha Street Gig', time: '13:00', endTime: '15:00' },
    { ...base, id: 'agm', title: 'Annual General Meeting – Strata Plan 4521', time: '10:00', endTime: '18:00' },
    { ...base, id: 'yoga', title: 'Morning Yoga in the Park', time: '09:00', endTime: '18:00' },
  ]
  const opts = { window: 'now' as const, day, nowMinutes: 14 * 60 }
  const unfloored = rankBoard(rows, opts)
  assert.deepEqual(unfloored.lead.map((row) => row.id), ['jp', 'gig'])
  // Latest start first: the 10:00 AGM sits above the 09:00 yoga session.
  assert.deepEqual(unfloored.still.map((row) => row.id), ['agm', 'yoga'])
  const floored = rankBoard(rows, { ...opts, floorServices: true })
  assert.deepEqual(floored.lead.map((row) => row.id), ['gig', 'jp'])
  // The floor is the primary key even where the start order reverses:
  // the genuine session leads the bucket, the AGM follows.
  assert.deepEqual(floored.still.map((row) => row.id), ['yoga', 'agm'])
})

test('the checked byline keeps its date only while the check is fresh (C3)', () => {
  const now = new Date('2026-12-04T00:00:00.000Z')
  // 25 Nov check seen on 4 Dec: nine days old, so the date is dropped.
  assert.equal(freshCheckedLabel('2026-11-25T00:00:00.000Z', now), null)
  // Same-day and 71h-old checks keep the formatted date.
  assert.equal(freshCheckedLabel('2026-12-04T00:00:00.000Z', now), formatUpdated('2026-12-04T00:00:00.000Z', now))
  assert.equal(freshCheckedLabel('2026-12-01T01:00:00.000Z', now), formatUpdated('2026-12-01T01:00:00.000Z', now))
  // Exactly 72h is still fresh; 72h + 1s is not.
  assert.equal(freshCheckedLabel('2026-12-01T00:00:00.000Z', now), formatUpdated('2026-12-01T00:00:00.000Z', now))
  assert.equal(freshCheckedLabel('2026-11-30T23:59:59.000Z', now), null)
  assert.equal(freshCheckedLabel(null, now), null)
  assert.equal(freshCheckedLabel('not a date', now), null)
})

test('hasPublishedEndTime names the gap the event page must label (N12)', () => {
  // VERÃO: a 3:00pm start whose only stored end is the 23:59 sentinel.
  assert.equal(hasPublishedEndTime({ ...base, time: '15:00', endTime: '23:59' }), false)
  assert.equal(hasPublishedEndTime({ ...base, time: '15:00', endTime: null }), false)
  assert.equal(hasPublishedEndTime({ ...base, time: '15:00', endTime: '17:00' }), true)
  // An overnight finish and a multi-day run's last-day 23:59 are published.
  assert.equal(hasPublishedEndTime({ ...base, time: '22:00', endTime: '01:00' }), true)
  assert.equal(hasPublishedEndTime({ ...base, time: '15:00', endTime: '23:59', endDate: '2026-11-02T00:00:00.000Z' }), true)
  // An overnight next-day 23:59 is published too — and the itinerary
  // agrees: lib/itinerary-finish.test.ts pins the same shapes published
  // there now that itinerary items carry endDate (F3).
  assert.equal(hasPublishedEndTime({ ...base, time: '22:00', endTime: '23:59', endDate: '2026-10-31T00:00:00.000Z' }), true)
  // No start, no end question.
  assert.equal(hasPublishedEndTime({ ...base, time: null, endTime: null }), false)
})
